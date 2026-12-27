import { Quaternion, Vector3 } from 'three'
import { forwardOf, upOf } from '@/viewer/coords'
import type { Picture, ReplayScene } from '../../scene'
import type { RoseState } from '../../radio'
import { type Replay, TICK_RATE, type VehicleTrack } from '../../types'
import { makePose } from '../../world'
import { AmmoCounter, type AmmoKind } from './ammo'
import type { GameHudAssets, HeliHud, ValueName } from './assets'

// What the game's instruments show at a tick, worked out from the recording the way the game does from its vehicle.

/** The seats as their dots show them */
type Seat = 'own' | 'mate' | 'empty'

export type GameHudValues = Record<ValueName, number> & {
  heli: HeliHud
  part: 'pilot' | 'gunner' | 'tv'
  /** The nose's height over the horizon and the bank to the right, radians */
  pitch: number
  bank: number
  /** Where the hover mark is, in metres from where the helicopter stopped; null while it flies */
  hover: { x: number; z: number } | null
  seats: [Seat, Seat]
  weapon: { rounds: number; endless: boolean; reloading: boolean }
  /** The picture comes from a missile in the air */
  missile: boolean
  cursor: { x: number; y: number } | null
  /** The radio menu while it is open */
  rose: RoseState | null
}

const CLIMB_NEEDLE = 0.4 * Math.PI // a turn's share for each 10 m/s: 4π over the game's top climb of 10, times 0.1
const HOVER_SPEED = 0.5
const HOVER_REACH = 10
const HOVER_BACK = 60 * TICK_RATE
const TORQUE_TICKS = 45
/** How long a TV missile flies at most: timeToLive of agm114_hellfire_tv */
const TV_FLIGHT_TICKS = 3.5 * TICK_RATE

const clamp = (v: number, min = 0, max = 1) => Math.min(Math.max(v, min), max)

const pose = makePose()
const sample = makePose()
const camera = makePose()
const weapon = makePose()
const v = new Vector3()
const w = new Vector3()
const up = new Vector3()
const q = new Quaternion()

export class GameHudReader {
  private readonly scene: ReplayScene
  private readonly assets: GameHudAssets
  private ammo: AmmoCounter
  /** What the ammunition was counted from */
  private counted: Replay
  private readonly hover = new HoverMark()

  constructor(scene: ReplayScene, assets: GameHudAssets) {
    this.scene = scene
    this.assets = assets
    this.counted = scene.replay
    this.ammo = this.count()
  }

  private count() {
    return new AmmoCounter(this.scene.replay, this.scene.match.rounds.map((r) => r.start))
  }

  /** null unless `picture` is a player's own from an attack helicopter */
  read(tick: number, { frame, player: observed }: Picture): GameHudValues | null {
    if (this.counted !== this.scene.replay) {
      this.counted = this.scene.replay
      this.ammo = this.count()
    }
    const { world, seaLevel } = this.scene
    const { inside, tv, riding } = frame
    if (!inside && !tv) return null
    const id = riding ? riding.owner : observed
    const player = world.playerAt(id, tick)
    const root = inside?.root ?? (player?.seated ? player.root : 0)
    const at = world.vehicleAt(root, tick)
    if (!at) return null
    const heli = this.assets.heli(at.track.template)
    if (!heli) return null
    const { track, i } = at
    const seat = inside?.seat ?? player?.seat ?? 1
    if (seat > 1) return null
    const part = tv ? 'tv' : seat === 1 ? 'gunner' : 'pilot'

    world.pose(track, i, tick, pose)
    const next = Math.min(i + 1, track.ticks.length - 1)
    const share = next > i ? clamp((tick - track.ticks[i]) / (track.ticks[next] - track.ticks[i])) : 0
    world.velocity(track, i, v)
    if (share) v.lerp(world.velocity(track, next, w), share)
    const climb = v.y
    const speed = v.length()
    const nose = forwardOf(pose.quaternion, v)
    const heading = Math.atan2(nose.x, -nose.z)
    const pitch = Math.asin(clamp(nose.y, -1, 1))
    // The right wing below the horizon is a bank to the right
    const bank = Math.atan2(-w.set(1, 0, 0).applyQuaternion(pose.quaternion).y, upOf(pose.quaternion, up).y)

    const crew = world.crewOf(root, tick)
    const kind: AmmoKind = tv ? 'tv' : seat === 1 ? 'gun' : 'pilot'
    const spec = heli.weapons[kind]
    const ammo = this.ammo.at(root, kind, spec, tick)
    const torque = this.torque(track, i)
    return {
      heli, part, pitch, bank, heading, climb: climb * CLIMB_NEEDLE * 0.1, torque, torqueAngle: torque * 2 * Math.PI, torqueText: Math.ceil(torque * 100),
      // The game writes ten times the metres a second and calls it km
      speed: Math.round(speed * 3.6), altitude: Math.ceil(pose.position.y - seaLevel),
      gunner: -this.gunnerYaw(crew.find((p) => p.seat === 1)?.id ?? -1, tick),
      hover: part === 'pilot' ? this.hover.at(track, i, pose.position) : null,
      // The recording has no soldier's health in it: whole while they live
      health: player?.life === 1 ? 1 : 0,
      armor: track.health[i],
      seats: [0, 1].map((n) => (n === seat ? 'own' : crew.some((p) => p.seat === n) ? 'mate' : 'empty')) as [Seat, Seat],
      rounds: ammo.rounds, magazines: ammo.magazines ?? 0, ammo: ammo.rounds / spec.rounds, reload: ammo.reload ?? 1,
      weapon: { rounds: spec.rounds, endless: ammo.magazines === null, reloading: ammo.reload !== null },
      missile: riding !== null,
      missileLife: riding ? clamp(1 - (tick - riding.ticks[0]) / TV_FLIGHT_TICKS) : 0,
      cursor: this.scene.tvCursor(frame),
      rose: this.scene.settings.radio ? this.scene.radio.rose(id, tick) : null,
    }
  }

