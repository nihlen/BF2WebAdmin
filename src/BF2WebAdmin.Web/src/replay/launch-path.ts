import { MathUtils, type PerspectiveCamera, Quaternion, Scene, Vector3, type WebGLRenderer } from 'three'
import { Ribbon } from './ribbon.ts'
import { TICK_RATE } from './types.ts'
import { makePose, type ReplayWorld } from './world.ts'

// The way a TV missile would go if it was fired now and not turned: a red line from the launcher, to line up with. The
// missile keeps the helicopter's own speed and its motor pushes it along the launcher's direction, so in a sideways flight
// the line bends off. It cannot be turned in its first 0.17 s, which is most of the line.

type Launcher = {
  /** In the helicopter, metres: right, up, back */
  at: Vector3
  direction: Vector3
  /** m/s */
  speed: number
}

/** pitch: degrees down */
const launcher = (right: number, up: number, ahead: number, pitch: number, speed: number): Launcher => ({
  at: new Vector3(right, up, -ahead), direction: new Vector3(0, -Math.sin(MathUtils.degToRad(pitch)), -Math.cos(MathUtils.degToRad(pitch))), speed,
})

/** The TV launchers in the gunners' seats (objects_server.zip ahe_*.con and .tweak) */
const LAUNCHERS: Record<string, Launcher> = {
  ahe_ah1z: launcher(1.29, -0.27, 0.158, 5, 75),
  ahe_z10: launcher(1.903, -0.408, 0.129, 5, 45),
  ahe_havoc: launcher(-2.906, -0.688, 0.567, 10, 45),
}
/** agm114_hellfire_tv.tweak, m/s²: the motor pushes until it is this fast, m/s */
const ACCELERATION = 300
const MAX_SPEED = 125

/** The longest line, metres, and more ticks than any missile takes to its end */
export const LONGEST = 100
const TICKS = 60

const _now = makePose()
const _before = makePose()
const _velocity = new Vector3()
const _direction = new Vector3()
const _step = new Vector3()
const _q = new Quaternion()

/** The path from the launcher of the helicopter root at tick, a point a tick, to `length` metres away. null: it has none */
export function launchPath(world: Pick<ReplayWorld, 'vehiclePose'>, root: number, tick: number, length: number) {
  const at = world.vehiclePose(root, tick, _now)
  const from = at && LAUNCHERS[at.track.template.toLowerCase()]
  if (!from) return null
  const moving = world.vehiclePose(root, tick - 1, _before)
  if (moving) _velocity.subVectors(_now.position, _before.position).multiplyScalar(TICK_RATE)
  else _velocity.set(0, 0, 0)
  _direction.copy(from.direction).applyQuaternion(_q.copy(_now.quaternion))
  const start = _before.position.copy(from.at).applyQuaternion(_now.quaternion).add(_now.position)
  _velocity.addScaledVector(_direction, from.speed)
  const points = [start.clone()]
  while (points.length < TICKS) {
    const last = points[points.length - 1]
    // Half a tick's push is in the way of the tick it comes in
    const push = _velocity.length() < MAX_SPEED ? ACCELERATION / TICK_RATE : 0
    _step.copy(_velocity).addScaledVector(_direction, push / 2).divideScalar(TICK_RATE)
    _velocity.addScaledVector(_direction, push)
    const next = last.clone().add(_step)
    const before = last.distanceTo(start)
    const after = next.distanceTo(start)
    if (after >= length) {
      points.push(last.clone().addScaledVector(_step, (length - before) / (after - before)))
      break
    }
    points.push(next)
  }
  return points
}

/**
 * The line without what is behind the camera, which the launcher is in its crew's own views: of that a ribbon can only draw
 * the piece that comes out in front
 */
export function inFront(points: readonly Vector3[], camera: PerspectiveCamera) {
  const ahead = points.map((p) => -_velocity.copy(p).applyMatrix4(camera.matrixWorldInverse).z > 1)
  return points.filter((_, i) => ahead[i] || ahead[i - 1] || ahead[i + 1])
}

export class LaunchPath {
  /** Its own, drawn after the TV effect: that makes everything before it grey */
  private readonly scene = new Scene()
  private readonly line = new Ribbon('#ff2a1f', TICKS, { width: 3, opacity: 0.95 })

  constructor() {
    this.scene.add(this.line.mesh)
  }

  /** Over the finished picture. through: also what is in front of it, as the cockpit is for its crew */
  render(world: ReplayWorld, root: number, tick: number, length: number, through: boolean, renderer: WebGLRenderer, camera: PerspectiveCamera) {
    const shown = inFront(launchPath(world, root, tick, length) ?? [], camera)
    if (shown.length < 2) return
    this.line.setPoints(shown)
    this.line.mesh.material.depthTest = !through
    const { autoClear } = renderer
    renderer.autoClear = false
    renderer.render(this.scene, camera)
    renderer.autoClear = autoClear
  }

  dispose() {
    this.line.dispose()
  }
}
