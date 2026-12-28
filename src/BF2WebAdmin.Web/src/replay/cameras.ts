import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three'
import {
  adjustedFovDegrees,
  type CameraTemplate,
  ChaseState,
  chaseCamera,
  DeathState,
  deathCamera,
  FlyByState,
  flyByCamera,
  HELI_RADIUS,
  isHelicopter,
  lookAt,
  MISSILE_CAMERA,
  noseCamera,
  seatCamera,
  TV_AIM_CAMERA,
  VIEW_MODES,
} from '../viewer/cameras.ts'
import { forwardOf } from '../viewer/coords.ts'
import { Drag } from '../viewer/drag.ts'
import { hitTarget, isTv, LAUNCH_TICKS, type Launch, launchKeyTick } from './match.ts'
import { indexAt } from './track.ts'
import { type ProjectileTrack, TICK_RATE } from './types.ts'
import { type PlayerSample, type Pose, makePose, type ReplayWorld } from './world.ts'

// Every camera of the player. A rig works out one frame's pose from the replay at a tick; CameraDirector (scene.ts) blends
// between them. The player's own view is the live viewer's: the game's cameras rebuilt from the recorded camera object.

export type CameraMode = 'auto' | 'pov' | 'team' | 'follow' | 'cockpit' | 'chase' | 'orbit' | 'flyby' | 'missile' | 'tv' | 'versus' | 'top' | 'free' | 'impact'

export type Frame = {
  position: Vector3
  quaternion: Quaternion
  /** Vertical, degrees */
  fov: number
  /** The TV launcher's or a missile's picture: crosshair and black and white */
  tv: boolean
  /** The vehicle the camera sits in (its model has to open up) and the seat */
  inside: { root: number; seat: number; cockpit: boolean } | null
  /** The missile the camera rides on: its body is not drawn */
  riding: ProjectileTrack | null
  /** What the player's own view shows, for the HUD */
  label: string
  /** A view that is cut to, not blended */
  cut: boolean
}

export const makeFrame = (): Frame => ({ position: new Vector3(), quaternion: new Quaternion(), fov: 50, tv: false, inside: null, riding: null, label: '', cut: false })

export type RigContext = {
  world: ReplayWorld
  tick: number
  /** Replay seconds since the last frame, 0 while paused; a jump resets the springs */
  dt: number
  jumped: boolean
  width: number
  height: number
  fov: number
  seaLevel: number
  heightAt: (x: number, z: number) => number
  /** Metres from a point towards another before the terrain or a building, Infinity when nothing is between */
  blockedAt: (from: Vector3, to: Vector3) => number
  /** Who killed a player that died at a tick, null nobody */
  killerOf: (player: number, tick: number) => number | null
  user: OrbitInput
}

const UP = new Vector3(0, 1, 0)
const a = makePose()
const b = makePose()
const past = makePose()
const v = new Vector3()
const w = new Vector3()
const RIGHT = new Vector3(1, 0, 0)
const tilt = new Quaternion()
/** The camera behind a missile looks this far (radians) over it */
const MISSILE_TILT = 0.106

/** What dragging and the wheel do to the outside cameras: turn, tilt and zoom around the subject */
/** A camera follows the mouse in about this many ms: over the steps of the mouse, and not felt as late */
export const LOOK_SMOOTHING = 30

export class OrbitInput {
  yaw = 0
  pitch = 0
  zoom = 1
  sensitivity = 1
  enabled = true
  /** Where the mouse has it; yaw, pitch and zoom follow */
  private readonly to = { yaw: 0, pitch: 0, zoom: 1 }
  private dragging = false
  private readonly drag: Drag
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private pinch = 0
  private readonly dom: HTMLElement
  /** The first drag of a camera the auto-director chose */
  onUse: () => void = () => {}

  constructor(dom: HTMLElement) {
    this.dom = dom
    this.drag = new Drag(dom, true)
    dom.addEventListener('pointerdown', this.down)
    dom.addEventListener('pointermove', this.move)
    dom.addEventListener('pointerup', this.up)
    dom.addEventListener('pointercancel', this.up)
    dom.addEventListener('wheel', this.wheel, { passive: false })
  }

  reset() {
    this.yaw = 0
    this.pitch = 0
    this.zoom = 1
    Object.assign(this.to, { yaw: 0, pitch: 0, zoom: 1 })
  }

