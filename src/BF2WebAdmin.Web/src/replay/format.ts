import { ReplayFormatError } from './format-error.ts'
import { readEvents, readFoot, readHead } from './format-json.ts'
import { bf2ToLocalFrame, composePosition, composeVector } from './pose.ts'
import type {
  AimTrack,
  MissileTrace,
  PlayerTrack,
  ProjectileTrack,
  Replay,
  ReplayEvent,
  ReplayFoot,
  ReplayHead,
  ReplayPlayer,
  ReplayRound,
  ShotTrack,
  TvAimTrack,
  VehicleTrack,
} from './types.ts'
import { TICK_RATE } from './types.ts'

// Reads a .bf2r replay file (docs/replays.md). The segments are decoded by the same steps as the recorder's coder,
// BF2WebAdmin.Server/Replays/SymbolCoder.cs and ReplaySegment.cs: a change there is a change here.


/** Per track kind the number of key values and of columns (ReplaySegment.Layout) */
const LAYOUT = [
  [2, 8],
  [1, 14],
  [1, 14],
  [3, 6],
  [3, 9],
  [1, 6],
  [3, 4],
  [3, 6],
] as const
const VEHICLE = 0
const PLAYER = 1
const AIM = 2
const PROJECTILE = 3
const SHOT = 4
const TV_AIM = 5
const TRACE = 6
const TRACE_TARGET = 7

/** Samples of a projectile further apart than this are two flights: the server reuses ids */
const MAX_GAP = 4

// More than any recording has: a damaged or made-up file is refused before it takes all the memory or time. A segment is a
// minute long, a recording at most some hours
const MAX_SEGMENT_TICKS = 10 * 60 * TICK_RATE
const MAX_TICKS = 24 * 60 * 60 * TICK_RATE
/** Tracks of one kind, or strings, in a segment */
const MAX_TRACKS = 5000
const MAX_STRING = 10_000
/** Values of all tracks in a segment: 64 players in a crowded minute have 4 million */
const MAX_VALUES = 40_000_000
const MAX_JSON_BYTES = 64_000_000
/** Ticks a track may be outside its segment: a missile that was in the air when it began */
const MARGIN = 20 * TICK_RATE

export { ReplayFormatError }
const damaged = () => new ReplayFormatError('This replay is damaged')

/** The probabilities of one kind of integer, each a fast and a slow 16-bit estimate at 2i and 2i + 1 */
class IntModel {
  readonly p = new Uint16Array(2 * (ZERO + SIGN + LENGTH + TOP)).fill(0x8000)
  lastSign = 0
}
const ZERO = 16
const SIGN = 3
const LENGTH = 16 * 32
const TOP = 33 * 4

class RangeDecoder {
  private at = 1
  private range = 0xffffffff
  private code = 0
  private readonly data: Uint8Array

  constructor(data: Uint8Array) {
    this.data = data
    for (let i = 0; i < 4; i++) this.code = ((this.code << 8) | this.next()) >>> 0
  }

  private next() {
    if (this.at >= this.data.length) throw new ReplayFormatError('The replay segment ends early')
    return this.data[this.at++]
  }

  bit(p: Uint16Array, index: number) {
    const i = index * 2
    let fast = p[i]
    let slow = p[i + 1]
    let zero = (fast + slow) >> 5
    if (zero < 1) zero = 1
    else if (zero > 4095) zero = 4095
    const bound = (this.range >>> 12) * zero
    let bit = 0
    if (this.code < bound) {
      this.range = bound
      fast += (0xffff - fast) >> 4
      slow += (0xffff - slow) >> 7
    } else {
      this.code -= bound
      this.range -= bound
      fast -= fast >> 4
      slow -= slow >> 7
      bit = 1
    }
    p[i] = fast
    p[i + 1] = slow
    while (this.range < 0x1000000) {
      this.range = (this.range << 8) >>> 0
      this.code = ((this.code << 8) | this.next()) >>> 0
    }
    return bit
  }

