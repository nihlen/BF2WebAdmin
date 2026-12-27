import { type Quaternion, Vector3 } from 'three'
import { rotToQuaternion } from '../viewer/coords.ts'

// Sampling the recorded tracks between ticks. A track has a sample a tick while its thing is there; a gap of more than
// MAX_GAP ticks is an absence, and a jump no helicopter can fly is a teleport (a respawn, an admin): neither is bridged.

/** Ticks between two samples that still belong together (types.ts, Track) */
export const MAX_GAP = 4

/** Metres a tick no vehicle or missile covers: 600 m/s. A faster step is a teleport and is not interpolated */
const MAX_STEP = 20

/** The last sample at or before tick, -1 before the first */
export function indexAt(ticks: ArrayLike<number>, tick: number) {
  let low = 0
  let high = ticks.length - 1
  if (high < 0 || tick < ticks[0]) return -1
  if (tick >= ticks[high]) return high
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (ticks[mid] <= tick) low = mid
    else high = mid - 1
  }
  return low
}

/** The index of the sample to show at tick, or -1 when the thing is not there (before, after, or in a gap) */
export function presentAt(ticks: Int32Array, tick: number) {
  const i = indexAt(ticks, tick)
  if (i < 0) return -1
  if (tick - ticks[i] < 1e-3) return i
  // After the last sample, or inside a gap, it stays for a tick: the next sample would have been there
  const next = i + 1 < ticks.length ? ticks[i + 1] : Infinity
  if (next - ticks[i] <= MAX_GAP) return i
  return tick - ticks[i] <= 1 ? i : -1
}

const stepSquared = (p: ArrayLike<number>, a: number, b: number) => {
  const x = p[b * 3] - p[a * 3]
  const y = p[b * 3 + 1] - p[a * 3 + 1]
  const z = p[b * 3 + 2] - p[a * 3 + 2]
  return x * x + y * y + z * z
}

/** Whether samples a and a + 1 belong to one movement */
export function connected(ticks: Int32Array, pos: ArrayLike<number>, a: number, maxStep = MAX_STEP) {
  if (a < 0 || a + 1 >= ticks.length) return false
  const dt = ticks[a + 1] - ticks[a]
  if (dt > MAX_GAP) return false
  const limit = maxStep * dt
  return stepSquared(pos, a, a + 1) <= limit * limit
}

/**
 * The position at tick, from sample i (presentAt) on: a cubic Hermite curve through the samples with their central
 * differences as tangents (Catmull-Rom for even ticks), so slow motion has no 30 Hz corners. In BF2 coordinates of the
 * array, z mirrored into the world.
 */
export function samplePosition(ticks: Int32Array, pos: ArrayLike<number>, i: number, tick: number, out: Vector3, maxStep = MAX_STEP) {
  const o = i * 3
  if (tick <= ticks[i] || !connected(ticks, pos, i, maxStep)) return out.set(pos[o], pos[o + 1], -pos[o + 2])
  const j = i + 1
  const h = ticks[j] - ticks[i]
  const u = Math.min((tick - ticks[i]) / h, 1)
  const before = connected(ticks, pos, i - 1, maxStep) ? i - 1 : i
  const after = connected(ticks, pos, j, maxStep) ? j + 1 : j
  const scaleA = h / (ticks[j] - ticks[before])
  const scaleB = h / (ticks[after] - ticks[i])
  const u2 = u * u
  const u3 = u2 * u
  const h00 = 2 * u3 - 3 * u2 + 1
  const h10 = u3 - 2 * u2 + u
  const h01 = -2 * u3 + 3 * u2
  const h11 = u3 - u2
  const at = (c: number) => {
    const a = pos[o + c]
    const b = pos[j * 3 + c]
    const ma = (b - pos[before * 3 + c]) * scaleA
    const mb = (pos[after * 3 + c] - a) * scaleB
    return h00 * a + h10 * ma + h01 * b + h11 * mb
  }
  return out.set(at(0), at(1), -at(2))
}

/** The rotation at tick, from sample i on: a slerp between the ticks' rotations */
export function sampleRotation(ticks: Int32Array, rot: ArrayLike<number>, i: number, tick: number, out: Quaternion, scratch: Quaternion) {
  rotToQuaternion([rot[i * 3], rot[i * 3 + 1], rot[i * 3 + 2]], out)
  if (tick <= ticks[i] || i + 1 >= ticks.length) return out
  const h = ticks[i + 1] - ticks[i]
  if (h > MAX_GAP) return out
  rotToQuaternion([rot[i * 3 + 3], rot[i * 3 + 4], rot[i * 3 + 5]], scratch)
  return out.slerp(scratch, Math.min((tick - ticks[i]) / h, 1))
}

/** The velocity around sample i in m/s, in the world, over up to `span` ticks either way */
export function sampleVelocity(ticks: Int32Array, pos: ArrayLike<number>, i: number, out: Vector3, span = 2) {
  let a = i
  let b = i
  while (a > 0 && i - a < span && connected(ticks, pos, a - 1)) a--
  while (b < ticks.length - 1 && b - i < span && connected(ticks, pos, b)) b++
  if (a === b) return out.set(0, 0, 0)
  const s = 30 / (ticks[b] - ticks[a])
  return out.set((pos[b * 3] - pos[a * 3]) * s, (pos[b * 3 + 1] - pos[a * 3 + 1]) * s, -(pos[b * 3 + 2] - pos[a * 3 + 2]) * s)
}

export const distance3 = (a: ArrayLike<number>, ia: number, b: ArrayLike<number>, ib: number) =>
  Math.hypot(a[ia * 3] - b[ib * 3], a[ia * 3 + 1] - b[ib * 3 + 1], a[ia * 3 + 2] - b[ib * 3 + 2])

export const vec = (p: ArrayLike<number>, i = 0) => new Vector3(p[i * 3], p[i * 3 + 1], -p[i * 3 + 2])
