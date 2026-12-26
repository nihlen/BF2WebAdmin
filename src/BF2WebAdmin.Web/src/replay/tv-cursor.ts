import { bf2ToLocalFrame } from './pose.ts'
import { indexAt } from './track.ts'
import { type ProjectileTrack, TICK_RATE, type TvAimTrack } from './types.ts'

// Where a TV missile's gunner has the crosshair in the picture. A recording holds what their game told the server: where
// their camera was and the direction to the point under the crosshair, but neither the camera's own direction nor the
// moment of the picture they saw. Both follow from the missile's flight. No three.js in here.

/** Offsets from the picture's centre in shares of its height, x right, y down */
export type Cursor = { x: number; y: number }

const CENTRE: Cursor = { x: 0, y: 0 }

// ---------------------------------------------------------------- the missile's camera

/** The TV missile's camera (agm114_hellfire_tv_Camera, as MISSILE_CAMERA of viewer/cameras.ts): the angle it sees from
 *  top to bottom, how fast it swings after the missile, and that it hangs 1 m behind a point 2 m ahead. In the game's own
 *  client it follows the missile's path to half a degree (measured on shots of October 2026) */
const HALF_HEIGHT = Math.tan(0.6 / 2)
const STIFFNESS = 6
const AHEAD = 2
const BEHIND = 1
/** Steps a tick in which its swing is worked out */
const STEPS = 4

/** Every step's camera in a flight: its place and direction, three numbers each */
type Path = { ticks: Float64Array; eye: Float64Array; dir: Float64Array }

function cameraPath({ ticks, pos, rot }: ProjectileTrack): Path {
  const count = (ticks[ticks.length - 1] - ticks[0]) * STEPS + 1
  const path = { ticks: new Float64Array(count), eye: new Float64Array(count * 3), dir: new Float64Array(count * 3) }
  const forward = (i: number) => bf2ToLocalFrame(rot[i * 3], rot[i * 3 + 1], rot[i * 3 + 2]).subarray(6)
  const swing = 1 - Math.exp(-STIFFNESS / (TICK_RATE * STEPS))
  let i = 0
  let from = forward(0)
  let to = ticks.length > 1 ? forward(1) : from
  const dir = [...from]
  for (let k = 0; k < count; k++) {
    const tick = ticks[0] + k / STEPS
    while (i < ticks.length - 2 && ticks[i + 1] <= tick) {
      i++
      from = to
      to = forward(i + 1)
    }
    const next = Math.min(i + 1, ticks.length - 1)
    const u = next === i ? 0 : (tick - ticks[i]) / (ticks[next] - ticks[i])
    path.ticks[k] = tick
    for (let a = 0; a < 3; a++) dir[a] += (from[a] + (to[a] - from[a]) * u - dir[a]) * swing
    const length = Math.hypot(...dir)
    for (let a = 0; a < 3; a++) {
      dir[a] /= length
      path.dir[k * 3 + a] = dir[a]
      path.eye[k * 3 + a] = pos[i * 3 + a] + (pos[next * 3 + a] - pos[i * 3 + a]) * u + (from[a] + (to[a] - from[a]) * u) * AHEAD - dir[a] * BEHIND
    }
  }
  return path
}

// ---------------------------------------------------------------- the crosshair

/** How long before a message came its picture may have been, and after: a client can show its own missile ahead of the server's */
const LAG = 1.5 * TICK_RATE
const LEAD = 0.5 * TICK_RATE
/** Metres from the missile's path within which a message's camera is the missile's. A bot looks from anywhere */
const NEAR = 3
/** Messages further apart than this, in ticks, are of two pulls of the trigger: between them the crosshair stands still */
const PAUSE = 8
/** Ticks the crosshair takes to where it is pressed again */
const MOVE = 3
/** The game keeps the crosshair in the picture; half a picture's height and, on a wide one, its width */
const EDGE = [0.89, 0.5]

type Points = { ticks: number[]; x: number[]; y: number[] }

/** The moment (as an index into the path) the camera came closest to where the message's was, or -1 when it never was near */
function momentOf(path: Path, eye: Float32Array, at: number, tick: number) {
  const from = Math.max(Math.floor((tick - LAG - path.ticks[0]) * STEPS), 0)
  const to = Math.min(Math.ceil((tick + LEAD - path.ticks[0]) * STEPS), path.ticks.length - 1)
  let best = -1
  let nearest = NEAR
  for (let k = from; k <= to; k++) {
    const distance = Math.hypot(path.eye[k * 3] - eye[at], path.eye[k * 3 + 1] - eye[at + 1], path.eye[k * 3 + 2] - eye[at + 2])
    if (distance < nearest) {
      nearest = distance
      best = k
    }
  }
  return best
}

/**
 * The crosshair over a flight, at the moments the gunner saw what they aimed at: there a replay's picture is theirs, and
 * the crosshair is on the same spot of the ground and of the screen as it was for them. Null when nothing was sent
 */
