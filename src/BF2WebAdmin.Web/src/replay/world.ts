import { MathUtils, Quaternion, Vector3 } from 'three'
import { rotToQuaternion } from '../viewer/coords.ts'
import { type CrewMember, isAttackHeli, type Launch, type Match, memberId, playerById, playerKey, roundIndexAt } from './match.ts'
import { wreckEnd } from './settle.ts'
import { indexAt, MAX_GAP, presentAt, samplePosition, sampleRotation, sampleVelocity } from './track.ts'
import { type AimTrack, type PlayerTrack, type ProjectileTrack, type Replay, TICK_RATE, type VehicleTrack } from './types.ts'

// The state of everything at a tick, interpolated, in the scene's coordinates. Reads the replay only.

export type Pose = { position: Vector3; quaternion: Quaternion }
export const makePose = (): Pose => ({ position: new Vector3(), quaternion: new Quaternion() })

export type PlayerSample = {
  id: number
  team: number
  /** 0 dead, 1 alive, 2 man down */
  life: number
  seated: boolean
  root: number
  seat: number
  view: number
  lag: number
  ping: number
  track: PlayerTrack
  i: number
}

const _q = new Quaternion()
const _v = new Vector3()
const _velocity = new Vector3()

/** The game's engine and rotor, ticks: EngineRunningTimer and the time a rotor takes to stop. How long it takes to start is a guess */
const ENGINE_GOES_ON = 5 * TICK_RATE
const ROTOR_STOPS = 3 * TICK_RATE
const ROTOR_STARTS = 1.5 * TICK_RATE

function group<T>(items: T[], keyOf: (item: T) => number) {
  const map = new Map<number, T[]>()
  for (const item of items) {
    const list = map.get(keyOf(item))
    if (list) list.push(item)
    else map.set(keyOf(item), [item])
  }
  return map
}

export class ReplayWorld {
  readonly replay: Replay
  readonly match: Match
  private readonly vehicles: Map<number, VehicleTrack[]>
  private readonly players: Map<number, PlayerTrack[]>
  private readonly aims: Map<number, AimTrack[]>
  /** Every flight by its first tick, and the longest: what flies at a tick is found from there */
  private readonly flights: ProjectileTrack[]
  private readonly longestFlight: number
  private readonly launches: Map<ProjectileTrack, Launch>

  constructor(replay: Replay, match: Match) {
    this.replay = replay
    this.match = match
    this.vehicles = group(replay.vehicles, (v) => v.id)
    this.players = group(replay.playerTracks, (p) => p.id)
    this.aims = group(replay.aims, (a) => a.player)
    this.launches = new Map(match.launches.flatMap((l) => (l.track ? [[l.track, l] as const] : [])))
    this.flights = replay.projectiles.filter((p) => p.ticks.length).sort((a, b) => a.ticks[0] - b.ticks[0])
    this.longestFlight = this.flights.reduce((n, p) => Math.max(n, p.ticks[p.ticks.length - 1] - p.ticks[0]), 0)
  }

  vehicleAt(id: number, tick: number) {
    if (!id) return null
    for (const track of this.vehicles.get(id) ?? []) {
      const i = presentAt(track.ticks, tick)
      if (i >= 0) return { track, i }
    }
    return null
  }

  vehiclePose(id: number, tick: number, out: Pose) {
    const at = this.vehicleAt(id, tick)
    if (!at) return null
    this.pose(at.track, at.i, tick, out)
    return at
  }

  pose(track: { ticks: Int32Array; pos: Float32Array; rot: Float32Array }, i: number, tick: number, out: Pose) {
    samplePosition(track.ticks, track.pos, i, tick, out.position)
    sampleRotation(track.ticks, track.rot, i, tick, out.quaternion, _q)
    return out
  }

  velocity(track: { ticks: Int32Array; pos: Float32Array }, i: number, out: Vector3) {
    return sampleVelocity(track.ticks, track.pos, i, out)
  }

  get playerIds() {
    return [...this.players.keys()]
  }

  playerAt(id: number, tick: number): PlayerSample | null {
    for (const track of this.players.get(id) ?? []) {
      const i = presentAt(track.ticks, tick)
      if (i < 0) continue
      return {
        id, team: track.team[i], life: track.life[i], seated: (track.flags[i] & 1) !== 0, root: track.root[i], seat: track.seat[i], view: track.view[i], lag: track.lag[i], ping: track.ping[i], track, i,
      }
    }
    return null
  }

  /** Where a dead player went down: their helicopter's wreck as it falls and where it was last, or where they stood */
  private fallen(p: PlayerSample, tick: number, out: Pose) {
    const { track } = p
    let i = p.i
    while (i >= 0 && track.life[i] === 0) i--
    if (i < 0) return null
    const at = track.ticks[i]
    const vehicle = track.flags[i] & 1 ? this.vehicleAt(track.root[i], at) : null
    if (!vehicle) {
      if (!this.ownPose(track, i, out)) return null
      return { player: p, vehicle: null, i, since: at }
    }
    // It breaks up a tick or two before or after they die
    const last = wreckEnd(vehicle.track, vehicle.i)
    const shown = Math.min(tick, vehicle.track.ticks[last])
    const k = Math.min(Math.max(indexAt(vehicle.track.ticks, shown), 0), last)
    this.pose(vehicle.track, k, shown, out)
    return { player: p, vehicle: vehicle.track, i: k, since: at }
  }

