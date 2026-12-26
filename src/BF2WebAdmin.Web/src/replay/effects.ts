import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
} from 'three'
import { rotToQuaternion } from '@/viewer/coords'
import type { HeliInfo, Models } from './helis'
import { DOT, SpriteBatch, type Sheet } from './sprites'
import { TICK_RATE, type ProjectileTrack, type Replay, type ReplayEvent, type VehicleTrack } from './types'

// Everything short-lived in a replay: tracers, rockets, missiles, smoke, impacts, explosions. All of it is a function of
// the replay's time (now minus the effect's birth, and a seed), so it scrubs, pauses and plays at any speed. Nothing is
// kept from one frame to the next but caches of what never changes, such as where a bullet lands.

/** The game's gravity, m/s². The guns' projectiles have no gravityModifier and no drag */
const GRAVITY = 14.73
/** timeToLive of the guns' projectiles; what has hit nothing by then bursts in the air */
const BULLET_LIFE = 2.5
/** Half a tracer's length, in seconds of its flight */
const TRACER_SECONDS = 0.013
const DEBRIS_MAX = 260
const DEBRIS_LIFE = 9
const FLARE_LIFE = 3

type Kind = 'missile' | 'rocket' | 'flare' | 'bullet'

/** The game's names: agm114_hellfire_tv, ahe_ah1z_HydraLauncher_Projectile, ahe_z10_S8Launcher_Projectile, ..._flareLauncher_Projectile */
function kindOf(template: string): Kind {
  const name = template.toLowerCase()
  if (name.includes('flare')) return 'flare'
  if (/hydra|s8launcher|rocket/.test(name)) return 'rocket'
  if (/hellfire|missile|tow|kh29|maverick|agm|aim9|aa11|igla|sidewinder/.test(name)) return 'missile'
  return 'bullet'
}

/** A repeatable random number in 0..1 from two integers */
function random(a: number, b: number) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35)
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  h = Math.imul(h, 0x27d4eb2d)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** 0 at the start, 1 from `rise` on, back to 0 at 1 */
const swell = (t: number, rise: number) => (t <= 0 || t >= 1 ? 0 : t < rise ? t / rise : 1 - (t - rise) / (1 - rise))

/** The last index with ticks[i] <= t, -1 before the first */
function indexAt(ticks: Int32Array, t: number) {
  const n = ticks.length
  if (!n || t < ticks[0]) return -1
  // Most tracks have every tick
  const guess = Math.floor(t) - ticks[0]
  if (guess < n && ticks[guess] === Math.floor(t)) return guess
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ticks[mid] <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

type Body = { mesh: InstancedMesh; local: Matrix4 }

/** Copies of a small model in as many draw calls as it has meshes */
class Instances {
  readonly bodies: Body[] = []
  private readonly max: number
  private n = 0

  constructor(model: Object3D, max: number, group: Group) {
    this.max = max
    model.updateMatrixWorld(true)
    model.traverseVisible((o) => {
      const mesh = o as Mesh
      if (!mesh.isMesh) return
      this.add(mesh.geometry, mesh.material as Material, mesh.matrixWorld, group)
    })
  }

  private add(geometry: BufferGeometry, material: Material, local: Matrix4, group: Group) {
    const mesh = new InstancedMesh(geometry, material, this.max)
    mesh.frustumCulled = false
    mesh.castShadow = true
    mesh.count = 0
    this.bodies.push({ mesh, local: local.clone() })
    group.add(mesh)
  }

  begin() {
    this.n = 0
  }

  put(matrix: Matrix4) {
    if (this.n >= this.max) return
    for (const b of this.bodies) b.mesh.setMatrixAt(this.n, _m2.multiplyMatrices(matrix, b.local))
    this.n++
  }

  end() {
    for (const { mesh } of this.bodies) {
      mesh.count = this.n
      mesh.visible = this.n > 0
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, this.n * 16)
      mesh.instanceMatrix.needsUpdate = this.n > 0
    }
  }

  dispose() {
    for (const { mesh } of this.bodies) mesh.dispose()
  }
}

type Flight = {
  track: ProjectileTrack
  kind: Kind
  first: number
  last: number
  /** Metres flown at each sample */
  length: Float32Array
}

type Vehicle = { track: VehicleTrack; info: HeliInfo; seed: number }

type Blast = {
  t: number
  /** World */
  x: number
  y: number
  z: number
  /** The wreck's or helicopter's velocity, m/s */
  vx: number
  vy: number
  vz: number
  size: number
  seed: number
  kind: 'missile' | 'rocket' | 'vehicle'
  /** Worked out when first drawn: 'air', 'ground', 'water' */
  surface: Surface | null
  ground: number
}

type Surface = 'air' | 'ground' | 'water' | 'metal'
const SURFACES: Surface[] = ['air', 'ground', 'water', 'metal']

const DEFAULT_INFO: HeliInfo = { smoke: new Vector3(0, 0.8, 2.5), smokeAt: [0.6, 0.35, 0.1], muzzle: (_aim, out) => out.set(0, -1, -5) }

const _m = new Matrix4()
const _m2 = new Matrix4()
const _p = new Vector3()
const _v = new Vector3()
const _s = new Vector3()
const _q = new Quaternion()
const _r = new Quaternion()
/** A shot from further than this (metres) from the model's muzzle flashes where the server had it */
const MUZZLE_NEAR = 5
const _q2 = new Quaternion()
const ONE = new Vector3(1, 1, 1)

export class Effects {
  readonly group = new Group()
  private readonly models: Models
  private readonly sprites: SpriteBatch
  private readonly missiles: Instances
  private readonly rockets: Instances
  private readonly debris: Instances
  private readonly debrisGeometry = new BoxGeometry(1, 1, 1)
  private readonly debrisMaterial = new MeshStandardMaterial({ color: '#2a2826', roughness: 0.9, metalness: 0.2 })
  private readonly sheet: Record<SheetName, Sheet>

  private heightAt: (x: number, z: number) => number = () => -1e6
  private seaLevel = -1e6
  private hidden: ProjectileTrack | null = null

  private vehicles: Vehicle[] = []
  private flights: Flight[] = []
  private blasts: Blast[] = []
  private replay: Replay | null = null
  private engineRuns: (track: VehicleTrack, tick: number) => boolean = () => true
  /** Per string: what the projectile of that name is */
  private kinds: Kind[] = []
  /** Per shot, filled when it first flies: seconds until it ends (NaN: not worked out), where, and on what */
  private shotEnd = new Float32Array(0)
  private shotAt = new Float32Array(0)
  private shotOn = new Uint8Array(0)
  private tick = 0