  raw(bits: number) {
    let value = 0
    for (let i = 0; i < bits; i++) {
      this.range >>>= 1
      let bit = 0
      if (this.code >= this.range) {
        this.code -= this.range
        bit = 1
      }
      value = value * 2 + bit
      while (this.range < 0x1000000) {
        this.range = (this.range << 8) >>> 0
        this.code = ((this.code << 8) | this.next()) >>> 0
      }
    }
    return value
  }

  signed(m: IntModel, context: number) {
    const p = m.p
    if (this.bit(p, context) === 0) {
      m.lastSign = 0
      return 0
    }
    const negative = this.bit(p, ZERO + m.lastSign)
    m.lastSign = 1 + negative
    let n = 1
    while (n < 32 && this.bit(p, ZERO + SIGN + context * 32 + n) === 1) n++
    let result = 1
    let below = n - 1
    let prefix = 1
    for (let i = 0; i < 2 && below > 0; i++) {
      below--
      const bit = this.bit(p, ZERO + SIGN + LENGTH + n * 4 + prefix)
      result = result * 2 + bit
      prefix = (prefix << 1) | bit
    }
    if (below > 0) result = result * 2 ** below + this.raw(below)
    return negative ? -result : result
  }

  unsigned(m: IntModel) {
    return this.signed(m, 0)
  }

  column(m: IntModel, count: number) {
    const v = new Int32Array(count)
    const order = this.raw(2)
    if (order === 0) return count > 0 ? v.fill(this.signed(m, 15)) : v

    let activity = 0
    m.lastSign = 0
    for (let i = 0; i < count; i++) {
      const o = i < order ? i : order
      const prediction =
        o === 0 ? 0 : o === 1 ? v[i - 1] : o === 2 ? (2 * v[i - 1] - v[i - 2]) | 0 : (3 * v[i - 1] - 3 * v[i - 2] + v[i - 3]) | 0
      const context = i === 0 ? 15 : Math.min(32 - Math.clz32(activity), 14)
      const error = this.signed(m, context)
      v[i] = prediction + error
      if (i >= order) activity += (Math.min(Math.abs(error), 1 << 20) * 16 - activity) >> 2
    }
    return v
  }
}

interface RawTrack {
  key: number[]
  ticks: Int32Array
  columns: Int32Array[]
}

interface RawSegment {
  firstTick: number
  lastTick: number
  strings: string[]
  tracks: RawTrack[][]
}

function decodeSegment(payload: Uint8Array): RawSegment {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const firstTick = view.getUint32(0, true)
  const lastTick = view.getUint32(4, true)
  if (lastTick < firstTick || lastTick - firstTick > MAX_SEGMENT_TICKS) throw damaged()
  const c = new RangeDecoder(payload.subarray(8))
  const counts = new IntModel()
  const count = (most: number) => {
    const n = c.unsigned(counts)
    if (n < 0 || n > most) throw damaged()
    return n
  }
  const strings: string[] = []
  const text = new TextDecoder()
  for (let n = count(MAX_TRACKS); n > 0; n--) {
    const bytes = new Uint8Array(count(MAX_STRING))
    for (let k = 0; k < bytes.length; k++) bytes[k] = c.raw(8)
    strings.push(text.decode(bytes))
  }

  let values = 0
  const tracks = LAYOUT.map(([keys, columnCount]) => {
    const list: RawTrack[] = []
    const keyModel = new IntModel()
    const tickModel = new IntModel()
    const models = Array.from({ length: columnCount }, () => new IntModel())
    for (let n = count(MAX_TRACKS); n > 0; n--) {
      const key: number[] = []
      for (let k = 0; k < keys; k++) key.push(c.unsigned(keyModel))
      const length = count(MAX_SEGMENT_TICKS + MARGIN)
      values += length * (columnCount + 1)
      if (values > MAX_VALUES) throw damaged()
      const ticks = c.column(tickModel, length)
      for (let i = 0; i < length; i++) {
        ticks[i] += firstTick
        if (ticks[i] < firstTick - MARGIN || ticks[i] > lastTick + MARGIN || (i > 0 && ticks[i] < ticks[i - 1])) throw damaged()
      }
      list.push({ key, ticks, columns: models.map((m) => c.column(m, length)) })
    }
    return list
  })
  return { firstTick, lastTick, strings, tracks }
}