  /** How far right of the nose the gunner looks, radians */
  private gunnerYaw(gunner: number, tick: number) {
    const aim = gunner < 0 ? null : this.scene.world.aim(gunner, tick, camera, weapon)
    if (!aim?.weapon) return 0
    const ahead = forwardOf(q.copy(pose.quaternion).invert().multiply(weapon.quaternion), v)
    return Math.atan2(ahead.x, -ahead.z)
  }

  /**
   * An estimate: the recording has no torque. The game's gauge follows the pilot's collective, slowly: full when they climb
   * with all of it, and near nothing when the helicopter holds its height by itself. So it is read off what the collective
   * does: the climb, and the tilt that would let the helicopter sink without it. Averaged over the time the gauge lags
   */
  private torque(track: VehicleTrack, i: number) {
    const { world } = this.scene
    let sum = 0
    let n = 0
    for (let k = i; k >= 0 && k > i - TORQUE_TICKS; k -= 3) {
      world.pose(track, k, track.ticks[k], sample)
      const tilt = Math.sqrt(1 - clamp(upOf(sample.quaternion, w).y) ** 2)
      const moving = world.velocity(track, k, v).lengthSq() > 0.25
      sum += moving ? clamp(v.y / 9 + tilt * 1.6) : 0
      n++
    }
    return n ? sum / n : 0
  }
}

/**
 * The hover mark: it comes when the helicopter stands still, and drifts away from the middle by how far it has moved since.
 * (The game adds the northern place where it should take it off, so there the mark only stays south of the map's middle)
 */
class HoverMark {
  private track: VehicleTrack | null = null
  private i = -1
  private anchor: { x: number; z: number } | null = null

  at(track: VehicleTrack, i: number, position: Vector3) {
    if (track !== this.track || i < this.i || i - this.i > TICK_RATE) {
      this.track = track
      this.i = Math.max(i - HOVER_BACK, 0) - 1
      this.anchor = null
    }
    while (this.i < i) this.step(track, ++this.i)
    return this.anchor && { x: position.x - this.anchor.x, z: -position.z - this.anchor.z }
  }

  private step({ ticks, pos }: VehicleTrack, i: number) {
    const x = pos[i * 3]
    const z = pos[i * 3 + 2]
    if (this.anchor && (Math.abs(x - this.anchor.x) > HOVER_REACH || Math.abs(z - this.anchor.z) > HOVER_REACH)) this.anchor = null
    const last = Math.max(i - 1, 0)
    const seconds = (ticks[i] - ticks[last]) / TICK_RATE
    if (this.anchor || !seconds) return
    if (Math.abs(x - pos[last * 3]) / seconds <= HOVER_SPEED && Math.abs(z - pos[last * 3 + 2]) / seconds <= HOVER_SPEED) this.anchor = { x, z }
  }
}