export function crosshairPoints(flight: ProjectileTrack, aims: TvAimTrack[]): Points | null {
  const path = cameraPath(flight)
  const first = flight.ticks[0]
  const last = flight.ticks[flight.ticks.length - 1]
  const points: Points = { ticks: [], x: [], y: [] }
  for (const aim of aims) {
    if (aim.player !== flight.owner) continue
    for (let i = Math.max(indexAt(aim.ticks, first - 1), 0); i < aim.ticks.length; i++) {
      const tick = aim.ticks[i]
      if (tick < first) continue
      if (tick > last + LAG) break
      const near = momentOf(path, aim.eye, i * 3, tick)
      // After its end a gunner still sees it fly for their lag, but then it only stands where it exploded, or they are back
      // in the launcher
      if (tick > last && (near < 0 || near >= path.ticks.length - STEPS - 1)) continue
      const k = near >= 0 ? near : Math.min(Math.max(Math.round((tick - first) * STEPS), 0), path.ticks.length - 1)
      // The camera looks along its direction with the world's up
      const [fx, fy, fz] = path.dir.subarray(k * 3, k * 3 + 3)
      const flat = Math.hypot(fx, fz)
      if (flat < 1e-3) continue
      const [dx, dy, dz] = aim.dir.subarray(i * 3, i * 3 + 3)
      const depth = fx * dx + fy * dy + fz * dz
      if (depth < 0.1) continue
      const x = (fz * dx - fx * dz) / flat / depth
      const y = -(-fy * fx * dx + flat * flat * dy - fy * fz * dz) / flat / depth
      const n = points.ticks.length
      const moment = Math.max(path.ticks[k], n ? points.ticks[n - 1] : first)
      // The last of several at one moment counts
      const at = n && points.ticks[n - 1] === moment ? n - 1 : n
      points.ticks[at] = moment
      points.x[at] = Math.min(Math.max(x / HALF_HEIGHT / 2, -EDGE[0]), EDGE[0])
      points.y[at] = Math.min(Math.max(y / HALF_HEIGHT / 2, -EDGE[1]), EDGE[1])
    }
  }
  return points.ticks.length ? points : null
}

function pointAt({ ticks, x, y }: Points, tick: number): Cursor {
  let lo = 0
  let hi = ticks.length - 1
  if (tick <= ticks[0]) return { x: x[0], y: y[0] }
  if (tick >= ticks[hi]) return { x: x[hi], y: y[hi] }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (ticks[mid] <= tick) lo = mid
    else hi = mid
  }
  const gap = ticks[hi] - ticks[lo]
  const u = gap <= PAUSE ? (tick - ticks[lo]) / gap : Math.max(1 - (ticks[hi] - tick) / MOVE, 0)
  return { x: x[lo] + (x[hi] - x[lo]) * u, y: y[lo] + (y[hi] - y[lo]) * u }
}

/** The server moves a missile in bursts, which the camera's swing only halves: a tick to each side evens out what is left */
const BLUR = [
  [-1, 0.25],
  [0, 0.5],
  [1, 0.25],
] as const

// ---------------------------------------------------------------- without a message

/** How far around a moment the turning is averaged, ticks: the server gets a player's steering in bursts, so the missile
 *  turns in one tick and not in the next, also for a hand that moves smoothly. Measured on real players' flights */
const SPREAD = 3
/** A missile is not steered in its first ticks */
const UNSTEERED = 6
/** Degrees a second a missile with a centred cursor sinks */
const SINK = 1.7

/**
 * An estimate from how hard the missile turns, which the game makes proportional to the crosshair's offset up to its 45° a
 * second. Measured in the game: 0.30°/s a pixel at 720 lines
 */
export function estimatedCursor({ ticks, rot }: Pick<ProjectileTrack, 'ticks' | 'rot'>, tick: number): Cursor {
  const at = tick - ticks[0]
  let x = 0
  let y = 0
  let weights = 0
  for (let k = Math.max(Math.floor(at - 3 * SPREAD), 0); k + 1 < ticks.length && k < at + 3 * SPREAD; k++) {
    const weight = Math.exp(-(((ticks[k] + ticks[k + 1]) / 2 - tick) ** 2) / (2 * SPREAD * SPREAD))
    weights += weight
    if (k < UNSTEERED) continue
    const turn = (axis: number) => (((((rot[k * 3 + 3 + axis] - rot[k * 3 + axis] + 540) % 360) + 360) % 360) - 180) * TICK_RATE / (ticks[k + 1] - ticks[k])
    x += weight * turn(0) * Math.cos((rot[k * 3 + 1] * Math.PI) / 180)
    y += weight * (turn(1) - SINK)
  }
  if (weights < 1e-9) return CENTRE
  const share = (rate: number) => Math.min(Math.max(rate / 216, -0.21), 0.21)
  return { x: share(x / weights), y: share(y / weights) }
}

// ----------------------------------------------------------------

export class TvCursors {
  private readonly aims: TvAimTrack[]
  private readonly flights = new WeakMap<ProjectileTrack, Points | null>()

  constructor(aims: TvAimTrack[]) {
    this.aims = aims
  }

  /**
   * Where the gunner of a TV missile has the crosshair at a tick, in a picture that is `fov` radians high. A server
   * without the TV aim, or a gunner who never held fire, leaves nothing to go by: then it is the estimate
   */
  at(flight: ProjectileTrack, tick: number, fov = 0.6): Cursor {
    let points = this.flights.get(flight)
    if (points === undefined) this.flights.set(flight, (points = crosshairPoints(flight, this.aims)))
    const cursor = { x: 0, y: 0 }
    if (points)
      for (const [by, weight] of BLUR) {
        const p = pointAt(points, tick + by)
        cursor.x += p.x * weight
        cursor.y += p.y * weight
      }
    else Object.assign(cursor, estimatedCursor(flight, tick))
    // A very wide picture shows less from top to bottom
    const zoom = HALF_HEIGHT / Math.tan(fov / 2)
    return { x: cursor.x * zoom, y: cursor.y * zoom }
  }
}
