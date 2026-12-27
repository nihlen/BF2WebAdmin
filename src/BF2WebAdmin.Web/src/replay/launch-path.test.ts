import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PerspectiveCamera, Quaternion, Vector3 } from 'three'
import { inFront, launchPath } from './launch-path.ts'
import type { ReplayWorld } from './world.ts'

/** A helicopter that flies evenly, in metres a second, and points along -z */
const flying = (template: string, ...speed: [number, number, number]) => ({
  vehiclePose: (_: number, tick: number, out: { position: Vector3; quaternion: Quaternion }) => {
    out.position.set(...speed).multiplyScalar(tick / 30)
    out.quaternion.identity()
    return { track: { template }, i: 0 }
  },
}) as unknown as Pick<ReplayWorld, 'vehiclePose'>
const path = (world: Pick<ReplayWorld, 'vehiclePose'>, length = 20) => launchPath(world, 1, 0, length)

test('from a hover the line goes as far as set along the launcher, five degrees down', () => {
  for (const length of [10, 40, 100]) assert.ok(Math.abs(path(flying('ahe_ah1z', 0, 0, 0), length)!.at(-1)!.distanceTo(new Vector3(1.29, -0.27, -0.158)) - length) < 1e-6)
  const points = path(flying('ahe_ah1z', 0, 0, 0))!
  assert.ok(points[0].distanceTo(new Vector3(1.29, -0.27, -0.158)) < 1e-6)
  const line = points.at(-1)!.clone().sub(points[0])
  assert.ok(Math.abs((Math.asin(-line.y / line.length()) * 180) / Math.PI - 5) < 1e-6)
  assert.equal(line.x, 0)
})

test('the missile keeps the speed of the helicopter', () => {
  const side = (template: string) => {
    const points = path(flying(template, 15, 0, 0))!
    return points.at(-1)!.x - points[0].x
  }
  // 20 m take the AH-1Z's missile 0.19 s, the slower one of the Z-10 0.25 s
  assert.ok(Math.abs(side('ahe_ah1z') - 2.86) < 0.1, `${side('ahe_ah1z')}`)
  assert.ok(Math.abs(side('ahe_z10') - 3.7) < 0.1, `${side('ahe_z10')}`)
})

test('the motor stops at 125 m/s', () => {
  const points = path(flying('ahe_ah1z', 0, 0, 0), 100)!
  const steps = points.slice(1, -1).map((p, i) => p.distanceTo(points[i]) * 30)
  assert.deepEqual(steps.slice(0, 7).map(Math.round), [80, 90, 100, 110, 120, 125, 125])
})

test('a helicopter without the launcher has no line', () => {
  assert.equal(path(flying('usthe_uh60', 0, 0, 0)), null)
})

test('of the part behind the camera only the piece that comes out in front is left', () => {
  const camera = new PerspectiveCamera()
  const line = [3, 2, 1, -5, -10].map((z) => new Vector3(0, 0, z))
  assert.deepEqual(inFront(line, camera).map((p) => p.z), [1, -5, -10])
  assert.deepEqual(inFront(line.slice(0, 3), camera), [])
})
