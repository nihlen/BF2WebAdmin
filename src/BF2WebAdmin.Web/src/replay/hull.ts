import { Quaternion, Vector3 } from 'three'
import { rotToQuaternion } from '../viewer/coords.ts'
import type { Launch } from './match.ts'
import { presentAt, samplePosition, sampleRotation } from './track.ts'
import type { MissileTrace, Replay, VehicleTrack } from './types.ts'

// How near a TV missile came to a helicopter's hull: from each of its steps to the triangles of the collision mesh the
// server tests, where it was tested (blue) and where it was (red). Until this has run a launch knows the distance to the
// helicopter's centre only, which is up to 8 m more. The browser's hitboxes bring the mesh (scene.ts); no scene in here.

/** The triangles of a hull in the vehicle's frame (viewer/coords.ts) with a sphere around each, to skip most of them */
export type HullMesh = { corners: Float32Array; spheres: Float32Array; count: number; radius: number }
export type Hulls = ReadonlyMap<string, HullMesh>

/** Farther than this from the centre a launch keeps that distance: the hull, 14 m long, says little about it */
export const HULL_RANGE = 30

export function hullMesh(positions: ArrayLike<number>, index: ArrayLike<number>, move: (v: Vector3) => Vector3 = (v) => v): HullMesh {
  const count = Math.floor(index.length / 3)
  const corners = new Float32Array(count * 9)
  const spheres = new Float32Array(count * 4)
  let radius = 0
  const p = new Vector3()
  for (let t = 0; t < count; t++) {
    const centre = [0, 0, 0]
    for (let c = 0; c < 3; c++) {
      const v = index[t * 3 + c] * 3
      move(p.set(positions[v], positions[v + 1], positions[v + 2]))
      radius = Math.max(radius, p.length())
      ;[p.x, p.y, p.z].forEach((x, k) => {
        corners[t * 9 + c * 3 + k] = x
        centre[k] += x / 3
      })
    }
    let r = 0
    for (let c = 0; c < 3; c++) r = Math.max(r, Math.hypot(...centre.map((x, k) => corners[t * 9 + c * 3 + k] - x)))
    spheres.set([...centre, r], t * 4)
  }
  return { corners, spheres, count, radius }
}

const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

/** The distance between a segment and a point, squared */
function pointSegment(px: number, py: number, pz: number, a: Vector3, d: Vector3, dd: number) {
  const u = dd > 0 ? clamp(((px - a.x) * d.x + (py - a.y) * d.y + (pz - a.z) * d.z) / dd) : 0
  const x = a.x + d.x * u - px
  const y = a.y + d.y * u - py
  const z = a.z + d.z * u - pz
  return x * x + y * y + z * z
}

const _d = new Vector3()
const _a = new Vector3()
const _b = new Vector3()
const _c = new Vector3()
const _e = new Vector3()
const _p = new Vector3()
const _r = new Vector3()
const _n = new Vector3()
const _best = { distance: Infinity, u: 0, point: new Vector3() }

/** Nearest points of segment a + d*u and segment p + e*v, into _best when nearer */
function edge(a: Vector3, d: Vector3, dd: number, p: Vector3, q: Vector3) {
  _e.subVectors(q, p)
  _r.subVectors(a, p)
  const ee = _e.lengthSq()
  const f = _e.dot(_r)
  const c = d.dot(_r)
  const b = d.dot(_e)
  const denominator = dd * ee - b * b
  let u = denominator > 1e-12 ? clamp((b * f - c * ee) / denominator) : 0
  let v = ee > 0 ? (b * u + f) / ee : 0
  if (v < 0 || v > 1) {
    v = clamp(v)
    u = dd > 0 ? clamp((b * v - c) / dd) : 0
  }
  offer(a, d, u, _p.copy(p).addScaledVector(_e, v))
}

function offer(a: Vector3, d: Vector3, u: number, point: Vector3) {
  const distance = Math.hypot(a.x + d.x * u - point.x, a.y + d.y * u - point.y, a.z + d.z * u - point.z)
  if (distance >= _best.distance) return
  _best.distance = distance
  _best.u = u
  _best.point.copy(point)
}

/** A point of the segment over the inside of the triangle: its foot on the triangle's plane */
function face(a: Vector3, d: Vector3, u: number, nn: number) {
  _p.copy(a).addScaledVector(d, u)
  _p.addScaledVector(_n, -_r.subVectors(_p, _a).dot(_n) / nn)
  const inside = (p: Vector3, q: Vector3) => _e.subVectors(q, p).cross(_r.subVectors(_p, p)).dot(_n) >= 0
  if (inside(_a, _b) && inside(_b, _c) && inside(_c, _a)) offer(a, d, u, _p)
}

