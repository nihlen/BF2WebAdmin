import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { decodeReplay, ReplayFormatError, sampleAt } from './format.ts'

// The golden file is a recorded bot match; MatchReplayTests.cs reads the same one with the server's decoder. A change
// that breaks either test breaks the replays people have: it needs a new file version (docs/replays.md).
const golden = () => new Uint8Array(fs.readFileSync(new URL('../../../../test/BF2WebAdmin.Tests/Fixtures/replay-v1.bf2r', import.meta.url)))

const GOLDEN = { rounds: 2, vehicleSamples: 17148, vehiclePositions: 406401983, aimSamples: 11560, shots: 11, missiles: 10, tvAims: 744, tvAimDistances: 1798522 }

const sum = (v: ArrayLike<number>) => Array.from(v).reduce((a, b) => a + b, 0)

test('the golden replay reads as it was recorded', async () => {
  const r = await decodeReplay(golden())
  assert.equal(r.head.map, 'dalian_2_v_2')
  assert.equal(r.rounds.length, GOLDEN.rounds)
  assert.equal(r.players.length, 4)
  assert.equal(sum(r.vehicles.map((v) => v.ticks.length)), GOLDEN.vehicleSamples)
  // In the file's own units (5 mm), which are whole numbers, so the sum is exact
  assert.equal(sum(r.vehicles.map((v) => sum(Array.from(v.pos, (x) => Math.round(x * 200))))), GOLDEN.vehiclePositions)
  assert.equal(sum(r.aims.map((a) => a.ticks.length)), GOLDEN.aimSamples)
  assert.equal(r.shots.ticks.length, GOLDEN.shots)
  assert.equal(r.missiles.length, GOLDEN.missiles)
  assert.equal(sum(r.tvAims.map((a) => a.ticks.length)), GOLDEN.tvAims)
  assert.equal(sum(r.tvAims.map((a) => sum(Array.from(a.distance, (x) => Math.round(x * 10))))), GOLDEN.tvAimDistances)
  // The bots aim from the missile itself, so a message in its flight starts on its path
  let onPath = 0
  for (const f of r.projectiles) {
    const aim = r.tvAims.find((x) => x.player === f.owner)
    const i = aim?.ticks.indexOf(f.ticks[20]) ?? -1
    if (aim && i >= 0 && Math.hypot(...[0, 1, 2].map((c) => aim.eye[i * 3 + c] - f.pos[20 * 3 + c])) < 0.1) onPath++
  }
  assert.ok(onPath >= 5, `${onPath} flights`)
})

test('a tested target is where its vehicle was a tick later, without lag', async () => {
  const r = await decodeReplay(golden())
  let checked = 0
  for (const m of r.missiles)
    for (const target of m.targets)
      for (const v of r.vehicles.filter((x) => x.id === target.root))
        for (let k = 0; k < m.length - 1; k++) {
          const tick = m.firstTick + k + 1
          const i = sampleAt(v.ticks, tick)
          if (i < 0 || v.ticks[i] !== tick) continue
          const distance = Math.hypot(...[0, 1, 2].map((a) => v.pos[i * 3 + a] - target.testedPos[k * 3 + a]))
          if (distance < 0.02) checked++
        }
  assert.ok(checked > 100, `${checked} poses agree`)
})

test('a file that is cut off plays up to its last whole chunk', async () => {
  const bytes = golden()
  const r = await decodeReplay(bytes.subarray(0, bytes.length - 40))
  assert.equal(r.foot, null)
  assert.equal(r.players.length, 4)
  assert.ok(r.endTick > r.startTick)
})

test('anything else is refused', async () => {
  await assert.rejects(decodeReplay(new Uint8Array(100)), ReplayFormatError)
  const newer = golden()
  newer[4] = 2
  await assert.rejects(decodeReplay(newer), /newer/)
})

// ---------------------------------------------------------------- made-up files