  constructor(scene: Scene, models: Models) {
    this.models = models
    this.sprites = new SpriteBatch(models.effects)
    this.sheet = Object.fromEntries(SHEETS.map((s) => [s, this.sprites.sheet(s)])) as Record<SheetName, Sheet>
    this.missiles = new Instances(models.missile(), 24, this.group)
    this.rockets = new Instances(models.rocket(), 160, this.group)
    // Torn metal: boxes squashed out of shape
    const p = this.debrisGeometry.getAttribute('position')
    for (let i = 0; i < p.count; i++) {
      const corner = (p.getX(i) > 0 ? 1 : 0) + (p.getY(i) > 0 ? 2 : 0) + (p.getZ(i) > 0 ? 4 : 0)
      p.setXYZ(i, p.getX(i) * (0.4 + random(corner, 1)), p.getY(i) * (0.4 + random(corner, 2)), p.getZ(i) * (0.4 + random(corner, 3)))
    }
    this.debrisGeometry.computeVertexNormals()
    const shard = new Group()
    shard.add(new Mesh(this.debrisGeometry, this.debrisMaterial))
    this.debris = new Instances(shard, DEBRIS_MAX, this.group)
    this.group.add(this.sprites.mesh)
    scene.add(this.group)
  }

  /** Sprites drawn in the last frame */
  get count() {
    return this.sprites.count
  }