// ---------------------------------------------------------------- joining the segments' tracks

/** The parts of one track, a part per segment */
class Parts {
  readonly parts: RawTrack[] = []
  readonly key: number[]
  constructor(key: number[]) {
    this.key = key
  }

  get lastTick() {
    const last = this.parts[this.parts.length - 1]
    return last.ticks[last.ticks.length - 1]
  }

  get count() {
    let n = 0
    for (const p of this.parts) n += p.ticks.length
    return n
  }

  ticks() {
    return this.join(Int32Array, 1, (p, _, i) => p.ticks[i], 1)
  }

  ints<T extends Uint8Array | Uint16Array | Int32Array | Int16Array>(type: new (n: number) => T, column: number) {
    return this.join(type, 1, (p, _, i) => p.columns[column][i], 1)
  }

  floats(column: number, size: number, scale: number) {
    return this.join(Float32Array, size, (p, k, i) => p.columns[column + k][i], scale)
  }

  private join<T extends { [n: number]: number }>(
    type: new (n: number) => T,
    size: number,
    get: (p: RawTrack, k: number, i: number) => number,
    scale: number,
  ) {
    const out = new type(this.count * size)
    let at = 0
    for (const p of this.parts) for (let i = 0; i < p.ticks.length; i++) for (let k = 0; k < size; k++) out[at++] = get(p, k, i) * scale
    return out
  }
}

// ---------------------------------------------------------------- the file

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function crc32(data: Uint8Array) {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}