  update(dtMs: number) {
    const share = 1 - Math.exp(-dtMs / LOOK_SMOOTHING)
    this.yaw += (this.to.yaw - this.yaw) * share
    this.pitch += (this.to.pitch - this.pitch) * share
    this.zoom += (this.to.zoom - this.zoom) * share
  }

  /** Whether the view is being dragged */
  get looking() {
    return this.dragging && this.enabled
  }

  private down = (e: PointerEvent) => {
    if (!this.enabled || (e.button !== 0 && e.button !== 2)) return
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    this.dragging = true
    this.drag.start(e)
    this.pinch = 0
    this.dom.setPointerCapture(e.pointerId)
  }

  private move = (e: PointerEvent) => {
    if (!this.enabled || !this.dragging || !this.pointers.has(e.pointerId)) return
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.pointers.size === 2) {
      const [p, q] = [...this.pointers.values()]
      const distance = Math.hypot(p.x - q.x, p.y - q.y)
      if (this.pinch) this.to.zoom = MathUtils.clamp((this.to.zoom * this.pinch) / Math.max(distance, 1), 0.15, 8)
      this.pinch = distance
      return
    }
    const { x, y } = this.drag.step(e)
    if (x || y) this.onUse()
    this.to.yaw -= x * 0.0035 * this.sensitivity
    this.to.pitch = MathUtils.clamp(this.to.pitch + y * 0.0028 * this.sensitivity, -1.6, 1.5)
  }

  private up = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId)
    this.pinch = 0
    if (!this.pointers.size) {
      this.dragging = false
      this.drag.end()
    } else this.drag.from(...[...this.pointers.values()].slice(0, 1) as [{ x: number; y: number }])
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId)
  }

  private wheel = (e: WheelEvent) => {
    if (!this.enabled) return
    e.preventDefault()
    this.to.zoom = MathUtils.clamp(this.to.zoom * Math.exp(Math.sign(e.deltaY) * 0.12), 0.15, 8)
  }

  dispose() {
    this.drag.dispose()
    this.dom.removeEventListener('pointerdown', this.down)
    this.dom.removeEventListener('pointermove', this.move)
    this.dom.removeEventListener('pointerup', this.up)
    this.dom.removeEventListener('pointercancel', this.up)
    this.dom.removeEventListener('wheel', this.wheel)
  }
}

/** A soldier's chase camera: twice a radius that is at least 2 m (Camera.cpp:768-775) */
const SOLDIER_CAMERA: CameraTemplate = { ...seatCamera('', 0), chaseDistance: 4 }
/** After a jump the chase camera has swung for this long before (ticks), as if it had played up to there */
const CHASE_LEAD = 2 * TICK_RATE

const VERSUS_PITCH = 0.16
/** Where the versus camera may start: the side of the line between the crews and the height, the first with both in sight */
const VERSUS_VIEWS = [0.16, 0.34, 0.55, 0.85].flatMap((pitch) => [0, Math.PI, 0.84, Math.PI + 0.84].map((turn) => [turn, pitch] as const))
/** And the camera at an impact, across the missile's path */
const IMPACT_VIEWS = [0.24, 0.5, 0.9].flatMap((pitch) => [1.15, -1.15, 1.9, -1.9, 0.6, -0.6].map((yaw) => ({ yaw, pitch })))

/** Beside the seat, where the TV launcher's camera is; one that rides on the missile is soon far from the helicopter */
const besideSeat = (camera: Pose, vehicle: Pose) =>
  camera.position.distanceTo(vehicle.position) < 6 && Math.abs(v.copy(camera.position).sub(vehicle.position).applyQuaternion(b.quaternion.copy(vehicle.quaternion).invert()).x) > 0.9

const yawOf = (direction: Vector3) => Math.atan2(-direction.x, -direction.z)

/** The offset from a subject for a yaw (0: south of it, looking north) and a pitch above it */
const offsetAt = (yaw: number, pitch: number, distance: number, out: Vector3) =>
  out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(distance)