function crc(data: Uint8Array) {
  let c = 0xffffffff
  for (const b of data) {
    c ^= b
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return ~c >>> 0
}
type Chunk = { type: string; payload: Uint8Array }
const json = (type: string, value: unknown): Chunk => ({ type, payload: new Uint8Array(zlib.deflateRawSync(JSON.stringify(value))) })
const segment = (first: number, last: number, body = new Uint8Array(64)): Chunk => {
  const payload = new Uint8Array(8 + body.length)
  new DataView(payload.buffer).setUint32(0, first, true)
  new DataView(payload.buffer).setUint32(4, last, true)
  payload.set(body, 8)
  return { type: 'SEGM', payload }
}
function file(...chunks: Chunk[]) {
  const parts = [Uint8Array.from([0x42, 0x46, 0x32, 0x52, 1, 0, 0, 0])]
  for (const { type, payload } of chunks) {
    const header = new Uint8Array(12)
    header.set(new TextEncoder().encode(type))
    new DataView(header.buffer).setUint32(4, payload.length, true)
    new DataView(header.buffer).setUint32(8, crc(payload), true)
    parts.push(header, payload)
  }
  return new Uint8Array(Buffer.concat(parts))
}
function chunksOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const chunks: Chunk[] = []
  for (let at = 8; at < bytes.length; at += 12 + view.getUint32(at + 4, true)) chunks.push({ type: String.fromCharCode(...bytes.subarray(at, at + 4)), payload: bytes.slice(at + 12, at + 12 + view.getUint32(at + 4, true)) })
  return chunks
}
const head = { id: 'x', serverId: '', serverName: '', map: 'dalian_2_v_2', mode: 'gpm_cq', startedAt: '2026-12-25T04:00:00Z', startTick: 1000, trigger: 'match', matchId: null, team1: 'a', team2: 'b' }

test('a made-up file with impossible times is refused', async () => {
  const whole = await decodeReplay(file(json('HEAD', head), segment(1000, 2799)))
  assert.deepEqual([whole.endTick, whole.vehicles.length], [2799, 0])
  for (const chunks of [
    [segment(1000, 1000 + 11 * 60 * 30)],
    [segment(3000, 2000)],
    [segment(1000, 2799), segment(1000, 1500)],
    [segment(4_000_000_000, 4_000_000_100)],
    [segment(5, 100)],
  ]) await assert.rejects(decodeReplay(file(json('HEAD', head), ...chunks)), ReplayFormatError)
})

test('wrong types in the JSON parts are a damaged file when it is read', async () => {
  const player = { id: 1, name: 'A', hash: '', country: null, bot: false, from: 1000, to: 2000 }
  const round = { id: 'r', number: 1, startTick: 1100, endTick: null, winner: 0, players: [] }
  const read = (h: unknown, events: unknown, foot?: unknown) => decodeReplay(file(json('HEAD', h), segment(1000, 2799), json('EVNT', events), ...(foot ? [json('FOOT', foot)] : [])))
  const kill = { t: 1200, k: 'kill', victim: 1, attacker: 2, weapon: 'w', kind: 0, vp: [1, 2, 3], ap: [], vehicle: '' }
  // Kinds of a later version are left out, a missing text is empty
  const good = await read(head, [{ t: 1100, k: 'join', player: { ...player, name: null } }, { t: 1150, k: 'fireworks' }, kill], { endTick: 2799, players: [player], rounds: [round] })
  assert.deepEqual(good.events.map((e) => e.k), ['join', 'kill'])
  for (const [h, events, foot] of [
    [{ ...head, startTick: '1000' }, []],
    [{ ...head, map: 5 }, []],
    [{ ...head, scale: { position: 0, rotation: 50, health: 1000, velocity: 10, distance: 10 } }, []],
    [[], []],
    [head, {}],
    [head, [null]],
    [head, [{ ...kill, weapon: {} }]],
    [head, [{ ...kill, vp: ['1', 2, 3] }]],
    [head, [{ t: 1100, k: 'join', player: 'A' }]],
    [head, [], { endTick: 2799, players: [player], rounds: [{ ...round, players: null }] }],
    [head, [], { endTick: 2799, players: {}, rounds: [] }],
  ] as [unknown, unknown, unknown?][]) await assert.rejects(read(h, events, foot), ReplayFormatError, JSON.stringify([h, events, foot]))
  await assert.rejects(decodeReplay(file({ type: 'HEAD', payload: new Uint8Array(20) })), ReplayFormatError)
})

test('damaged segments with a right checksum end quickly, as a replay or as an error', async () => {
  const chunks = chunksOf(golden())
  const target = chunks.findIndex((c) => c.type === 'SEGM')
  let seed = 1
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32
  let refused = 0
  for (let n = 0; n < 40; n++) {
    const payload = chunks[target].payload.slice()
    // Early bytes hold the strings, the counts and the first tracks
    for (let k = 0; k < 4; k++) payload[8 + Math.floor(random() * (n % 2 ? 60 : payload.length - 8))] = random() * 256
    const start = performance.now()
    await decodeReplay(file(...chunks.map((c, i) => (i === target ? { ...c, payload } : c)))).catch((e: unknown) => {
      assert.ok(e instanceof ReplayFormatError, String(e))
      refused++
    })
    assert.ok(performance.now() - start < 3000, `${performance.now() - start} ms`)
  }
  assert.ok(refused > 20, `${refused}`)
})