  /** engineRuns: whether a helicopter's engine runs at a tick; without it they all do */
  setTracks(replay: Replay, engineRuns = this.engineRuns) {
    this.replay = replay
    this.engineRuns = engineRuns
    this.kinds = replay.strings.map(kindOf)
    this.vehicles = replay.vehicles
      .filter((track) => track.ticks.length)
      .map((track) => ({ track, info: this.models.info(track.template) ?? DEFAULT_INFO, seed: track.id * 7919 + track.ticks[0] }))
    this.flights = replay.projectiles
      .filter((track) => track.ticks.length)
      .map((track) => {
        const length = new Float32Array(track.ticks.length)
        const p = track.pos
        for (let i = 1; i < length.length; i++) length[i] = length[i - 1] + Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2], p[i * 3 + 2] - p[i * 3 - 1])
        return { track, kind: kindOf(track.template), first: track.ticks[0], last: track.ticks[track.ticks.length - 1], length }
      })
      .sort((a, b) => a.first - b.first)
    this.blasts = replay.events.flatMap((e) => this.blast(e) ?? [])
    const shots = replay.shots.ticks.length
    this.shotAt = new Float32Array(shots * 3)
    this.shotOn = new Uint8Array(shots)
    this.shotEnd = new Float32Array(shots).fill(NaN)
  }

  private blast(e: ReplayEvent): Blast | null {
    if (e.k === 'impact') {
      const kind = kindOf(e.template)
      if (kind !== 'missile' && kind !== 'rocket') return null
      return { t: e.t, x: e.p[0], y: e.p[1], z: -e.p[2], vx: 0, vy: 0, vz: 0, size: kind === 'missile' ? 1.35 : 0.8, seed: e.t * 31 + e.id, kind, surface: e.hit && e.root ? 'metal' : null, ground: 0 }
    }
    if (e.k === 'destroyed') {
      const track = this.vehicles.find((v) => v.track.id === e.root && e.t >= v.track.ticks[0] - 5 && e.t <= v.track.ticks[v.track.ticks.length - 1] + 60)
      const v = new Vector3()
      if (track) this.velocity(track.track, e.t - 2, v)
      return { t: e.t, x: e.p[0], y: e.p[1], z: -e.p[2], vx: v.x * 0.6, vy: v.y * 0.6, vz: v.z * 0.6, size: 2.3, seed: e.t * 37 + e.root, kind: 'vehicle', surface: null, ground: 0 }
    }
    return null
  }

  /** heightAt takes three.js world coordinates (x, z as in viewer/coords.ts) and gives the ground's height */
  setTerrain(heightAt: (x: number, z: number) => number, seaLevel: number) {
    this.heightAt = heightAt
    this.seaLevel = seaLevel
    this.shotEnd.fill(NaN)
    for (const b of this.blasts) if (b.surface !== 'metal') b.surface = null
  }

  /** The projectile the camera flies on: neither its body nor its flame is drawn, its smoke trail behind it is */
  setHidden(projectile: ProjectileTrack | null) {
    this.hidden = projectile
  }

  /** tick: absolute server tick, fractional. The camera's matrixWorld must be up to date */
  update(tick: number, camera: Camera) {
    this.tick = tick
    this.sprites.begin(camera)
    this.missiles.begin()
    this.rockets.begin()
    this.debris.begin()
    if (this.replay) {
      for (const v of this.vehicles) {
        this.damageSmoke(v)
        this.downwash(v)
      }
      for (const f of this.flights) {
        if (f.first > tick) break
        this.flight(f)
      }
      this.shots(this.replay)
      for (const b of this.blasts) {
        if (b.t > tick) break
        this.explosion(b)
      }
    }
    this.missiles.end()
    this.rockets.end()
    this.debris.end()
    this.sprites.end()
  }

  dispose() {
    this.group.removeFromParent()
    this.sprites.dispose()
    this.missiles.dispose()
    this.rockets.dispose()
    this.debris.dispose()
    this.debrisGeometry.dispose()
    this.debrisMaterial.dispose()
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Tracks

  /** A track's position at a tick, in the world; false when it isn't there then */
  private position(track: { ticks: Int32Array; pos: Float32Array }, t: number, out: Vector3) {
    const i = indexAt(track.ticks, t)
    if (i < 0) return false
    const { ticks, pos } = track
    const o = i * 3
    if (i === ticks.length - 1) {
      if (t - ticks[i] > 1) return false
      out.set(pos[o], pos[o + 1], -pos[o + 2])
      return true
    }
    const gap = ticks[i + 1] - ticks[i]
    if (gap > 4) return false
    const f = (t - ticks[i]) / gap
    out.set(mix(pos[o], pos[o + 3], f), mix(pos[o + 1], pos[o + 4], f), -mix(pos[o + 2], pos[o + 5], f))
    return true
  }

  private rotation(track: { ticks: Int32Array; rot: Float32Array }, t: number, out: Quaternion) {
    const i = Math.max(0, indexAt(track.ticks, t))
    rotToQuaternion(track.rot.subarray(i * 3, i * 3 + 3), out)
    if (i < track.ticks.length - 1) {
      rotToQuaternion(track.rot.subarray(i * 3 + 3, i * 3 + 6), _q2)
      out.slerp(_q2, clamp01((t - track.ticks[i]) / (track.ticks[i + 1] - track.ticks[i])))
    }
    return out
  }

  private velocity(track: { ticks: Int32Array; pos: Float32Array }, t: number, out: Vector3) {
    const i = Math.min(Math.max(1, indexAt(track.ticks, t)), track.ticks.length - 1)
    if (i < 1) return out.set(0, 0, 0)
    const { ticks, pos } = track
    const k = TICK_RATE / (ticks[i] - ticks[i - 1])
    if (k < 5) return out.set(0, 0, 0)
    const o = i * 3
    return out.set((pos[o] - pos[o - 3]) * k, (pos[o + 1] - pos[o - 2]) * k, -(pos[o + 2] - pos[o - 1]) * k)
  }

  /** The ground's or the sea's height, whichever is higher */
  private floor(x: number, z: number) {
    return Math.max(this.heightAt(x, z), this.seaLevel)
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Helicopters

  private damageSmoke(v: Vehicle) {
    const { track, info, seed } = v
    const { ticks, health } = track
    const { sprites, sheet } = this
    const step = 1.5
    const longest = 4.5
    const start = Math.max(ticks[0], this.tick - longest * TICK_RATE)
    if (start > ticks[ticks.length - 1] || this.tick < ticks[0]) return
    const [light, heavy, fire] = info.smokeAt
    for (let n = Math.ceil(start / step); n * step <= this.tick; n++) {
      const te = n * step
      const i = indexAt(ticks, te)
      if (i < 0) continue
      const h = health[i]
      if (h >= light) continue
      const wreck = h <= 0
      // Light smoke is a wisp every few ticks, heavy smoke a thick plume
      const every = h < heavy ? 1 : 2
      if (n % every) continue
      const age = (this.tick - te) / TICK_RATE
      const life = wreck ? 4.5 : h < heavy ? mix(2.2, 3, random(seed, n)) : 1.6
      if (age >= life || !this.position(track, te, _p)) continue
      this.rotation(track, te, _q)
      _p.add(_v.copy(info.smoke).multiplyScalar(wreck ? 0.3 : 1).applyQuaternion(_q))
      this.velocity(track, te, _v)
      const r1 = random(n, seed)
      const r2 = random(n, seed + 1)
      const r3 = random(n, seed + 2)
      const t = age / life
      // Thrown back out of the engine, then left behind to rise
      const carry = (1 - Math.exp(-age * 3)) / 3
      const x = _p.x + _v.x * carry * 0.55 + (r1 - 0.5) * (0.5 + age * 0.9)
      const y = _p.y + _v.y * carry * 0.5 + age * (wreck ? 2.6 : 1.1) + (r2 - 0.5) * 0.4
      const z = _p.z + _v.z * carry * 0.55 + (r3 - 0.5) * (0.5 + age * 0.9)
      const dark = wreck ? 0.035 : h < fire ? 0.05 : h < heavy ? 0.1 : 0.42
      const grey = mix(dark, dark * 1.7 + 0.02, t)
      const strength = wreck ? 0.75 : h < heavy ? 0.7 : 0.3
      const size = mix(wreck ? 1.1 : 0.45, wreck ? 4.6 : h < heavy ? 2.7 : 1.7, Math.sqrt(t))
      sprites.put(sheet.smoke, 0, x, y, z, size * (0.8 + r1 * 0.4), r2 * 6.28 + age * (r3 - 0.5), grey, grey * 0.97, grey * 0.94, strength * swell(t, 0.06), 0)
      if (h < fire || wreck) {
        const burn = wreck ? 1 : 0.42
        if (age < burn) {
          const f = age / burn
          const s = mix(wreck ? 1.5 : 0.8, 0.25, f) * (0.7 + r2 * 0.6)
          sprites.put(sheet.burning, (r3 * 16 + age * 18) % 15, x, y + s * 0.4, z, s * 1.6, (r1 - 0.5) * 0.6, 1.5, 0.95, 0.5, 0.95 * (1 - f * f), 0.75)
          if (n % 2 === 0) sprites.put(DOT, 0, x, y, z, s * 2.6, 0, 1.6, 0.55, 0.12, 0.35 * (1 - f), 1)
        }
      }
    }
  }

  /** The rotor's wash on the ground: dust, or spray and ripples over the water */
  private downwash(v: Vehicle) {
    const { track, seed } = v
    const { ticks, health } = track
    const life = 1.3
    const start = this.tick - life * TICK_RATE
    if (start > ticks[ticks.length - 1] || this.tick < ticks[0]) return
    const { sprites, sheet } = this
    const REACH = 17
    for (let n = Math.ceil(start / 2); n * 2 <= this.tick; n++) {
      const te = n * 2
      const i = indexAt(ticks, te)
      if (i < 0 || health[i] <= 0 || !this.engineRuns(track, te) || !this.position(track, te, _p)) continue
      const floor = this.floor(_p.x, _p.z)
      const height = _p.y - floor
      if (height > REACH || height < -3) continue
      const water = floor <= this.seaLevel + 0.01
      const age = (this.tick - te) / TICK_RATE
      const t = age / life
      if (t >= 1) continue
      const strength = clamp01(1.25 - height / REACH)
      for (let k = 0; k < 2; k++) {
        const a = random(n * 2 + k, seed + 9) * 6.2832
        const out = 2.5 + random(n * 2 + k, seed + 10) * 2 + 8.5 * (1 - (1 - t) * (1 - t))
        const x = _p.x + Math.cos(a) * out
        const z = _p.z + Math.sin(a) * out
        const g = water ? floor : this.floor(x, z)
        const size = mix(0.9, water ? 2.2 : 3, t)
        const spin = random(n * 2 + k, seed + 11) * 6.28
        if (water) {
          sprites.put(sheet.spray, 0, x, g + size * 0.35 + t * 0.6, z, size, spin, 0.85, 0.92, 0.95, 0.5 * strength * swell(t, 0.15), 0)
          if (k) sprites.put(sheet.smoke2, 0, x, g + size * 0.3, z, size * 1.1, spin, 0.75, 0.82, 0.86, 0.16 * strength * swell(t, 0.2), 0)
        } else {
          sprites.put(sheet.smoke2, 0, x, g + size * 0.4 + t * 0.7, z, size, spin, 0.42, 0.34, 0.22, 0.3 * strength * swell(t, 0.2), 0)
        }
      }
      if (water && n % 4 === 0) sprites.put(sheet.ripples, 0, _p.x, floor + 0.12, _p.z, 3 + 9 * t, 0, 0.8, 0.88, 0.92, 0.5 * strength * swell(t, 0.1), 0, 0, 0, 0, 0, 1)
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Missiles and rockets

  private flight(f: Flight) {
    if (f.kind === 'flare') return this.flareTrack(f)
    if (f.kind === 'bullet') return
    const missile = f.kind === 'missile'
    const life = missile ? 3.4 : 1.7
    const now = this.tick
    if (now > f.last + 1 + life * TICK_RATE) return
    const { track } = f
    const { sprites, sheet } = this
    const seed = track.id * 131 + f.first
    const flying = now < f.last + 1 && this.position(track, now, _p)

    if (flying && track !== this.hidden) {
      this.rotation(track, now, _q)
      _m.compose(_p, _q, ONE)
      ;(missile ? this.missiles : this.rockets).put(_m)
      _v.set(0, 0, 1).applyQuaternion(_q)
      const tail = missile ? 0.95 : 0.7
      const x = _p.x + _v.x * tail
      const y = _p.y + _v.y * tail
      const z = _p.z + _v.z * tail
      // The motor flickers a few times a tick
      const flicker = 0.8 + 0.4 * random(Math.floor(now * 2), seed)
      const s = missile ? 1 : 0.7
      const flame = 1.5 * s * flicker
      sprites.put(sheet.flash, 0, x + _v.x * flame * 0.7, y + _v.y * flame * 0.7, z + _v.z * flame * 0.7, 0.2 * s, 0, 3.4, 1.5, 0.45, 0.8, 0.9, _v.x * flame, _v.y * flame, _v.z * flame, 2)
      sprites.put(DOT, 0, x, y, z, 0.38 * s, 0, 5, 3.4, 1.8, 1, 1, 0, 0, 0, 4)
      sprites.put(sheet.star, 0, x, y, z, 1.7 * s * flicker, seed, 2.2, 1, 0.3, 0.5, 1)
    }

    // The trail: a sprite every so many metres, each as long as the gap and lying along the flight
    const end = Math.min(now, f.last)
    const last = Math.max(0, indexAt(track.ticks, end))
    const spacing = missile ? 1.5 : 2.6
    let i = Math.max(0, indexAt(track.ticks, now - life * TICK_RATE))
    const { ticks, pos } = track
    const reached = last < ticks.length - 1 ? mix(f.length[last], f.length[last + 1], clamp01((end - ticks[last]) / (ticks[last + 1] - ticks[last]))) : f.length[last]
    for (let n = Math.ceil(f.length[i] / spacing); n * spacing <= reached; n++) {
      const d = n * spacing
      while (i < ticks.length - 2 && f.length[i + 1] < d) i++
      if (i >= ticks.length - 1) break
      const span = f.length[i + 1] - f.length[i]
      const k = span > 0 ? clamp01((d - f.length[i]) / span) : 0
      const age = (now - mix(ticks[i], ticks[i + 1], k)) / TICK_RATE
      if (age < 0 || age >= life || span <= 0) continue
      const t = age / life
      const r1 = random(n, seed)
      const r2 = random(n, seed + 1)
      const o = i * 3
      const drift = age * 0.55
      const ux = (pos[o + 3] - pos[o]) / span
      const uy = (pos[o + 4] - pos[o + 1]) / span
      const uz = -(pos[o + 5] - pos[o + 2]) / span
      const x = mix(pos[o], pos[o + 3], k) + (r1 - 0.5) * drift
      const y = mix(pos[o + 1], pos[o + 4], k) + (r2 - 0.5) * drift + age * 0.35
      const z = -mix(pos[o + 2], pos[o + 5], k) + (random(n, seed + 2) - 0.5) * drift
      const width = mix(missile ? 0.2 : 0.13, missile ? 1.35 : 0.8, Math.sqrt(t))
      const along = Math.max(spacing * 1.05, width)
      const white = mix(0.92, 0.62, t)
      const fade = (1 - t) * (1 - t)
      sprites.put(sheet.flash, 0, x, y, z, width * 1.35, 0, white, white, white * 1.01, (missile ? 0.5 : 0.34) * fade, 0, ux * along, uy * along, uz * along, 1)
      // Rounder puffs over the streak give it a texture once it has widened
      if (t > 0.05 && n % 2 === 0) sprites.put(sheet.smoke, 0, x, y, z, width * 1.7, r1 * 6.28 + age * (r2 - 0.5), white, white, white, (missile ? 0.42 : 0.26) * fade * clamp01((t - 0.05) * 6), 0)
      if (age < 0.05) sprites.put(DOT, 0, x, y, z, missile ? 0.32 : 0.2, 0, 1.6, 0.6, 0.14, 0.3 * (1 - age / 0.05), 0.8, ux * spacing, uy * spacing, uz * spacing)
    }

    // The launch: a flash and smoke blown back
    const since = (now - f.first) / TICK_RATE
    if (since < 1.1 && ticks.length > 1) {
      const span = f.length[1] || 1
      const ux = (pos[3] - pos[0]) / span
      const uy = (pos[4] - pos[1]) / span
      const uz = -(pos[5] - pos[2]) / span
      if (since < 0.07) sprites.put(sheet.muzzle, 0, pos[0], pos[1], -pos[2], missile ? 1.6 : 1.1, seed, 3, 2.2, 1.4, 1 - since / 0.07, 0.8)
      const t = since / 1.1
      for (let n = 0; n < (missile ? 7 : 3); n++) {
        const back = (1 - Math.exp(-since * 4)) * (1 + random(n, seed + 5) * 3.5)
        const w = 0.9 * (1 - Math.exp(-since * 4))
        sprites.put(
          sheet.smoke, 0, pos[0] - ux * back + (random(n, seed + 6) - 0.5) * w, pos[1] - uy * back + (random(n, seed + 7) - 0.5) * w + since * 0.4, -pos[2] - uz * back + (random(n, seed + 8) - 0.5) * w,
          mix(0.35, 1.5, Math.sqrt(t)), n * 2 + since, 0.75, 0.74, 0.72, 0.42 * swell(t, 0.05), 0,
        )
      }
    }
  }

  private flareTrack(f: Flight) {
    if (this.tick < f.last + 1 && this.position(f.track, this.tick, _p)) this.flare(_p.x, _p.y, _p.z, (this.tick - f.first) / TICK_RATE, f.track.id)
  }

  private flare(x: number, y: number, z: number, age: number, seed: number) {
    const { sprites, sheet } = this
    const flicker = 0.75 + 0.5 * random(Math.floor(this.tick * 2), seed)
    const fade = clamp01((FLARE_LIFE - age) * 2)
    sprites.put(DOT, 0, x, y, z, 0.8 * flicker, 0, 7, 5.5, 4, fade, 1, 0, 0, 0, 6)
    sprites.put(sheet.star, 0, x, y, z, 3.4 * flicker, seed, 3, 1.8, 0.9, 0.7 * fade, 1)
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The guns

  private shots(replay: Replay) {
    const { shots } = replay
    const { ticks } = shots
    const longest = BULLET_LIFE + 1.6
    let i = indexAt(ticks, this.tick - longest * TICK_RATE) + 1
    // indexAt gives any of several shots of one tick
    while (i > 0 && ticks[i - 1] >= this.tick - longest * TICK_RATE) i--
    for (; i < ticks.length && ticks[i] <= this.tick; i++) {
      const kind = this.kinds[shots.projectile[i]] ?? 'bullet'
      if (kind === 'missile' || kind === 'rocket') continue
      const age = (this.tick - ticks[i]) / TICK_RATE
      if (kind === 'flare') this.shotFlare(replay, i, age)
      else this.bullet(replay, i, age)
    }
  }

  private shotFlare(replay: Replay, i: number, age: number) {
    if (age > FLARE_LIFE) return
    const { origin, velocity } = replay.shots
    const { sprites, sheet } = this
    const at = (a: number, out: Vector3) => {
      const d = (1 - Math.exp(-a * 0.8)) / 0.8
      return out.set(origin[i * 3] + velocity[i * 3] * d, origin[i * 3 + 1] + velocity[i * 3 + 1] * d - 2.2 * a * a, -(origin[i * 3 + 2] + velocity[i * 3 + 2] * d))
    }
    at(age, _p)
    if (_p.y < this.floor(_p.x, _p.z)) return
    this.flare(_p.x, _p.y, _p.z, age, i)
    for (let n = 1; n < 24; n++) {
      const a = n * 0.06
      if (a > age) break
      at(age - a, _p)
      const t = a / 1.5
      sprites.put(sheet.smoke, 0, _p.x, _p.y + a * 0.4, _p.z, mix(0.25, 1.1, t), n + i, 0.8, 0.8, 0.8, 0.3 * (1 - t), 0)
    }
  }

  private bullet(replay: Replay, i: number, age: number) {
    const { origin, velocity, ticks, rounds } = replay.shots
    if (Number.isNaN(this.shotEnd[i])) this.resolve(replay, i)
    const { sprites, sheet } = this
    const o = i * 3
    const vx = velocity[o]
    const vy = velocity[o + 1]
    const vz = -velocity[o + 2]
    const speed = Math.hypot(vx, vy, vz) || 1
    const end = this.shotEnd[i]
    const green = this.greenTracer(replay, i)

    if (age < end) {
      const several = Math.min(rounds[i] || 1, 4)
      for (let n = 0; n < several; n++) {
        const a = age - n / (TICK_RATE * several)
        if (a <= 0) continue
        const length = Math.min(speed * TRACER_SECONDS, speed * a * 0.5)
        const x = origin[o] + vx * a
        const y = origin[o + 1] + vy * a - 0.5 * GRAVITY * a * a
        const z = -origin[o + 2] + vz * a
        const k = length / speed
        const ay = (vy - GRAVITY * a) * k
        const fade = clamp01(a * 30)
        sprites.put(DOT, 0, x, y, z, 0.4, 0, green ? 0.1 : 2.2, green ? 1.8 : 0.26, green ? 0.2 : 0.04, 0.8 * fade, 0.45, vx * k * 1.1, ay * 1.1, vz * k * 1.1, 4.5)
        sprites.put(DOT, 0, x, y, z, 0.085, 0, green ? 1.4 : 5, green ? 4.5 : 1.5, green ? 1 : 0.5, fade, 0.7, vx * k, ay, vz * k, 1.8)
      }
    } else this.bulletHit(i, age - end, SURFACES[this.shotOn[i]], vx / speed, vy / speed, vz / speed)

    if (age < 0.7) {
      // At the model's muzzle, which has moved on with the helicopter since the shot
      const root = replay.shots.root[i]
      const v = this.vehicles.find((c) => c.track.id === root && ticks[i] >= c.track.ticks[0] && ticks[i] <= c.track.ticks[c.track.ticks.length - 1])
      _s.set(origin[o], origin[o + 1], -origin[o + 2])
      if (v) {
        const now = ticks[i] + Math.min(age, 0.06) * TICK_RATE
        this.rotation(v.track, now, _q)
        _v.set(vx / speed, vy / speed, vz / speed).applyQuaternion(_r.copy(_q).invert())
        v.info.muzzle(_v, _v).applyQuaternion(_q)
        if (this.position(v.track, now, _p)) _v.add(_p)
        if (_v.distanceTo(_s) < MUZZLE_NEAR) _s.copy(_v)
      }
      const { x, y, z } = _s
      if (age < 0.055) {
        const fade = 1 - age / 0.055
        const size = 0.5 + random(i, 3) * 0.35
        sprites.put(sheet.muzzle, 0, x + (vx / speed) * 0.2, y + (vy / speed) * 0.2, z + (vz / speed) * 0.2, size, random(i, 4) * 6.28, 3, 2.3, 1.5, fade, 0.9)
        sprites.put(sheet.flash, 0, x + (vx / speed) * 0.7, y + (vy / speed) * 0.7, z + (vz / speed) * 0.7, 0.2, 0, 4, 2.4, 1, 0.8 * fade, 1, (vx / speed) * 0.9, (vy / speed) * 0.9, (vz / speed) * 0.9)
        sprites.put(DOT, 0, x, y, z, 1.9, 0, 2.2, 1.2, 0.45, 0.4 * fade, 1)
      }
      const t = age / 0.7
      const forward = 1 + (1 - Math.exp(-age * 6)) * 1.6
      if (i % 2 === 0)
        sprites.put(sheet.smoke2, 0, x + (vx / speed) * forward, y + (vy / speed) * forward + age * 0.5, z + (vz / speed) * forward, mix(0.18, 0.8, t), random(i, 5) * 6.28, 0.6, 0.59, 0.57, 0.22 * swell(t, 0.1), 0)
    }
  }

  private greenTracer(replay: Replay, i: number) {
    return (replay.strings[replay.shots.projectile[i]] ?? '').toLowerCase().includes('havoc')
  }

  /** Where a bullet ends: a helicopter in its way, the ground, the sea, or the air when its time is up */
  private resolve(replay: Replay, i: number) {
    const { origin, velocity, ticks, root } = replay.shots
    const o = i * 3
    const ox = origin[o]
    const oy = origin[o + 1]
    const oz = -origin[o + 2]
    const vx = velocity[o]
    const vy = velocity[o + 1]
    const vz = -velocity[o + 2]
    const t0 = ticks[i]
    const height = (a: number) => oy + vy * a - 0.5 * GRAVITY * a * a - this.floor(ox + vx * a, oz + vz * a)
    let end = BULLET_LIFE
    let on = 0
    const step = 0.03
    for (let a = step; a <= BULLET_LIFE; a += step) {
      if (height(a) > 0) continue
      let lo = a - step
      let hi = a
      for (let k = 0; k < 7; k++) {
        const mid = (lo + hi) / 2
        if (height(mid) > 0) lo = mid
        else hi = mid
      }
      end = hi
      on = this.heightAt(ox + vx * hi, oz + vz * hi) < this.seaLevel ? 2 : 1
      break
    }
    // Any other helicopter: the bullet's path in its frame against its hull's box
    for (const { track, info } of this.vehicles) {
      if (track.id === root[i] || t0 < track.ticks[0] || t0 > track.ticks[track.ticks.length - 1]) continue
      for (let a = 0; a < end; a += 1 / TICK_RATE) {
        const t = t0 + a * TICK_RATE
        if (!this.position(track, t, _p)) break
        const speed = Math.hypot(vx, vy, vz) || 1
        const dx = _p.x - ox - vx * a
        const dy = _p.y - oy - vy * a + 0.5 * GRAVITY * a * a
        const dz = _p.z - oz - vz * a
        // Closest within this tick
        const near = Math.min(Math.max((dx * vx + dy * vy + dz * vz) / (speed * speed), 0), 1 / TICK_RATE)
        if (Math.hypot(dx - vx * near, dy - vy * near, dz - vz * near) > 11) continue
        this.rotation(track, t, _q).invert()
        let hit = -1
        for (let k = 0; k <= 16 && hit < 0; k++) {
          const b = k / 16 / TICK_RATE
          _v.set(vx * b - dx, vy * b - dy, vz * b - dz).applyQuaternion(_q)
          const wide = _v.z < 2.5 ? 1 : 0.45
          if (Math.abs(_v.x) < wide && _v.y > -1.2 && _v.y < info.smoke.y + 0.7 && _v.z > -5.2 && _v.z < 9) hit = a + b
        }
        if (hit >= 0 && hit < end) {
          end = hit
          on = 3
          break
        }
      }
    }
    this.shotEnd[i] = end
    this.shotOn[i] = on
    this.shotAt[o] = ox + vx * end
    this.shotAt[o + 1] = on === 2 ? this.seaLevel : oy + vy * end - 0.5 * GRAVITY * end * end
    this.shotAt[o + 2] = oz + vz * end
  }

  private bulletHit(i: number, age: number, on: Surface, dx: number, dy: number, dz: number) {
    const x = this.shotAt[i * 3]
    const y = this.shotAt[i * 3 + 1]
    const z = this.shotAt[i * 3 + 2]
    const { sprites, sheet } = this
    if (on === 'water') {
      if (age > 1.1) return
      const t = age / 1.1
      const h = 2.6 * Math.max(0, 1 - (t * 1.7 - 0.75) ** 2 * 1.5)
      if (h > 0) sprites.put(sheet.burst, 0, x, y + h * 0.5, z, 0.45 + t * 0.6, 0, 0.9, 0.95, 1, 0.85 * (1 - t), 0, 0, h * 0.62, 0)
      sprites.put(sheet.spray, 0, x, y + 0.4 + t * 0.8, z, 0.4 + t * 1.2, i, 0.85, 0.92, 0.96, 0.7 * (1 - t), 0)
      sprites.put(sheet.ripples, 0, x, y + 0.08, z, 0.4 + t * 2.4, i, 0.8, 0.9, 0.95, 0.6 * (1 - t), 0, 0, 0, 0, 0, 1)
      return
    }
    // The 20 mm's small burst
    if (age < 0.09) {
      const fade = 1 - age / 0.09
      sprites.put(sheet.muzzle, 0, x, y, z, 0.8 + age * 6, i, 3.2, 2.2, 1.2, fade, 0.9)
      sprites.put(DOT, 0, x, y, z, 2.4, 0, 2.6, 1.3, 0.4, 0.5 * fade, 1, 0, 0, 0, 5)
    }
    if (age < 0.4) {
      const several = on === 'metal' ? 8 : 3
      for (let n = 0; n < several; n++) {
        const sx = -dx * 3 + (random(n, i + 1) - 0.5) * 16
        const sy = -dy * 3 + random(n, i + 2) * 9
        const sz = -dz * 3 + (random(n, i + 3) - 0.5) * 16
        this.streak(x, y, z, sx, sy, sz, age, 0.4 * (0.5 + random(n, i + 4) * 0.5), 0.03)
      }
      if (on === 'metal' && age < 0.12) sprites.put(sheet.spark, 0, x, y, z, 0.9 + age * 5, i, 3, 2.4, 1.4, 1 - age / 0.12, 1)
    }
    if (on === 'ground') {
      if (age < 0.75) {
        const t = age / 0.75
        const h = 1.5 * Math.sqrt(t) * (1 - t * 0.35)
        sprites.put(sheet.burst, 0, x, y + h * 0.75, z, 0.5 + t * 0.5, 0, 0.32, 0.25, 0.16, 0.8 * (1 - t), 0, 0, h, 0)
      }
      if (age < 1.6) {
        const t = age / 1.6
        sprites.put(sheet.smoke2, 0, x + (random(i, 7) - 0.5) * t, y + 0.5 + t * 1.4, z + (random(i, 8) - 0.5) * t, mix(0.45, 1.7, Math.sqrt(t)), i + t * 0.6, 0.4, 0.33, 0.23, 0.5 * swell(t, 0.05), 0)
      }
    } else if (age < 1) sprites.put(sheet.smoke2, 0, x, y + age * 0.5, z, mix(0.35, 1.1, Math.sqrt(age)), i + age, 0.22, 0.21, 0.2, 0.4 * swell(age, 0.05), 0)
  }

  /** A spark flying from a point, drawn as long as it is fast */
  private streak(x: number, y: number, z: number, vx: number, vy: number, vz: number, age: number, life: number, width: number) {
    if (age >= life) return
    const drag = (1 - Math.exp(-age * 2)) / 2
    const slow = Math.exp(-age * 2)
    const fall = vy * slow - GRAVITY * 0.7 * age
    const f = 1 - age / life
    this.sprites.put(
      DOT, 0, x + vx * drag, y + vy * drag - GRAVITY * 0.35 * age * age, z + vz * drag, width, 0,
      5, 1.2 + 2.6 * f, 0.3 + 1.2 * f * f, f, 1, vx * slow * 0.022, fall * 0.022, vz * slow * 0.022, 1.5,
    )
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Explosions

  private explosion(b: Blast) {
    const age = (this.tick - b.t) / TICK_RATE
    const vehicle = b.kind === 'vehicle'
    if (age > (vehicle ? DEBRIS_LIFE : 5)) return
    if (!b.surface || !b.ground) {
      b.ground = this.floor(b.x, b.z) || 1e-6
      b.surface ??= b.y - b.ground > 2.5 * b.size ? 'air' : b.ground <= this.seaLevel + 0.01 ? 'water' : 'ground'
    }
    const { sprites, sheet } = this
    const { size: s, seed } = b
    // A destroyed helicopter's explosion moves on with it
    const carry = (1 - Math.exp(-age * 1.6)) / 1.6
    const x = b.x + b.vx * carry
    const y = Math.max(b.y + b.vy * carry, b.ground)
    const z = b.z + b.vz * carry
    const water = b.surface === 'water' && !vehicle

    if (age < 0.16) {
      const f = 1 - age / 0.16
      sprites.put(DOT, 0, x, y + 0.8 * s, z, 7 * s, 0, 2.4, 1.3, 0.5, 0.75 * f, 1, 0, 0, 0, 10, -3)
      sprites.put(sheet.flash, 0, x, y + 0.3, z, (2 + age * 14) * s, seed, 5, 3.8, 2.2, f, 1, 0, 0, 0, 0, -3)
      sprites.put(sheet.streaks, 0, x, y + 0.3, z, (2.5 + age * 30) * s, seed + 1, 2.6, 1.8, 1, 0.8 * f, 1, 0, 0, 0, 0, -3)
    }
    // A warm light over the smoke and what is near while the fire burns
    if (age < 0.9) sprites.put(DOT, 0, x, y + 0.8 * s, z, 5.5 * s, 0, 1.6, 0.55, 0.12, 0.4 * (1 - age / 0.9), 1, 0, 0, 0, 0, -3)

    // The fireball: balls thrown out and up that turn from white to orange to soot, as the sheets' 16 frames do
    if (!water || age < 0.35) {
      const balls = vehicle ? 16 : b.kind === 'missile' ? 11 : 7
      for (let n = 0; n < balls; n++) {
        const life = 0.75 + random(n, seed) * 0.6 * (vehicle ? 1.35 : 1)
        const born = vehicle ? random(n, seed + 1) * 0.22 : 0
        const a = age - born
        if (a <= 0 || a >= life) continue
        const t = a / life
        const angle = random(n, seed + 2) * 6.2832
        const up = 0.15 + random(n, seed + 3) * 0.85
        const flat = Math.sqrt(1 - up * up * 0.8)
        const push = (4 + random(n, seed + 4) * 7) * s * ((1 - Math.exp(-a * 5)) / 5)
        const bx = x + Math.cos(angle) * flat * push
        const by = y + 0.4 * s + (b.surface === 'air' ? (up * 2 - 1.1) * push : up * push) + a * a * 1.2
        const bz = z + Math.sin(angle) * flat * push
        const size = s * mix(0.7, 2.1, Math.sqrt(t)) * (0.75 + random(n, seed + 5) * 0.5)
        const hot = mix(2.6, 0.9, clamp01(t * 1.6))
        sprites.put(n % 3 ? sheet.fire2smoke : sheet.blast, t * 13, bx, by, bz, size * 1.45, random(n, seed + 6) * 6.28 + a * (random(n, seed + 7) - 0.5) * 2, hot, hot * 0.94, hot * 0.86, 1 - clamp01((t - 0.75) * 4), 0.35 * (1 - t))
      }
    }

    // Sparks and burning bits
    const sparks = vehicle ? 34 : b.kind === 'missile' ? 20 : 11
    if (age < 1.2)
      for (let n = 0; n < sparks; n++) {
        const angle = random(n, seed + 11) * 6.2832
        const up = random(n, seed + 12) * (b.surface === 'air' || b.surface === 'metal' ? 2 : 1) - (b.surface === 'air' || b.surface === 'metal' ? 1 : 0)
        const v = (12 + random(n, seed + 13) * 22) * Math.sqrt(s)
        const flat = Math.sqrt(Math.max(0, 1 - up * up))
        this.streak(x, y + 0.3, z, Math.cos(angle) * flat * v, up * v + 3, Math.sin(angle) * flat * v, age, 0.45 + random(n, seed + 14) * 0.75, 0.05)
      }

    if (water) this.splash(b, age)
    else if (b.surface === 'ground') {
      // Earth thrown up, falling back
      if (age < 1.5)
        for (let n = 0; n < 5; n++) {
          const t = age / (1.05 + random(n, seed + 21) * 0.4)
          if (t >= 1) continue
          const lean = (n - 2) * 0.32 + (random(n, seed + 22) - 0.5) * 0.3
          const angle = random(n, seed + 23) * 3.1416
          const h = (2.2 + random(n, seed + 24) * 1.8) * s * (1 - (1 - t) ** 3) * (1 - t * 0.25)
          const lx = Math.cos(angle) * lean * h
          const lz = Math.sin(angle) * lean * h
          sprites.put(sheet.burst, 0, b.x + lx * 0.8, b.ground + h * 0.8, b.z + lz * 0.8, (0.8 + t * 1.1) * s, 0, 0.2, 0.15, 0.095, 0.95 * (1 - t * t), 0, lx, h, lz)
        }
      // Dust rolling out along the ground
      if (age < 3.6)
        for (let n = 0; n < 9; n++) {
          const t = age / (2.4 + random(n, seed + 31) * 1.2)
          if (t >= 1) continue
          const angle = (n / 9) * 6.2832 + random(n, seed + 32)
          const out = (1 - Math.exp(-age * 3)) * (2.2 + random(n, seed + 33) * 1.6) * s
          const dx = b.x + Math.cos(angle) * out
          const dz = b.z + Math.sin(angle) * out
          const size = mix(0.8, 2.6, Math.sqrt(t)) * s
          sprites.put(sheet.smoke2, 0, dx, this.floor(dx, dz) + size * 0.45, dz, size, random(n, seed + 34) * 6.28 + age * 0.2, 0.36, 0.29, 0.2, 0.55 * swell(t, 0.04), 0)
        }
    }

    // Smoke that stays and rises
    const smokes = vehicle ? 14 : b.kind === 'missile' ? 8 : 5
    const smokeLife = vehicle ? 6.5 : b.kind === 'missile' ? 3.8 : 2.4
    if (!water)
      for (let n = 0; n < smokes; n++) {
        const born = 0.12 + random(n, seed + 41) * (vehicle ? 0.9 : 0.3)
        const life = smokeLife * (0.65 + random(n, seed + 42) * 0.35)
        const t = (age - born) / life
        if (t <= 0 || t >= 1) continue
        const angle = random(n, seed + 43) * 6.2832
        const out = (1 - Math.exp(-(age - born) * 2.4)) * (0.6 + random(n, seed + 44) * 1.9) * s
        const dark = vehicle ? 0.05 : 0.09
        const grey = mix(dark, dark + 0.13, t)
        sprites.put(
          sheet.smoke, 0, x + Math.cos(angle) * out, y + (0.5 + random(n, seed + 45) * 1.2) * s + (age - born) * (1.1 + random(n, seed + 46) * 1.3), z + Math.sin(angle) * out,
          mix(1.1, 3, Math.sqrt(t)) * s, random(n, seed + 47) * 6.28 + age * (random(n, seed + 48) - 0.5) * 0.7, grey, grey * 0.96, grey * 0.92, 0.72 * swell(t, 0.08), 0,
        )
      }

    if (vehicle) this.wreckage(b, age)
  }

  private splash(b: Blast, age: number) {
    if (age > 2.6) return
    const { sprites, sheet } = this
    const { size: s, seed } = b
    const y = this.seaLevel
    for (let n = 0; n < 6; n++) {
      const life = 1.5 + random(n, seed + 51) * 0.7
      const t = age / life
      if (t >= 1) continue
      const h = (4 + random(n, seed + 52) * 3.5) * s * Math.max(0.02, 1 - (t * 1.75 - 0.72) ** 2 * 1.35)
      const angle = random(n, seed + 53) * 6.2832
      const lean = random(n, seed + 54) * 0.28
      const lx = Math.cos(angle) * lean * h
      const lz = Math.sin(angle) * lean * h
      sprites.put(sheet.burst, 0, b.x + lx * 0.6, y + h * 0.55, b.z + lz * 0.6, (1 + t * 1.5) * s, 0, 0.86, 0.92, 0.95, 0.9 * (1 - t * t), 0, lx * 0.65, h * 0.65, lz * 0.65)
    }
    // Foam around the foot of the column
    for (let n = 0; n < 7; n++) {
      const t = age / 2.2
      if (t >= 1) break
      const angle = n * 0.9 + seed
      const out = (0.3 + t * 1.3) * s
      sprites.put(sheet.smoke2, 0, b.x + Math.cos(angle) * out, y + 0.35 * s, b.z + Math.sin(angle) * out, (0.75 + t * 0.7) * s, n * 2 + age * 0.4, 0.88, 0.93, 0.96, 0.75 * swell(t, 0.05), 0)
    }
    for (let n = 0; n < 8; n++) {
      const t = age / (1.6 + random(n, seed + 61))
      if (t >= 1) continue
      const angle = random(n, seed + 62) * 6.2832
      const out = (1 - Math.exp(-age * 2.5)) * (1 + random(n, seed + 63) * 2.4) * s
      sprites.put(n % 2 ? sheet.spray : sheet.smoke2, 0, b.x + Math.cos(angle) * out, y + (0.6 + Math.sin(Math.min(t * 1.6, 1) * 3.1416) * 1.8) * s, b.z + Math.sin(angle) * out, mix(1, 2.4, t) * s, n + age * 0.3, 0.82, 0.89, 0.93, (n % 2 ? 0.8 : 0.4) * swell(t, 0.06), 0)
    }
    for (let n = 0; n < 2; n++) {
      const t = (age - n * 0.25) / 2.2
      if (t > 0 && t < 1) sprites.put(sheet.ripples, 0, b.x, y + 0.1 + n * 0.02, b.z, (1.5 + t * 8) * s, n * 2, 0.85, 0.92, 0.95, 0.8 * (1 - t), 0, 0, 0, 0, 0, 1)
    }
  }

  /** What is left of a helicopter flies apart: metal, the rotor blades, and some of it burning */
  private wreckage(b: Blast, age: number) {
    const { sprites, sheet } = this
    const { seed } = b
    const fade = clamp01((DEBRIS_LIFE - age) / 1.5)
    for (let n = 0; n < 30; n++) {
      const blade = n < 4
      const angle = random(n, seed + 71) * 6.2832
      const out = 4 + random(n, seed + 72) * 15
      const vx = b.vx + Math.cos(angle) * out
      const vy = b.vy * 0.4 + 2 + random(n, seed + 73) * 15
      const vz = b.vz + Math.sin(angle) * out
      const at = (a: number, axis: 0 | 1 | 2) => {
        const d = (1 - Math.exp(-a * 0.35)) / 0.35
        return axis === 0 ? b.x + vx * d : axis === 2 ? b.z + vz * d : b.y + 0.5 + vy * d - 0.5 * GRAVITY * 0.8 * a * a
      }
      // It stops where it comes down
      let a = age
      const under = (q: number) => at(q, 1) < this.floor(at(q, 0), at(q, 2))
      const down = under(a)
      if (down) {
        let lo = 0
        let hi = a
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) / 2
          if (under(mid)) hi = mid
          else lo = mid
        }
        a = lo
      }
      _p.set(at(a, 0), at(a, 1), at(a, 2))
      const sunk = down && this.heightAt(_p.x, _p.z) < this.seaLevel
      const small = 0.16 + random(n, seed + 74) * 0.42
      if (!sunk) {
        _s.set(small, small * 0.35, small * 1.3).multiplyScalar(fade)
        if (blade) _s.set(0.42, 0.06, 2.6 + random(n, seed + 75) * 2.4).multiplyScalar(fade)
        _v.set(random(n, seed + 76) - 0.5, random(n, seed + 77) - 0.5, random(n, seed + 78) - 0.5).normalize()
        _q.setFromAxisAngle(_v, a * (blade ? 9 : 5 + random(n, seed + 79) * 12) + n)
        this.debris.put(_m.compose(_p, _q, _s))
      } else if (age - a < 0.9) {
        const t = (age - a) / 0.9
        sprites.put(sheet.spray, 0, _p.x, this.seaLevel + 0.5 + t, _p.z, 0.5 + t * 1.5, n, 0.85, 0.92, 0.95, 0.8 * (1 - t), 0)
      }
      if (blade || n > 13) continue
      // Smoke and fire behind the bigger pieces
      if (!sunk && age < 3.5) sprites.put(sheet.burning, (age * 20 + n * 5) % 15, _p.x, _p.y + small * 0.8, _p.z, small * 2.6, 0, 1.3, 0.85, 0.45, clamp01((3.5 - age) * 1.5), 0.5)
      for (let k = 0; k < 26; k++) {
        const back = (k + ((age * 26) / 1.4) % 1) / 26
        const e = age - back * 1.4
        if (e < 0 || (down && e > a + 1)) continue
        const f = Math.min(e, a)
        const t = back
        sprites.put(sheet.smoke, 0, at(f, 0), at(f, 1) + back * 1.2, at(f, 2), mix(0.32, 1.15, t), n + k, 0.07, 0.065, 0.06, 0.45 * (1 - t) * clamp01((4 - age) * 1), 0)
      }
    }
  }
}

const SHEETS = ['fire2smoke', 'blast', 'burning', 'smoke', 'smoke2', 'burst', 'spray', 'ripples', 'flash', 'streaks', 'muzzle', 'spark', 'star'] as const
type SheetName = (typeof SHEETS)[number]
