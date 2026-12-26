// The game's own cameras: where they are and where they look, against its files and in-game screenshots
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { adjustedFovDegrees, ChaseState, chaseCamera, DeathState, deathCamera, seatCamera } from './cameras.ts'

const pose = () => ({ position: new Vector3(), quaternion: new Quaternion(), fov: 0 })
const forward = (q: Quaternion) => new Vector3(0, 0, -1).applyQuaternion(q)
const turned = (degrees: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (degrees * Math.PI) / 180)
const near = (a: number, b: number, by = 0.01) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`)
const at = new Vector3(100, 200, -50)

test('the chase camera hangs 23 m (AH-1Z) or 28 m (Z-10) behind a point ahead of the helicopter, 14 degrees above it', () => {
  for (const [template, distance] of [['ahe_ah1z', 23], ['ahe_z10', 28]] as const) {
    const out = chaseCamera(new ChaseState(), 'a', at, new Quaternion(), seatCamera(template, 0), false, 0, 0, pose())
    const target = at.clone().add(new Vector3(0, 2.5, -6))
    near(out.position.distanceTo(target), distance)
    near((Math.asin(-forward(out.quaternion).y) * 180) / Math.PI, 14.04)
    near(out.position.x, at.x)
    near((out.fov * 180) / Math.PI, 63.03)
  }
})

test('the chase camera swings after a turn, faster the further it is behind, and stays above the ground', () => {
  const state = new ChaseState()
  const camera = seatCamera('ahe_ah1z', 0)
  const out = pose()
  chaseCamera(state, 'a', at, turned(0), camera, false, 0, 0, out)
  const yaw = () => (Math.atan2(-forward(out.quaternion).x, -forward(out.quaternion).z) * 180) / Math.PI
  chaseCamera(state, 'a', at, turned(60), camera, false, 0.25, 0, out)
  assert.ok(yaw() > 15 && yaw() < 40, `${yaw()}`)
  for (let i = 0; i < 100; i++) chaseCamera(state, 'a', at, turned(60), camera, false, 0.05, 0, out)
  near(yaw(), 60, 0.1)
  chaseCamera(state, 'a', at, turned(60), camera, false, 0.05, () => 300, out)
  assert.equal(out.position.y, 301)
})

test('the camera of the dead backs out of the wreck and puts the killer behind it', () => {
  const state = new DeathState()
  const out = pose()
  const killer = at.clone().add(new Vector3(400, 60, 0))
  deathCamera(state, at, turned(0), 8, killer, 0, () => 0, out)
  near(out.position.distanceTo(at), 0.5)
  for (let i = 0; i < 300; i++) deathCamera(state, at, turned(0), 8, killer, 1 / 30, () => 0, out)
  near(out.position.distanceTo(at), 24, 0.1)
  assert.ok(forward(out.quaternion).x > 0.94, 'it looks over the wreck at the killer')
  assert.ok(out.position.y > at.y + 6)
  // Nobody killed them: it stays behind the wreck
  const alone = pose()
  const fall = new DeathState()
  for (let i = 0; i < 300; i++) deathCamera(fall, at, turned(0), 8, null, 1 / 30, () => 0, alone)
  assert.ok(forward(alone.quaternion).z < -0.94)
})

test("the field of view is the game's from 4:3 to 16:9", () => {
  near(adjustedFovDegrees(1.1, 1920, 1080), 63.03)
  near(adjustedFovDegrees(1.1, 1024, 768), 63.03, 0.1)
  // An upright phone
  near(adjustedFovDegrees(1.1, 390, 844), 85.94, 0.1)
})