  /** A vehicle that was hit at `since`: as it flies on, or falls and where it was last */
  wreckPose(root: number, since: number, tick: number, out: Pose) {
    const at = this.vehicleAt(root, since)
    if (!at) return false
    const last = wreckEnd(at.track, at.i)
    const shown = Math.min(tick, at.track.ticks[last])
    this.pose(at.track, Math.min(Math.max(indexAt(at.track.ticks, shown), 0), last), shown, out)
    return true
  }

  /** A soldier's own place; false without one */
  private ownPose(track: PlayerTrack, i: number, out: Pose) {
    if (!track.pos[i * 3] && !track.pos[i * 3 + 1] && !track.pos[i * 3 + 2]) return false
    this.pose(track, i, track.ticks[i], out)
    return true
  }

  /** The player's own place: their vehicle when seated, else the soldier; the dead's is where they went down, `since` when */
  playerPose(id: number, tick: number, out: Pose): { player: PlayerSample; vehicle: VehicleTrack | null; i: number; since?: number } | null {
    const p = this.playerAt(id, tick)
    if (!p) return null
    if (p.life === 0) return this.fallen(p, tick, out)
    if (p.seated) {
      const vehicle = this.vehiclePose(p.root, tick, out)
      if (vehicle) return { player: p, vehicle: vehicle.track, i: vehicle.i }
    }
    this.pose(p.track, p.i, tick, out)
    return { player: p, vehicle: null, i: p.i }
  }

  /** The player's camera object and weapon in the world; null when the recording has none at tick */
  aim(id: number, tick: number, camera: Pose, weapon: Pose) {
    for (const track of this.aims.get(id) ?? []) {
      const i = presentAt(track.ticks, tick)
      if (i < 0) continue
      const flags = track.flags[i]
      const relative = track.relative[i] === 1
      // The two frames are not mixed: across a switch (onto the TV missile and back) the sample's own holds until the next
      const next = i + 1 < track.ticks.length && track.ticks[i + 1] - track.ticks[i] <= MAX_GAP && track.relative[i + 1] === track.relative[i] && this.sameRoot(id, track.ticks[i], track.ticks[i + 1]) ? tick : track.ticks[i]
      // From the seat to the launcher is a cut. A camera out on the TV missile flies, in the helicopter's frame faster than the missile
      const { camPos } = track
      const riding = Math.hypot(camPos[i * 3], camPos[i * 3 + 1], camPos[i * 3 + 2]) > 6
      if (flags & 1) this.aimPose(track.ticks, camPos, track.camRot, i, next, camera, !relative ? 6 : riding ? 10 : 2)
      if (flags & 2) this.aimPose(track.ticks, track.weaponPos, track.weaponRot, i, next, weapon, 2)
      if (relative) {
        const root = _root
        if (!this.playerPose(id, tick, root)) return null
        for (const pose of [camera, weapon]) {
          pose.position.applyQuaternion(root.quaternion).add(root.position)
          pose.quaternion.premultiply(root.quaternion)
        }
      }
      return { camera: (flags & 1) !== 0, weapon: (flags & 2) !== 0, relative }
    }
    return null
  }

  private sameRoot(id: number, a: number, b: number) {
    return this.playerAt(id, a)?.root === this.playerAt(id, b)?.root
  }

  private aimPose(ticks: Int32Array, pos: Float32Array, rot: Float32Array, i: number, tick: number, out: Pose, maxStep: number) {
    samplePosition(ticks, pos, i, tick, out.position, maxStep)
    if (tick <= ticks[i]) rotToQuaternion([rot[i * 3], rot[i * 3 + 1], rot[i * 3 + 2]], out.quaternion)
    else sampleRotation(ticks, rot, i, tick, out.quaternion, _q)
  }

  launchOf(track: ProjectileTrack) {
    return this.launches.get(track) ?? null
  }

  /** The tracked projectiles in the air */
  flightsAt(tick: number) {
    const out: { track: ProjectileTrack; i: number }[] = []
    let low = 0
    let high = this.flights.length
    const from = tick - this.longestFlight - 1
    while (low < high) {
      const mid = (low + high) >> 1
      if (this.flights[mid].ticks[0] < from) low = mid + 1
      else high = mid
    }
    for (let f = low; f < this.flights.length && this.flights[f].ticks[0] <= tick; f++) {
      const i = presentAt(this.flights[f].ticks, tick)
      if (i >= 0) out.push({ track: this.flights[f], i })
    }
    return out
  }