const turnTowards = (from: number, to: number, share: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * share

/** Where a launch's missile is at tick, clamped to its flight */
export function missilePose(launch: Launch, tick: number, world: ReplayWorld, out: Pose) {
  const track = launch.track
  const t = MathUtils.clamp(tick, launch.start, launch.end)
  if (track) {
    let i = 0
    while (i < track.ticks.length - 1 && track.ticks[i + 1] <= t) i++
    world.pose(track, i, t, out)
    return out
  }
  const trace = launch.trace!
  const k = MathUtils.clamp(Math.floor(t - trace.firstTick), 0, trace.length - 1)
  const n = Math.min(k + 1, trace.length - 1)
  const u = MathUtils.clamp(t - trace.firstTick - k, 0, 1)
  const p = trace.pos
  out.position.set(p[k * 3] + (p[n * 3] - p[k * 3]) * u, p[k * 3 + 1] + (p[n * 3 + 1] - p[k * 3 + 1]) * u, -(p[k * 3 + 2] + (p[n * 3 + 2] - p[k * 3 + 2]) * u))
  const from = Math.max(n - 1, 0)
  v.set(p[n * 3] - p[from * 3], p[n * 3 + 1] - p[from * 3 + 1], -(p[n * 3 + 2] - p[from * 3 + 2]))
  if (v.lengthSq() > 1e-6) lookAt(w.set(0, 0, 0), v, out.quaternion)
  return out
}

export class Rigs {
  private readonly chaseState = new ChaseState()
  private readonly missileState = new ChaseState()
  private readonly flyByState = new FlyByState()
  private readonly deathState = new DeathState()
  private deathKey = ''
  private readonly pose = { position: new Vector3(), quaternion: new Quaternion(), fov: 1.1 }
  private versusYaw = 0
  private versusDistance = 0
  private readonly versusCentre = new Vector3()
  private versusValid = false
  private readonly topCentre = new Vector3()
  private topHeight = 0
  private topValid = false
  private povKey = ''
  private readonly launches = new WeakMap<ProjectileTrack, { inLauncher: boolean; view: number }>()
  /** How much of its distance a following camera keeps, so that no wall is between it and the helicopter */
  private pull = 1
  private blockedFor = 0
  private versusPitch = VERSUS_PITCH
  private versusCheck = 0
  private impactKey = -1
  private impactView = { yaw: 1.15, pitch: 0.24 }
  private flyByBlocked = false
  private readonly followDirection = new Vector3()
  private followValid = false

  reset() {
    this.chaseState.reset()
    this.missileState.reset()
    this.flyByState.reset()
    this.deathState.reset()
    this.versusValid = this.topValid = this.followValid = this.flyByBlocked = false
    this.pull = 1
    this.blockedFor = 0
    this.impactKey = -1
  }

  /** Moves the camera in front of a wall between it and its subject. A mast that passes for a moment does not count */
  private pullIn(subject: Vector3, c: RigContext, position: Vector3) {
    const distance = subject.distanceTo(position)
    const at = c.blockedAt(subject, position)
    const free = at < distance ? Math.max((at - 1) / distance, Math.min(7 / distance, 1)) : 1
    this.blockedFor = free < 1 ? this.blockedFor + c.dt : 0
    if (c.jumped) this.pull = free
    else if (free < this.pull) {
      if (this.blockedFor > 0.12) this.pull += (free - this.pull) * (1 - Math.exp(-c.dt * 12))
    } else this.pull += (free - this.pull) * (1 - Math.exp(-c.dt * 1.6))
    if (this.pull < 0.999) position.lerpVectors(subject, position, this.pull)
  }

  private fovDegrees(fov: number, c: RigContext) {
    return adjustedFovDegrees(fov, c.width, c.height)
  }

  private keepAbove(position: Vector3, c: RigContext, margin = 2) {
    position.y = Math.max(position.y, Math.max(c.heightAt(position.x, position.z), c.seaLevel) + margin)
  }

  private readonly groundAt = (c: RigContext) => (x: number, z: number) => Math.max(c.heightAt(x, z), c.seaLevel)

  /** The computed pose as this frame's */
  private take(c: RigContext, out: Frame) {
    out.position.copy(this.pose.position)
    out.quaternion.copy(this.pose.quaternion)
    out.fov = this.fovDegrees(this.pose.fov, c)
  }

  /** The game's chase camera (F10; front: F11) behind what a player is in. Its swing depends on the seconds before */
  private follow(key: string, at: NonNullable<ReturnType<ReplayWorld['playerPose']>>, position: Pose, front: boolean, c: RigContext) {
    const template = at.vehicle ? seatCamera(at.vehicle.template, at.player.seated ? at.player.seat : 0) : SOLDIER_CAMERA
    const ground = this.groundAt(c)
    if (c.jumped || !this.chaseState.valid || this.chaseState.subject !== key) {
      this.chaseState.reset()
      const from = at.vehicle ? Math.max(c.tick - CHASE_LEAD, at.vehicle.ticks[0]) : c.tick
      for (let t = from; t < c.tick; t += 2) {
        if (at.vehicle && c.world.vehiclePose(at.vehicle.id, t, past)) chaseCamera(this.chaseState, key, past.position, past.quaternion, template, front, 2 / TICK_RATE, ground, this.pose)
      }
    }
    chaseCamera(this.chaseState, key, position.position, position.quaternion, template, front, c.dt, ground, this.pose)
    w.set(...template.chaseOffset).setZ(-template.chaseOffset[2]).applyQuaternion(position.quaternion).add(position.position)
    return w
  }

  /** What dragging and the wheel add to one of the game's cameras: around the point it looks at */
  private lookAround(target: Vector3, c: RigContext, out: Frame) {
    const { yaw, pitch, zoom } = c.user
    if (!yaw && !pitch && zoom === 1) return
    v.copy(out.position).sub(target)
    const distance = v.length()
    const up = Math.asin(MathUtils.clamp(v.y / Math.max(distance, 1e-3), -1, 1))
    out.position.copy(target).add(offsetAt(Math.atan2(v.x, v.z) + yaw, MathUtils.clamp(up + pitch, -1.5, 1.5), distance * zoom, v))
    this.keepAbove(out.position, c, 1)
    lookAt(out.position, target, out.quaternion)
  }

  /** Behind a player's helicopter as in the game's own third person view; dragging looks around it */
  chase(player: number, c: RigContext, out: Frame) {
    const at = c.world.playerPose(player, c.tick, a)
    if (!at) return false
    const target = this.follow(`chase:${player}:${at.player.root}`, at, a, false, c)
    this.take(c, out)
    this.lookAround(target, c, out)
    out.label = 'Chase'
    return true
  }

  /**
   * A dead player's camera, the game's own: it backs out of the wreck they were shot down in, follows it as it falls and
   * stays where it was last, with the killer behind it, until they spawn. False for the living
   */
  down(player: number, c: RigContext, out: Frame) {
    const at = c.world.playerPose(player, c.tick, a)
    if (at?.since === undefined) return false
    const { since } = at
    // They come back in a new helicopter, with a new camera
    this.chaseState.reset()
    const killer = c.killerOf(player, since)
    const radius = at.vehicle ? HELI_RADIUS : 1
    const ground = this.groundAt(c)
    const step = (tick: number, dt: number) => {
      if (!c.world.playerPose(player, tick, a)) return
      const by = killer === null ? null : c.world.playerPose(killer, tick, b)
      deathCamera(this.deathState, a.position, a.quaternion, radius, by && by.since === undefined ? b.position : null, dt, ground, this.pose)
    }
    const key = `${player}:${since}`
    if (c.jumped || !this.deathState.valid || this.deathKey !== key) {
      // From the death on, so that a jump into it shows what playing up to there does
      this.deathKey = key
      this.deathState.reset()
      for (let tick = since; tick < c.tick; tick++) step(tick, 1 / TICK_RATE)
      step(c.tick, 0)
    } else step(c.tick, c.dt)
    this.take(c, out)
    this.lookAround(w.copy(a.position), c, out)
    out.label = 'Shot down'
    return true
  }

  /** Around a player's helicopter at a fixed bearing */
  orbit(player: number, c: RigContext, out: Frame) {
    const at = c.world.playerPose(player, c.tick, a)
    if (!at) return false
    this.around(a.position, at.vehicle ? 26 : 6, 0.28, 0.6, c, out)
    this.pullIn(a.position, c, out.position)
    out.label = 'Orbit'
    return true
  }

  private around(centre: Vector3, distance: number, pitch: number, yaw: number, c: RigContext, out: Frame) {
    out.position.copy(centre).add(offsetAt(yaw + c.user.yaw, MathUtils.clamp(pitch + c.user.pitch, -1.5, 1.5), distance * c.user.zoom, v))
    this.keepAbove(out.position, c, 0.6)
    lookAt(out.position, centre, out.quaternion)
    out.fov = c.fov
  }

  flyby(player: number, c: RigContext, out: Frame) {
    const at = c.world.playerPose(player, c.tick, a)
    if (!at) return false
    if (c.jumped) this.flyByState.reset()
    c.world.velocity(at.vehicle ?? at.player.track, at.i, w)
    const { x, z } = this.flyByState.valid ? this.flyByState.point : a.position
    flyByCamera(this.flyByState, `${player}:${at.player.root}`, a.position, a.quaternion, w, Math.max(c.heightAt(x, z), c.seaLevel), this.pose, seatCamera(at.vehicle?.template ?? '', 0).worldFov)
    out.position.copy(this.pose.position)
    out.quaternion.copy(this.pose.quaternion)
    // The point it is seen from can be behind a building: then it is followed instead, for the whole shot
    if (c.jumped) this.flyByBlocked = c.blockedAt(a.position, out.position) < out.position.distanceTo(a.position)
    if (this.flyByBlocked) return this.chase(player, c, out)
    out.fov = this.fovDegrees(this.pose.fov, c)
    out.label = 'Fly-by'
    return true
  }

  /** Behind a flying missile, its target ahead */
  missile(launch: Launch, c: RigContext, out: Frame) {
    missilePose(launch, c.tick, c.world, a)
    forwardOf(a.quaternion, v)
    if (!this.followValid || c.jumped) this.followDirection.copy(v)
    else this.followDirection.lerp(v, 1 - Math.exp(-c.dt * 5)).normalize()
    this.followValid = true
    const yaw = yawOf(this.followDirection)
    const pitch = Math.asin(MathUtils.clamp(-this.followDirection.y, -1, 1))
    // After its hit it backs away along the missile's path and keeps what was hit in the picture, as it falls
    const after = hitTarget(launch) ? (c.tick - launch.end) / TICK_RATE : 0
    const u = after > 0 && launch.hitRoot && c.world.wreckPose(launch.hitRoot, launch.end, c.tick, b) ? MathUtils.smoothstep(after, 0, 1.4) : 0
    const centre = u ? a.position.lerp(b.position, u) : a.position
    out.position.copy(centre).add(offsetAt(yaw + c.user.yaw, MathUtils.clamp(pitch + 0.17 + 0.1 * u + c.user.pitch, -1.5, 1.5), (8.5 + 17 * u) * c.user.zoom, w))
    this.keepAbove(out.position, c, 1)
    // It turns around the missile, which keeps its place in the picture: a little below the middle, with room for what is ahead
    lookAt(out.position, centre, out.quaternion)
    out.quaternion.multiply(tilt.setFromAxisAngle(RIGHT, MISSILE_TILT * (1 - u)))
    out.fov = c.fov
    out.label = 'Missile'
    return true
  }

  /**
   * A TV missile's camera, into `pose`: it swings after the missile from the launch on. After a jump that swing is worked
   * out, so a paused link shows the picture its gunner had, with their crosshair on what they aimed at
   */
  private ride(state: ChaseState, subject: string, start: number, poseAt: (tick: number, out: Pose) => void, front: boolean, c: RigContext) {
    const step = (tick: number, dt: number) => {
      poseAt(tick, past)
      chaseCamera(state, subject, past.position, past.quaternion, MISSILE_CAMERA, front, dt, this.groundAt(c), this.pose)
    }
    if (!c.jumped && state.valid && state.subject === subject) return step(c.tick, c.dt)
    state.reset()
    let t = start
    for (; t < c.tick; t += 0.5) step(t, 0.5 / TICK_RATE)
    step(c.tick, Math.max(c.tick - t + 0.5, 0) / TICK_RATE)
  }

  /** The missile's own TV camera, as its gunner has it */
  tv(launch: Launch, c: RigContext, out: Frame) {
    this.ride(this.missileState, `launch:${launch.index}`, launch.start, (t, pose) => missilePose(launch, t, c.world, pose), false, c)
    out.position.copy(this.pose.position)
    out.quaternion.copy(this.pose.quaternion)
    out.fov = this.fovDegrees(this.pose.fov, c)
    out.tv = out.cut = true
    out.riding = launch.track
    out.label = 'Missile TV'
    return true
  }

  /** Around where a missile hit or came closest */
  impact(launch: Launch, c: RigContext, out: Frame) {
    const at = launchKeyTick(launch)
    missilePose(launch, at, c.world, a)
    let distance = 26
    const target = launch.closest?.root ?? launch.hitRoot
    if (target && c.world.vehiclePose(target, at, b)) {
      // Both the missile and its target in the picture, seen across the missile's path
      distance = Math.max(a.position.distanceTo(b.position) * 1.7 + 14, 24)
      a.position.lerp(b.position, 0.5)
    }
    forwardOf(a.quaternion, v)
    const across = yawOf(v)
    if (this.impactKey !== launch.index) {
      this.impactKey = launch.index
      const centre = a.position.clone()
      const eye = new Vector3()
      let best = -1
      for (const view of IMPACT_VIEWS) {
        eye.copy(centre).add(offsetAt(across + view.yaw, view.pitch, distance, v))
        const free = Math.min(c.blockedAt(centre, eye) / distance, 1) - (eye.y < c.heightAt(eye.x, eye.z) + 0.6 ? 0.5 : 0)
        if (free <= best) continue
        best = free
        this.impactView = view
        if (free >= 1) break
      }
    }
    this.around(a.position, distance, this.impactView.pitch, across + this.impactView.yaw, c, out)
    out.label = 'Impact'
    return true
  }

  /** Both helicopters, seen from the side of the line between them */
  versus(c: RigContext, out: Frame) {
    const one = c.world.crewVehicle(0, c.tick)
    const two = c.world.crewVehicle(1, c.tick)
    if (!one || !two) return false
    c.world.pose(one.track, one.i, c.tick, a)
    c.world.pose(two.track, two.i, c.tick, b)
    const centre = w.copy(a.position).lerp(b.position, 0.5)
    const separation = a.position.distanceTo(b.position)
    const across = v.copy(b.position).sub(a.position).setY(0)
    let yaw = Math.atan2(across.x, across.z) + Math.PI / 2 - 0.42
    // The nearer of the two sides, or it swings around when they cross
    if (this.versusValid && Math.cos(yaw - this.versusYaw) < 0) yaw += Math.PI
    const aspect = c.width / Math.max(c.height, 1)
    const half = Math.tan((c.fov * Math.PI) / 360) * Math.min(aspect, 1.9)
    const fresh = !this.versusValid || c.jumped
    if (fresh) {
      this.versusYaw = yaw
      this.versusPitch = VERSUS_PITCH
      let best = -1
      for (const [turn, pitch] of VERSUS_VIEWS) {
        const free = this.versusFree(c, centre, yaw + turn, pitch)
        if (free <= best) continue
        best = free
        this.versusYaw = yaw + turn
        this.versusPitch = pitch
        if (free === 2) break
      }
      yaw = this.versusYaw
    } else if ((this.versusCheck += c.dt) > 0.25) {
      // Higher when something gets in between, down again when the usual height is free
      const step = Math.min(this.versusCheck, 0.5)
      this.versusCheck = 0
      if (this.versusFree(c, centre, this.versusYaw, this.versusPitch) < 2) this.versusRise = 0.28
      else if (this.versusPitch > VERSUS_PITCH && this.versusFree(c, centre, this.versusYaw, this.versusPitch - 0.18) === 2) this.versusRise = -0.1
      else this.versusRise = 0
      if (this.versusPitch + this.versusRise * step > 1.1) this.versusRise = 0
    }
    if (!fresh) this.versusPitch = MathUtils.clamp(this.versusPitch + this.versusRise * c.dt, VERSUS_PITCH, 1.1)
    else this.versusRise = 0
    const distance = Math.max((separation * 0.62) / half, this.versusFit(c, centre, 0.62), 38)
    if (fresh) {
      this.versusDistance = distance
      this.versusCentre.copy(centre)
    } else {
      this.versusYaw = turnTowards(this.versusYaw, yaw, 1 - Math.exp(-c.dt * 0.8))
      // Out fast, or the faster helicopter leaves the picture; in slowly
      this.versusDistance += (distance - this.versusDistance) * (1 - Math.exp(-c.dt * (distance > this.versusDistance ? 5 : 1.1)))
      this.versusCentre.lerp(centre, 1 - Math.exp(-c.dt * 3))
    }
    this.versusValid = true
    this.around(this.versusCentre, this.versusDistance, this.versusPitch, this.versusYaw, c, out)
    out.label = 'Versus'
    return true
  }

  private versusRise = 0

  /** How many of the two helicopters (in a and b) are in sight from a yaw and a pitch around centre */
  private versusFree(c: RigContext, centre: Vector3, yaw: number, pitch: number) {
    const tan = Math.tan((c.fov * Math.PI) / 360) * Math.min(c.width / Math.max(c.height, 1), 1.9)
    const distance = Math.max((a.position.distanceTo(b.position) * 0.62) / tan, this.versusValid ? this.versusDistance : 0, 38) * c.user.zoom
    const eye = offsetAt(yaw + c.user.yaw, MathUtils.clamp(pitch + c.user.pitch, -1.5, 1.5), distance, new Vector3()).add(centre)
    this.keepAbove(eye, c, 0.6)
    return [a, b].filter((p) => c.blockedAt(p.position, eye) >= p.position.distanceTo(eye)).length
  }

  /** The distance from centre at which both helicopters (in a and b) are within `share` of the picture's half width */
  private versusFit(c: RigContext, centre: Vector3, share: number) {
    const tan = Math.tan((c.fov * Math.PI) / 360)
    const pitch = MathUtils.clamp(this.versusPitch + c.user.pitch, -1.5, 1.5)
    const back = offsetAt(this.versusYaw + c.user.yaw, pitch, 1, new Vector3())
    const right = new Vector3().crossVectors(UP, back).normalize()
    const up = new Vector3().crossVectors(back, right)
    let distance = 0
    for (const pose of [a, b]) {
      const d = pose.position.clone().sub(centre)
      const wide = Math.abs(d.dot(right)) / (share * tan * (c.width / Math.max(c.height, 1)))
      const high = Math.abs(d.dot(up)) / (0.5 * tan)
      distance = Math.max(distance, Math.max(wide, high) + d.dot(back))
    }
    return distance
  }

  /** From straight above, north up */
  top(c: RigContext, out: Frame) {
    const spots: Vector3[] = []
    for (const crew of [0, 1] as const) {
      const at = c.world.crewVehicle(crew, c.tick)
      if (at) spots.push(c.world.pose(at.track, at.i, c.tick, a).position.clone())
    }
    if (!spots.length) {
      if (!this.topValid) return false
    } else {
      const centre = spots.reduce((s, p) => s.add(p), new Vector3()).divideScalar(spots.length)
      const span = spots.length > 1 ? spots[0].distanceTo(spots[1]) : 150
      const height = Math.max(span * 1.5, 260)
      if (!this.topValid || c.jumped) {
        this.topCentre.copy(centre)
        this.topHeight = height
      } else {
        this.topCentre.lerp(centre, 1 - Math.exp(-c.dt * 1.5))
        this.topHeight += (height - this.topHeight) * (1 - Math.exp(-c.dt))
      }
      this.topValid = true
    }
    const tilt = MathUtils.clamp(c.user.pitch, -0.9, 0)
    out.position.copy(this.topCentre).add(offsetAt(c.user.yaw, Math.PI / 2 - 0.002 + tilt, this.topHeight * c.user.zoom, v))
    lookAt(out.position, this.topCentre, out.quaternion)
    out.fov = 40
    out.label = 'Tactical'
    return true
  }

  /** Where a TV missile's gunner has the camera once the launch is over: in the launcher as a bot's, and in which view */
  private settled(player: number, track: ProjectileTrack, { world }: RigContext) {
    let settled = this.launches.get(track)
    if (!settled) {
      const last = track.ticks.length - 1
      const i = Math.min(LAUNCH_TICKS, last)
      const [camera, seat] = [makePose(), makePose()]
      const aim = world.aim(player, track.ticks[i], camera, makePose())
      const at = world.playerPose(player, track.ticks[i], seat)
      settled = { inLauncher: !!aim?.camera && !!at?.vehicle && besideSeat(camera, seat), view: world.playerAt(player, track.ticks[i])?.view ?? 1 }
      this.launches.set(track, settled)
    }
    return settled
  }

  /**
   * The player's own view: the recorded camera object inside, in the nose and trace views, the chase and fly-by views
   * computed from the vehicle as the game's client does, and the TV launcher's and the TV missile's cameras. With
   * `inside` always from the seat, whatever view they used.
   */
  pov(player: number, c: RigContext, out: Frame, inside = false): PlayerSample | null {
    const { world, tick } = c
    const at = world.playerPose(player, tick, a)
    if (!at) return null
    const p = at.player
    const camera = makePose()
    const aim = p.life !== 0 ? world.aim(player, tick, camera, makePose()) : null
    if (!aim?.camera) return null
    const template = at.vehicle?.template ?? ''
    const gunner = p.seat === 1 && isHelicopter(template)
    const inLauncher = gunner && besideSeat(camera, a)

    // Their TV missile's camera: the camera object rides on it until they leave it, and there is no way back onto it:
    // in the launcher again they see the launcher's picture while the missile flies on. Bot gunners stay in the
    // launcher's camera on the server from the launch on, although a client switches to the missile: then its camera is
    // worked out from its flight
    let missile: { inferred: boolean; track: ProjectileTrack } | null = null
    let view = inside ? 1 : p.view
    for (const { track, i } of world.flightsAt(tick)) {
      if (track.owner !== player || !isTv(track.template)) continue
      const launching = tick - track.ticks[0] < LAUNCH_TICKS
      const left = world.launchOf(track)?.left ?? -1
      const rides = tick < left + 1
      if (!rides && (left >= 0 || !gunner || !(launching || inLauncher) || !this.settled(player, track, c).inLauncher)) continue
      missile = { inferred: !rides, track }
      // The server's camera moves between the launcher, the seat and the missile in these ticks: what it settles on
      if (!launching) continue
      if (rides) world.pose(track, i, tick, camera)
      if (!inside) view = this.settled(player, track, c).view
    }
    const key = `${player}:${p.root}:${view}:${missile ? (missile.inferred ? 'inferred' : 'tv') : ''}`
    if (key !== this.povKey || c.jumped) {
      this.povKey = key
      this.chaseState.reset()
      this.flyByState.reset()
    }
    const front = view === 4
    out.cut = true
    const direct = (fov: number) => {
      out.position.copy(camera.position)
      out.quaternion.copy(camera.quaternion)
      out.fov = this.fovDegrees(fov, c)
    }
    const computed = () => this.take(c, out)
    if (missile) {
      if (missile.inferred || view === 3 || view === 4) {
        const { track } = missile
        this.ride(this.chaseState, `missile:${key}:${track.ticks[0]}`, track.ticks[0], (t, pose) => world.pose(track, Math.max(indexAt(track.ticks, t), 0), t, pose), front && !missile.inferred, c)
        computed()
      } else direct(MISSILE_CAMERA.insideFov)
      out.tv = true
      out.riding = missile.track
      out.label = missile.inferred ? 'TV missile (inferred)' : 'TV missile'
    } else if (inLauncher) {
      direct(TV_AIM_CAMERA.insideFov)
      out.tv = true
      out.label = 'TV launcher'
      out.inside = { root: p.root, seat: p.seat, cockpit: false }
    } else {
      const seat: CameraTemplate = seatCamera(template, p.seated ? p.seat : 0)
      out.label = VIEW_MODES[view] ?? 'Camera'
      if (view === 2) {
        noseCamera(camera.position, camera.quaternion, a.quaternion, seat, p.seat !== 0, this.pose)
        if (p.seated) out.inside = { root: p.root, seat: p.seat, cockpit: false }
        computed()
      } else if (view === 3 || view === 4) {
        this.follow(key, at, a, front, c)
        computed()
      } else if (view === 5) {
        if (at.vehicle) world.velocity(at.vehicle, at.i, w)
        else w.set(0, 0, 0)
        flyByCamera(this.flyByState, key, camera.position, a.quaternion, w, c.seaLevel, this.pose, seat.worldFov)
        computed()
      } else {
        direct(view === 1 ? seat.insideFov : seat.worldFov)
        if (p.seated && view === 1) {
          out.inside = { root: p.root, seat: p.seat, cockpit: true }
          out.label = p.seat === 1 ? 'Gunner' : 'Pilot'
        }
      }
    }
    return p
  }
}

/** Applies a frame to the camera */
export function applyFrame(camera: PerspectiveCamera, frame: Frame) {
  camera.position.copy(frame.position)
  camera.quaternion.copy(frame.quaternion)
  if (Math.abs(camera.fov - frame.fov) > 1e-3) {
    camera.fov = frame.fov
    camera.updateProjectionMatrix()
  }
}

/** A gunner who leaves their missile this many ticks before it hits a helicopter leaves it with the hit */
const LEFT_WITH_HIT = 5

/** Whether a TV missile's gunner had its picture until it exploded: many leave it before, for their helicopter's own views */
export function rodeToTheEnd(launch: Launch, c: RigContext) {
  if (hitTarget(launch) && launch.left >= launch.end - LEFT_WITH_HIT) return true
  const frame = makeFrame()
  return !!new Rigs().pov(launch.owner, { ...c, tick: launch.end, jumped: true }, frame) && !!launch.track && frame.riding === launch.track
}