/** The least distance between the segment from a to b and the hull, below `limit`; null when it is farther. u: where on the segment */
export function hullDistance(hull: HullMesh, a: Vector3, b: Vector3, limit = Infinity) {
  _best.distance = limit
  const start = limit
  _d.subVectors(b, a)
  const dd = _d.lengthSq()
  const { corners, spheres } = hull
  for (let t = 0; t < hull.count && _best.distance > 0; t++) {
    const s = t * 4
    const reach = _best.distance + spheres[s + 3]
    if (pointSegment(spheres[s], spheres[s + 1], spheres[s + 2], a, _d, dd) >= reach * reach) continue
    const o = t * 9
    _a.set(corners[o], corners[o + 1], corners[o + 2])
    _b.set(corners[o + 3], corners[o + 4], corners[o + 5])
    _c.set(corners[o + 6], corners[o + 7], corners[o + 8])
    _n.subVectors(_b, _a).cross(_e.subVectors(_c, _a))
    const nn = _n.lengthSq()
    if (nn > 1e-12) {
      face(a, _d, 0, nn)
      face(a, _d, 1, nn)
      const along = _d.dot(_n)
      const cross = along ? _r.subVectors(_a, a).dot(_n) / along : -1
      if (cross > 0 && cross < 1) face(a, _d, cross, nn)
    }
    edge(a, _d, dd, _a, _b)
    edge(a, _d, dd, _b, _c)
    edge(a, _d, dd, _c, _a)
  }
  return _best.distance < start ? { distance: _best.distance, u: _best.u, point: _best.point.clone() } : null
}

type Pose = { position: Vector3; quaternion: Quaternion }
const _pose: Pose = { position: new Vector3(), quaternion: new Quaternion() }
const _inverse = new Quaternion()
const _q = new Quaternion()

const missileAt = (trace: MissileTrace, k: number) => new Vector3(trace.pos[k * 3], trace.pos[k * 3 + 1], -trace.pos[k * 3 + 2])

/** The missile's step k - 1 to k in the frame of a pose */
function stepIn(trace: MissileTrace, k: number, pose: Pose) {
  _inverse.copy(pose.quaternion).invert()
  return [k - 1, k].map((i) => missileAt(trace, i).sub(pose.position).applyQuaternion(_inverse)) as [Vector3, Vector3]
}

function testedPose(trace: MissileTrace, target: number, k: number) {
  const { testedPos: p, testedRot: r } = trace.targets[target]
  _pose.position.set(p[k * 3], p[k * 3 + 1], -p[k * 3 + 2])
  rotToQuaternion([r[k * 3], r[k * 3 + 1], r[k * 3 + 2]], _pose.quaternion)
  return _pose
}

/** Where a vehicle was at tick, between its samples when that one is missing */
export function vehiclePoseAt(track: VehicleTrack, tick: number): Pose | null {
  const i = presentAt(track.ticks, tick)
  if (i < 0) return null
  samplePosition(track.ticks, track.pos, i, tick, _pose.position)
  sampleRotation(track.ticks, track.rot, i, tick, _pose.quaternion, _q)
  return _pose
}

/** The closest approach to the hulls of the launch's targets, null without a mesh or out of range */
export function hullApproach(launch: Launch, replay: Replay, hulls: Hulls): Launch['closest'] {
  const { trace } = launch
  if (!trace || !launch.closest || launch.closest.tested > HULL_RANGE) return null
  const steps: { target: number; hull: HullMesh; k: number; least: number }[] = []
  for (const target of launch.targets) {
    const hull = hulls.get(trace.targets[target].template.toLowerCase())
    if (!hull) continue
    for (let k = 1; k < trace.length && trace.firstTick + k <= launch.end; k++) {
      const [a, b] = stepIn(trace, k, testedPose(trace, target, k - 1))
      const d = b.sub(a)
      steps.push({ target, hull, k, least: Math.sqrt(pointSegment(0, 0, 0, a, d, d.lengthSq())) - hull.radius })
    }
  }
  // The most promising steps first: the others are then out of reach without a look at the mesh
  steps.sort((x, y) => x.least - y.least)
  let best: { distance: number; u: number; point: Vector3; target: number; k: number } | null = null
  for (const s of steps) {
    if (best && s.least >= best.distance) break
    const pose = testedPose(trace, s.target, s.k - 1)
    const [a, b] = stepIn(trace, s.k, pose)
    const found = hullDistance(s.hull, a, b, best?.distance)
    if (found) best = { ...found, point: found.point.applyQuaternion(pose.quaternion).add(pose.position), target: s.target, k: s.k }
  }
  if (!best) return null
  const { root, template } = trace.targets[best.target]
  let current = best.distance
  for (const vehicle of replay.vehicles) {
    if (vehicle.id !== root) continue
    const pose = vehiclePoseAt(vehicle, trace.firstTick + best.k)
    if (!pose) continue
    const [a, b] = stepIn(trace, best.k, pose)
    current = hullDistance(hulls.get(template.toLowerCase())!, a, b)?.distance ?? current
    break
  }
  const closest = { tick: trace.firstTick + best.k - 1 + best.u, root, target: best.target, tested: best.distance, current, hull: true, point: best.point.toArray() as [number, number, number] }
  const hit = trace.collisions[0]
  // What the server says it hit is at no distance, whatever the rounding of the recorded poses leaves
  if (hit?.kind === 'object' && hit.root === root && hit.part.toLowerCase() === hit.rootTemplate.toLowerCase()) {
    return { ...closest, tick: launch.impact, tested: 0, current: hit.rewound ? current : 0, point: [hit.p[0], hit.p[1], -hit.p[2]] }
  }
  return closest
}

/** Measures every launch against the hulls, some milliseconds at a time */
export async function measureHulls(launches: Launch[], replay: Replay, hulls: Hulls, pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve))) {
  if (!hulls.size) return
  let since = performance.now()
  for (const launch of launches) {
    launch.closest = hullApproach(launch, replay, hulls) ?? launch.closest
    if (performance.now() - since < 8) continue
    await pause()
    since = performance.now()
  }
}