async function readJson(payload: Uint8Array): Promise<unknown> {
  const reader = new Blob([payload as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const parts: BlobPart[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.length
    if (length > MAX_JSON_BYTES) {
      await reader.cancel()
      throw damaged()
    }
    parts.push(value)
  }
  return JSON.parse(await new Blob(parts).text())
}

/** The whole chunks, up to the first one that is cut off or damaged (a recording that still runs or was interrupted) */
function readChunks(bytes: Uint8Array) {
  if (bytes.length < 8 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'BF2R') throw new ReplayFormatError('This is not a replay file')
  if (bytes[4] !== 1) throw new ReplayFormatError(`This replay needs a newer viewer (file version ${bytes[4]})`)
  return chunksFrom(bytes, 8)
}

function chunksFrom(bytes: Uint8Array, at: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: { type: string; payload: Uint8Array }[] = []
  while (at + 12 <= bytes.length) {
    const type = String.fromCharCode(...bytes.subarray(at, at + 4))
    const length = view.getUint32(at + 4, true)
    if (at + 12 + length > bytes.length) break
    const payload = bytes.subarray(at + 12, at + 12 + length)
    if (crc32(payload) !== view.getUint32(at + 8, true)) break
    chunks.push({ type, payload })
    at += 12 + length
    if (type === 'FOOT') break
  }
  return chunks
}

const yieldToPage = () => new Promise<void>((resolve) => setTimeout(resolve))

/** Decodes a whole file, or throws a ReplayFormatError. onProgress gets 0..1; the page stays responsive between segments */
export async function decodeReplay(bytes: Uint8Array, onProgress?: (fraction: number) => void): Promise<Replay> {
  try {
    return await decode(bytes, onProgress)
  } catch (e) {
    if (e instanceof ReplayFormatError) throw e
    throw new ReplayFormatError('This replay is damaged', { cause: e })
  }
}

async function decode(bytes: Uint8Array, onProgress?: (fraction: number) => void): Promise<Replay> {
  const decoder = new ReplayDecoder()
  await decoder.add(bytes, onProgress)
  return decoder.build()
}

/**
 * Reads a file as it grows: `add` takes whole chunks (all there is, then what was written since), `build` gives the
 * replay so far. Each piece is decoded once
 */
export class ReplayDecoder {
  private head!: ReplayHead
  private foot: ReplayFoot | null = null
  private endTick = 0
  private positionUnit = 0
  private rotationUnit = 0
  private healthUnit = 0
  private velocityUnit = 0
  private distanceUnit = 0
  private readonly events: ReplayEvent[] = []
  private readonly strings: string[] = []
  private readonly stringIndex = new Map<string, number>()
  private readonly vehicles = new Map<string, Parts>()
  private readonly players = new Map<string, Parts>()
  private readonly aims = new Map<string, Parts>()
  private readonly tvAims = new Map<string, Parts>()
  private readonly flights: Parts[] = []
  private readonly openFlights = new Map<string, Parts>()
  private readonly shotTracks: RawTrack[] = []
  private readonly missiles: MissileTrace[] = []
  /** Of the last segment: its events tell what became of them */
  private traces: MissileTrace[] = []

  private stringOf(s: string) {
    let i = this.stringIndex.get(s)
    if (i === undefined) {
      i = this.strings.length
      this.strings.push(s)
      this.stringIndex.set(s, i)
    }
    return i
  }

  private async begin(bytes: Uint8Array) {
    const chunks = readChunks(bytes)
    if (chunks[0]?.type !== 'HEAD') throw new ReplayFormatError('The replay file is empty')
    const head = (this.head = readHead(await readJson(chunks[0].payload)))
    this.positionUnit = 1 / (head.scale?.position ?? 100)
    this.rotationUnit = 1 / (head.scale?.rotation ?? 50)
    this.healthUnit = 1 / (head.scale?.health ?? 1000)
    this.velocityUnit = 1 / (head.scale?.velocity ?? 10)
    this.distanceUnit = 1 / (head.scale?.distance ?? 10)
    return chunks
  }

  async add(bytes: Uint8Array, onProgress?: (fraction: number) => void) {
    const chunks = this.head ? chunksFrom(bytes, 0) : await this.begin(bytes)
    let lastYield = performance.now()
    for (let n = 0; n < chunks.length; n++) {
      const { type, payload } = chunks[n]
      if (type === 'FOOT') this.foot = readFoot(await readJson(payload))
      else if (type === 'EVNT') {
        let index = 0
        for (const e of readEvents(await readJson(payload))) {
          if (e.k !== 'trace') this.events.push(e)
          else if (this.traces[index]) {
            this.traces[index].outcome = e.outcome
            this.traces[index].collisions = e.collisions
            index++
          }
        }
        this.traces = []
      } else if (type === 'SEGM') {
        const segment = decodeSegment(payload)
        // One after the other, from the head's tick on
        if (segment.firstTick < (this.endTick || this.head.startTick) - MARGIN || segment.lastTick - this.head.startTick > MAX_TICKS || segment.lastTick < this.endTick) throw damaged()
        this.endTick = segment.lastTick
        const indices = segment.strings.map((x) => this.stringOf(x))
        const nameOf = (i: number) => {
          if (indices[i] === undefined) throw damaged()
          return indices[i]
        }
        for (const t of segment.tracks[VEHICLE]) join(this.vehicles, { ...t, key: [t.key[0], nameOf(t.key[1])] })
        for (const t of segment.tracks[PLAYER]) join(this.players, t)
        for (const t of segment.tracks[AIM]) join(this.aims, t)
        for (const t of segment.tracks[TV_AIM]) join(this.tvAims, t)
        for (const t of segment.tracks[PROJECTILE]) {
          const key = [t.key[0], nameOf(t.key[1]), t.key[2]]
          const id = key.join()
          for (const flight of splitFlights(t, key)) {
            const open = this.openFlights.get(id)
            if (open && flight.ticks[0] - open.lastTick <= MAX_GAP) open.parts.push(flight)
            else {
              const parts = new Parts(key)
              parts.parts.push(flight)
              this.flights.push(parts)
              this.openFlights.set(id, parts)
            }
          }
        }
        for (const t of segment.tracks[SHOT]) this.shotTracks.push({ ...t, key: [t.key[0], nameOf(t.key[1]), nameOf(t.key[2])] })
        this.traces = segment.tracks[TRACE].map((t) => ({
          id: t.key[0],
          template: this.strings[nameOf(t.key[1])],
          shooter: t.key[2],
          firstTick: t.ticks[0] ?? 0,
          length: t.ticks.length,
          pos: interleave(t.columns, 0, 3, this.positionUnit),
          lag: Uint16Array.from(t.columns[3]),
          targets: [],
          outcome: 'miss',
          collisions: [],
        }))
        for (const t of segment.tracks[TRACE_TARGET]) {
          const trace = this.traces[t.key[0]]
          // A pose for every tick of its missile
          if (!trace || trace.length !== t.ticks.length) throw damaged()
          trace.targets.push({
            root: t.key[1],
            template: this.strings[nameOf(t.key[2])],
            testedPos: interleave(t.columns, 0, 3, this.positionUnit),
            testedRot: interleave(t.columns, 3, 3, this.rotationUnit),
          })
        }
        this.missiles.push(...this.traces)
      }
      onProgress?.((n + 1) / chunks.length)
      if (performance.now() - lastYield > 30) {
        await yieldToPage()
        lastYield = performance.now()
      }
    }
  }

  build(): Replay {
    if (this.endTick !== 0 && this.endTick < this.head.startTick) throw damaged()
    if (this.endTick === 0) throw new ReplayFormatError('Nothing is recorded yet. The first minute is written when it is over')
    this.events.sort((a, b) => a.t - b.t)
    this.missiles.sort((a, b) => a.firstTick - b.firstTick)

    const vehicleTracks = [...this.vehicles.values()].map(
      (p): VehicleTrack => ({
        id: p.key[0],
        template: this.strings[p.key[1]],
        ticks: p.ticks(),
        pos: p.floats(0, 3, this.positionUnit),
        rot: p.floats(3, 3, this.rotationUnit),
        health: p.floats(6, 1, this.healthUnit),
        team: p.ints(Uint8Array, 7),
      }),
    )

    return {
      head: this.head,
      foot: this.foot,
      startTick: this.head.startTick,
      endTick: this.endTick,
      ...(this.foot ?? fromEvents(this.events, this.endTick)),
      events: [...this.events],
      strings: [...this.strings],
      vehicles: vehicleTracks,
      playerTracks: [...this.players.values()].map(
        (p): PlayerTrack => ({
          id: p.key[0],
          ticks: p.ticks(),
          team: p.ints(Uint8Array, 0),
          life: p.ints(Uint8Array, 1),
          flags: p.ints(Uint8Array, 2),
          root: p.ints(Int32Array, 3),
          seat: p.ints(Uint8Array, 4),
          view: p.ints(Uint8Array, 5),
          lag: p.ints(Uint16Array, 6),
          ping: p.ints(Uint16Array, 7),
          pos: p.floats(8, 3, this.positionUnit),
          rot: p.floats(11, 3, this.rotationUnit),
        }),
      ),
      aims: [...this.aims.values()].map(
        (p): AimTrack => ({
          player: p.key[0],
          ticks: p.ticks(),
          relative: p.ints(Uint8Array, 0),
          flags: p.ints(Uint8Array, 1),
          camPos: p.floats(2, 3, this.positionUnit),
          camRot: p.floats(5, 3, this.rotationUnit),
          weaponPos: p.floats(8, 3, this.positionUnit),
          weaponRot: p.floats(11, 3, this.rotationUnit),
        }),
      ),
      projectiles: this.flights
        .map(
          (p): ProjectileTrack => ({
            id: p.key[0],
            template: this.strings[p.key[1]],
            owner: p.key[2],
            ticks: p.ticks(),
            pos: p.floats(0, 3, this.positionUnit),
            rot: p.floats(3, 3, this.rotationUnit),
          }),
        )
        .sort((a, b) => a.ticks[0] - b.ticks[0]),
      tvAims: [...this.tvAims.values()].map((p): TvAimTrack => {
        const dir = p.floats(3, 3, this.rotationUnit)
        for (let at = 0; at < dir.length; at += 3) dir.set(bf2ToLocalFrame(dir[at], dir[at + 1], 0).subarray(6), at)
        return { player: p.key[0], ticks: p.ticks(), eye: p.floats(0, 3, this.positionUnit), dir, distance: p.floats(5, 1, this.distanceUnit) }
      }),
      shots: joinShots(this.shotTracks, vehicleTracks, this.positionUnit, this.velocityUnit),
      missiles: [...this.missiles],
    }  }
}

function join(map: Map<string, Parts>, track: RawTrack) {
  if (track.ticks.length === 0) return
  const id = track.key.join()
  let parts = map.get(id)
  if (!parts) map.set(id, (parts = new Parts(track.key)))
  parts.parts.push(track)
}

function interleave(columns: Int32Array[], first: number, size: number, scale: number) {
  const n = columns[first].length
  const out = new Float32Array(n * size)
  for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[i * size + k] = columns[first + k][i] * scale
  return out
}

function splitFlights(track: RawTrack, key: number[]): RawTrack[] {
  const flights: RawTrack[] = []
  let from = 0
  for (let i = 1; i <= track.ticks.length; i++) {
    if (i < track.ticks.length && track.ticks[i] - track.ticks[i - 1] <= MAX_GAP) continue
    flights.push({ key, ticks: track.ticks.subarray(from, i), columns: track.columns.map((c) => c.subarray(from, i)) })
    from = i
  }
  return flights
}

/** The shots of all weapons in tick order, from their vehicle's frame into the world */
function joinShots(tracks: RawTrack[], vehicles: VehicleTrack[], positionUnit: number, velocityUnit: number): ShotTrack {
  const all: { t: RawTrack; i: number }[] = []
  for (const t of tracks) for (let i = 0; i < t.ticks.length; i++) all.push({ t, i })
  all.sort((a, b) => a.t.ticks[a.i] - b.t.ticks[b.i])
  const n = all.length
  const shots: ShotTrack = {
    ticks: new Int32Array(n),
    shooter: new Int16Array(n),
    root: new Int32Array(n),
    weapon: new Uint16Array(n),
    projectile: new Uint16Array(n),
    rounds: new Uint8Array(n),
    origin: new Float32Array(n * 3),
    velocity: new Float32Array(n * 3),
  }
  const byId = new Map<number, VehicleTrack[]>()
  for (const v of vehicles) byId.set(v.id, [...(byId.get(v.id) ?? []), v])
  all.forEach(({ t, i }, at) => {
    const c = t.columns
    const tick = t.ticks[i]
    shots.ticks[at] = tick
    shots.shooter[at] = t.key[0]
    shots.weapon[at] = t.key[1]
    shots.projectile[at] = t.key[2]
    shots.root[at] = c[0][i]
    shots.rounds[at] = c[2][i]
    const origin = [c[3][i] * positionUnit, c[4][i] * positionUnit, c[5][i] * positionUnit]
    const velocity = [c[6][i] * velocityUnit, c[7][i] * velocityUnit, c[8][i] * velocityUnit]
    if (c[1][i] === 1) {
      for (const v of byId.get(c[0][i]) ?? []) {
        const s = sampleAt(v.ticks, tick)
        if (s < 0 || v.ticks[s] !== tick) continue
        const frame = bf2ToLocalFrame(v.rot[s * 3], v.rot[s * 3 + 1], v.rot[s * 3 + 2])
        composePosition(frame, v.pos, s * 3, origin)
        composeVector(frame, velocity)
        break
      }
    }
    shots.origin.set(origin, at * 3)
    shots.velocity.set(velocity, at * 3)
  })
  return shots
}

/** Index of the last sample at or before tick, -1 if none */
export function sampleAt(ticks: Int32Array, tick: number) {
  let lo = 0
  let hi = ticks.length - 1
  if (hi < 0 || tick < ticks[0]) return -1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ticks[mid] <= tick) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Without a foot (the recording runs, or was cut off) the players and rounds are what the events say */
function fromEvents(events: ReplayEvent[], endTick: number): { players: ReplayPlayer[]; rounds: ReplayRound[] } {
  const players = new Map<number, ReplayPlayer>()
  const left: ReplayPlayer[] = []
  const rounds = new Map<string, ReplayRound>()
  for (const e of events) {
    if (e.k === 'join') players.set(e.player.id, { ...e.player, to: endTick })
    else if (e.k === 'leave') {
      players.delete(e.player.id)
      left.push(e.player)
    } else if (e.k === 'roundStart' || e.k === 'roundEnd') rounds.set(e.round.id, e.round)
  }
  return { players: [...left, ...players.values()], rounds: [...rounds.values()].sort((a, b) => a.startTick - b.startTick) }
}