  /** The vehicles there at tick */
  vehiclesAt(tick: number) {
    const out: { track: VehicleTrack; i: number }[] = []
    for (const track of this.replay.vehicles) {
      const { ticks } = track
      if (!ticks.length || tick < ticks[0] || tick > ticks[ticks.length - 1] + 1) continue
      const i = presentAt(ticks, tick)
      if (i >= 0) out.push({ track, i })
    }
    return out
  }

  /** Who sits in a vehicle, pilot first */
  /** When each vehicle had a pilot, by its id: [first tick, last tick], in order */
  private pilots: Map<number, [number, number][]> | null = null

  private pilotedSpans(root: number) {
    if (!this.pilots) {
      this.pilots = new Map()
      for (const { ticks, life, flags, seat, root: roots } of this.replay.playerTracks) {
        let open: { root: number; span: [number, number] } | null = null
        for (let i = 0; i < ticks.length; i++) {
          if (life[i] === 0 || !(flags[i] & 1) || seat[i] !== 0) open = null
          else if (open?.root === roots[i] && ticks[i] - open.span[1] <= MAX_GAP) open.span[1] = ticks[i]
          else {
            open = { root: roots[i], span: [ticks[i], ticks[i]] }
            this.pilots.set(roots[i], [...(this.pilots.get(roots[i]) ?? []), open.span])
          }
        }
      }
      for (const spans of this.pilots.values()) spans.sort((a, b) => a[0] - b[0])
    }
    return this.pilots.get(root) ?? []
  }

  /**
   * A helicopter's rotor: how fast it turns (0..1) and whether the engine runs. As in the game (EngineBase.cpp, Rotor.cpp)
   * the engine runs with a pilot in it, 5 s longer when they leave it in the air, and the rotor then takes 3 s to stop
   */
  rotor(track: VehicleTrack, tick: number) {
    let speed = 0
    for (const [from, to] of this.pilotedSpans(track.id)) {
      if (from > tick) break
      // The game uses a vehicle's id again
      if (to < track.ticks[0]) continue
      const started = from - Math.max(this.replay.startTick, track.ticks[0]) < TICK_RATE / 2 ? 1 : Math.min((tick - from) / ROTOR_STARTS, 1)
      if (tick <= to + 1) return { speed: Math.max(started, speed), running: true }
      speed = 0
      if (tick > to + ENGINE_GOES_ON + ROTOR_STOPS) continue
      const i = presentAt(track.ticks, to)
      // Shot down, not left: the one that comes back in its place has not run
      let k = Math.max(i, 0)
      while (k < track.ticks.length && track.ticks[k] <= tick && track.health[k] > 0) k++
      if (k < track.ticks.length && track.ticks[k] <= tick) continue
      const flying = i >= 0 && sampleVelocity(track.ticks, track.pos, i, _velocity).length() > 2
      const stops = to + (flying ? ENGINE_GOES_ON : 0)
      if (tick <= stops) return { speed: 1, running: true }
      speed = MathUtils.clamp(1 - (tick - stops) / ROTOR_STOPS, 0, 1)
    }
    return { speed, running: false }
  }

  crewOf(root: number, tick: number) {
    const crew: PlayerSample[] = []
    for (const id of this.players.keys()) {
      const p = this.playerAt(id, tick)
      if (p && p.life !== 0 && p.seated && p.root === root) crew.push(p)
    }
    return crew.sort((a, b) => a.seat - b.seat)
  }

  nameOf(id: number, tick: number) {
    return playerById(this.replay, id, tick)?.name ?? `#${id}`
  }

  /** The ids a crew's players have at tick, -1 for one who is not on the server */
  memberIds(crew: 0 | 1, tick: number) {
    return this.match.crews[crew].members.map((m) => memberId(m, tick))
  }

  /** A crew as the HUD lists it: who plays the round, then who else is there. Someone who left only fills an empty place */
  lineUp(crew: 0 | 1, tick: number): { member: CrewMember; id: number }[] {
    const round = this.match.rounds[Math.max(roundIndexAt(this.match, tick), 0)]
    const playing = new Set(round?.source.players.flatMap((p) => {
      const player = playerById(this.replay, p.id, round.start)
      return player ? [playerKey(player)] : []
    }))
    const rank = (x: { member: CrewMember; id: number }) => (x.id < 0 ? 2 : playing.has(x.member.key) ? 0 : 1)
    const all = this.match.crews[crew].members.map((member) => ({ member, id: memberId(member, tick) })).sort((a, b) => rank(a) - rank(b))
    return all.filter((x, i) => i < 2 || rank(x) === 0)
  }

  /** A crew's attack helicopter at tick: the one a member sits in */
  crewVehicle(crew: 0 | 1, tick: number) {
    for (const id of this.memberIds(crew, tick)) {
      const p = this.playerAt(id, tick)
      if (!p?.seated || p.life === 0) continue
      const at = this.vehicleAt(p.root, tick)
      if (at && isAttackHeli(at.track.template)) return at
    }
    return null
  }

  speedOf(track: VehicleTrack | PlayerTrack, i: number) {
    return this.velocity(track, i, _v).length()
  }
}

const _root = makePose()
