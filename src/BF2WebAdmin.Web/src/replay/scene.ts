import {
  ACESFilmicToneMapping,
  BoxGeometry,
  CapsuleGeometry,
  Color,
  HemisphereLight,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three'
import { viewerAssets } from '@/lib/static-assets'
import { forwardOf } from '@/viewer/coords'
import { HitboxModel, type HitboxSet, loadHitboxes } from '@/viewer/hitboxes'
import { SpectatorControls } from '@/viewer/spectator'
import { disposeTree } from '@/viewer/world'
import { MissileAnalysis } from './analysis'
import { type Arena, loadArena } from './arena'
import { applyFrame, type CameraMode, type Frame, LOOK_SMOOTHING, makeFrame, missilePose, OrbitInput, type RigContext, Rigs, rodeToTheEnd } from './cameras'
import { type BuiltObject, builtObjects } from './built'
import { BuiltModels } from './built-models'
import { type ClockEvent, PlaybackClock } from './clock'
import { PARTS_COLOR, teamColor, TESTED_COLOR } from './colors'
import { continueShots, planShots, type Shot, shotAt } from './director'
import { Effects } from './effects'
import { type HeliModel, loadModels, type Models } from './helis'
import { Flash } from './flash'
import { plainText } from './format-text'
import { type HullMesh, hullMesh, measureHulls } from './hull'
import type { Box } from './inset'
import { LaunchPath } from './launch-path'
import { type HudCrew, type HudObserved, HudStore, initialHud } from './hud-store'
import { crewIndexOf, damageTaken, hitTarget, isAttackHeli, type Launch, launchKeyTick, type Match, rideEnd, roundIndexAt, scoreAt, shortName, TV_RELOAD_TICKS } from './match'
import type { LiveEdge } from './live'
import { Radio } from './radio'
import { Ribbon, setRibbonResolution } from './ribbon'
import { type Settings, withoutOverlays } from './settings'
import { TvCursors } from './tv-cursor'
import { TvPicture } from './tv-picture'
import type { Prepared } from './prepare'
import { type Replay, TICK_RATE, type VehicleTrack } from './types'
import { makePose, ReplayWorld } from './world'

// The replay player's engine: the clock, the scene and the cameras. It runs its own frame loop outside React; the HUD
// reads `hud` (about 12 updates a second) and hears every frame through `onFrame`.

const TRAIL_TICKS = 6 * TICK_RATE
const TRAIL_POINTS = 90
const MISSILE_TRAIL_TICKS = 3 * TICK_RATE
const HUD_MS = 80
const BLEND_MS = 750
const DRAW_ON_MS = 500
/** Farther apart than this, a camera cuts instead of flying across the map */
const BLEND_DISTANCE = 260
/** A TV missile flies 120 ticks, then it is gone */
const TV_LIFE_SECONDS = 4

/** The cameras that need a missile */
const ON_MISSILE: CameraMode[] = ['missile', 'tv', 'impact']
/** A flight lasts a second or two: a picked missile plays this slowly, until another speed is chosen */
const MISSILE_SPEED = 0.25
/** The cameras no player has */
const OUTSIDE: CameraMode[] = ['free', 'top', 'versus', 'orbit', 'flyby', 'impact']
/** The cameras on a player: their helicopter's wreck while they are dead */
const FOLLOWING: CameraMode[] = ['pov', 'team', 'cockpit', 'chase', 'orbit', 'flyby']

/** A picture on the screen: its camera's frame, and whose it is */
export type Picture = { frame: Readonly<Frame>; player: number }

export type LoadProgress = { map: number; models: number }

type VehicleView = {
  track: VehicleTrack
  heli: HeliModel | null
  box: Mesh | null
  trail: Ribbon | null
  aim: Ribbon | null
  hitbox: HitboxModel | null
  plate: Plate | null
  highlight: boolean
  /** The team its colours are of */
  team: number
  health: number
}

type Plate = { root: HTMLDivElement; say: HTMLDivElement; name: HTMLDivElement; bar: HTMLDivElement; said: string; text: string; width: number; shown: boolean }

const _pose = makePose()
const _pose2 = makePose()
const _v = new Vector3()
const _q = new Quaternion()
const _ray = new Vector3()
const _points = Array.from({ length: TRAIL_POINTS }, () => new Vector3())

export class ReplayScene {
  /** A recording that still runs grows (`extend`): these are then others */
  replay: Replay
  match: Match
  world: ReplayWorld
  private cursors: TvCursors
  /** What the players say with the radio menu */
  radio: Radio
  readonly clock: PlaybackClock
  readonly hud = new HudStore()
  shots: Shot[]
  /** The graphics driver took the picture away (a phone short of memory, a driver restart) */
  onLost: () => void = () => {}
  /** Called on every frame with the tick shown. drawn: false while the picture stands still */
  readonly onFrame = new Set<(tick: number, drawn: boolean) => void>()
  /** Called on every event of the clock */
  readonly onClock = new Set<(event: ClockEvent) => void>()
  /** Stand still when it is loaded: a link to a moment */
  startPaused = false

  private readonly container: HTMLElement
  private readonly renderer: WebGLRenderer
  private readonly plates: HTMLDivElement
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(50, 1, 0.3, 30000)
  private readonly spectator: SpectatorControls
  private readonly orbit: OrbitInput
  private readonly rigs = new Rigs()
  private readonly resizeObserver: ResizeObserver
  private arena: Arena | null = null
  private models: Models | null = null
  private effects: Effects | null = null
  private flash: Flash | null = null
  private readonly tvPicture = new TvPicture()
  private hitboxes: HitboxSet = new Map()
  private analysis: MissileAnalysis | null = null
  private readonly vehicles = new Map<VehicleTrack, VehicleView>()
  private readonly soldiers = new Map<number, Mesh>()
  private readonly missileTrails = new Map<number, Ribbon>()
  private readonly launchPath = new LaunchPath()
  private readonly soldierGeometry = new CapsuleGeometry(0.35, 1.1, 4, 10)
  /** What the viewer set, and what is drawn of it: without the overlays while `clean` */
  private preferences: Settings
  settings: Settings
  private clean = false

  private mode: CameraMode = 'follow'
  private player: number
  private launch: Launch | null = null
  private frameHandle = 0
  private lastTime = 0
  private lastTick = 0
  private lastHud = 0
  private jumped = true
  private disposed = false
  private hidden = document.hidden
  private pausedByHiding = false
  private followedLive = false
  private readonly frame = makeFrame()
  /** The Team's view: the gunner's picture in the pilot's. The HUD says where it is (`setInsetBox`) */
  private readonly second = { camera: new PerspectiveCamera(50, 16 / 9, 0.3, 30000), frame: makeFrame(), rigs: new Rigs(), player: -1, shown: false }
  private insetBox: Box | null = null
  private plateClip = ''
  private readonly blendFrom = makeFrame()
  private blend = 1
  private viewKey = ''
  private loopStart: number | null = null
  private readonly frameTimes: number[] = []
  private pixelRatio = 1
  private slowFrames = 0
  /** Where the auto-director's `impact` shot turns to */

  constructor(container: HTMLElement, { replay, match }: Prepared, settings: Settings, live: LiveEdge | null = null) {
    this.live = live
    this.container = container
    this.replay = replay
    this.preferences = settings
    this.settings = settings
    this.match = match
    this.world = new ReplayWorld(replay, this.match)
    this.cursors = new TvCursors(replay.tvAims)
    this.radio = new Radio(replay)
    this.shots = this.plan()
    this.player = this.firstPlayer()
    this.clock = new PlaybackClock(replay.startTick, replay.endTick)
    this.timeKills()
    this.clock.tick = this.match.firstAction
    this.moveLive(performance.now())
    this.clock.onEvent = (event) => {
      if (event === 'seek' || event === 'loop' || event === 'skip' || event === 'replayEnd') this.jumped = true
      this.lastHud = 0
      for (const listener of [...this.onClock]) listener(event)
    }

    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.05
    this.renderer.domElement.style.cssText = 'display:block;touch-action:none;outline:none'
    container.appendChild(this.renderer.domElement)
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    this.plates = document.createElement('div')
    this.plates.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none'
    container.appendChild(this.plates)

    this.scene.background = new Color('#0b0d11')
    this.scene.add(new HemisphereLight('#dfe8f2', '#5a5444', 1.1))
    this.camera.position.set(0, 420, 420)
    this.camera.lookAt(0, 150, 0)

    this.orbit = new OrbitInput(this.renderer.domElement)
    this.orbit.onUse = () => this.takeOver()
    this.renderer.domElement.addEventListener('wheel', this.onFlyWheel, { passive: false })
    this.spectator = new SpectatorControls(this.camera, this.renderer.domElement, true)
    this.spectator.smoothing = LOOK_SMOOTHING
    this.spectator.whileLooking = new Set()

    this.applySettings(settings)
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(container)
    this.resize()
    document.addEventListener('visibilitychange', this.onVisibility)
  }

  private timeKills() {
    this.clock.dead = this.match.dead
    this.clock.slow = this.match.kills.map((k) => ({ from: k.t - TICK_RATE * 0.9, to: k.t + TICK_RATE * 0.6 }))
  }

  /** The live point moves on with the time, not with the frames */
  private moveLive(now: number) {
    if (!this.live) return
    this.clock.setEnd(this.live.tickAt(now), !this.live.over)
    if (this.live.over) this.live = null
  }

  /**
   * The same recording with what was written since. Everything before is as it was (the ids, the missiles' and kills'
   * numbers), so the view, the picked missile and the panels go on
   */
  readonly extend = async ({ replay, match }: Prepared) => {
    const before = this.match.launches
    const fresh = match.launches.filter((l, i) => {
      const old = before[i]
      const same = old && old.start === l.start && old.end === l.end && old.owner === l.owner
      if (same) l.closest = old.closest
      return !same
    })
    await measureHulls(fresh, replay, hullsOf(this.hitboxes))
    if (this.disposed) return
    const end = this.replay.endTick
    this.replay = replay
    this.match = match
    this.world = new ReplayWorld(replay, match)
    this.cursors = new TvCursors(replay.tvAims)
    this.radio = new Radio(replay)
    this.profile = null
    this.timeKills()
    this.shots = continueShots(this.shots, this.plan(), this.clock.tick, end)
    // The helicopters in the picture stay: each has its longer track
    const views = [...this.vehicles.values()]
    this.vehicles.clear()
    for (const view of views) {
      const track = replay.vehicles.find((v) => v.id === view.track.id && v.template === view.track.template)
      if (track) this.vehicles.set(track, Object.assign(view, { track }))
      else this.removeVehicle(view.track, view)
    }
    // Sized for the flights as they were
    for (const trail of this.missileTrails.values()) trail.dispose()
    this.missileTrails.clear()
    this.effects?.setTracks(replay, (track, tick) => this.world.rotor(track, tick).running)
    if (this.flash) {
      this.flash.dispose()
      this.flash = new Flash(match.launches, this.rodeToTheEnd)
      this.scene.add(this.flash.mesh)
    }
    if (this.launch) {
      this.launch = match.launches[this.launch.index]
      if (this.analysis && this.models) {
        this.analysis.dispose()
        this.analysis = new MissileAnalysis(this.launch, this.world, this.models, this.hitboxes)
        this.scene.add(this.analysis.group)
      }
    }
    this.version++
    this.lastHud = 0
    await this.extendBuilt()
  }

  /** What the map builder put up or took away since: the map has what stood there when it was loaded */
  private async extendBuilt() {
    const now = builtObjects(this.replay)
    this.built.forEach((o, i) => (o.to = now[i].to))
    const added = now.slice(this.built.length)
    if (!added.length) return
    this.built.push(...added)
    const models = await BuiltModels.load(added).catch((e: unknown) => {
      console.warn('[replay] no models of what was built since', e)
      return null
    })
    if (!models) return
    if (this.disposed) {
      models.dispose()
      return
    }
    this.builtSince.push(models)
    this.scene.add(models.group)
    models.group.updateMatrixWorld(true)
    this.lastHud = 0
  }

  private built: BuiltObject[] = []
  private readonly builtSince: BuiltModels[] = []
  private live: LiveEdge | null
  /** Counts the times it has grown: the HUD draws again with each */
  private version = 0

  /** Loads the map and the models, then starts the frame loop */
  async load(onProgress: (progress: LoadProgress) => void, signal: AbortSignal) {
    const progress: LoadProgress = { map: 0, models: 0 }
    const report = (key: keyof LoadProgress) => (loaded: number, total: number) => {
      progress[key] = total > 0 ? Math.min(loaded / total, 1) : 0
      onProgress({ ...progress })
    }
    const hitboxes = loadHitboxes(`${viewerAssets()}/models/heli-hitboxes.json`).catch((e: unknown) => {
      console.warn('[replay] helicopter hitboxes not available', e)
      return new Map() as HitboxSet
    })
    const { background } = this.scene
    this.built = builtObjects(this.replay)
    const [arena, models] = await Promise.allSettled([
      loadArena(this.replay.head.map, [...this.built], this.scene, this.renderer, report('map'), signal),
      loadModels(this.renderer, report('models'), signal, () => (this.lastHud = 0)),
    ])
    if (this.disposed || signal.aborted) {
      if (arena.status === 'fulfilled') arena.value.dispose()
      if (models.status === 'fulfilled') models.value.dispose()
      signal.throwIfAborted()
      return
    }
    if (arena.status === 'rejected') throw arena.reason
    if (models.status === 'rejected') throw models.reason
    this.arena = arena.value
    this.models = models.value
    this.hitboxes = await hitboxes
    // The misses in metres from the hull, before anything shows or plans with them
    await measureHulls(this.match.launches, this.replay, hullsOf(this.hitboxes))
    if (this.disposed) return
    this.shots = this.plan()
    this.arena.setQuality(this.settings.quality)
    // A map without models has no sky: the haze's colour
    if (this.scene.background === background && this.scene.fog) this.scene.background = this.scene.fog.color
    this.spectator.minHeight = this.arena.seaLevel + 2
    this.effects = new Effects(this.scene, this.models)
    this.effects.setTerrain((x, z) => this.heightAt(x, z), this.arena.seaLevel)
    this.effects.setTracks(this.replay, (track, tick) => this.world.rotor(track, tick).running)
    this.flash = new Flash(this.match.launches, this.rodeToTheEnd)
    this.scene.add(this.flash.mesh)
    if (!this.scene.environment) this.addEnvironment()
    if (this.launch) this.selectLaunch(this.launch.index)
    this.moveLive(performance.now())
    this.lastTick = this.clock.tick
    this.lastTime = performance.now()
    // The first picture with everything in it, and its shaders, before the loading screen goes
    this.updateCamera(0, 0, true)
    this.updateFog()
    this.updateVehicles(this.clock.tick, 0, this.frame)
    this.arena.update(this.camera, 0, this.clock.tick)
    this.camera.updateMatrixWorld()
    this.effects.update(this.clock.tick, this.camera)
    await this.renderer.compileAsync(this.scene, this.camera)
    if (this.disposed) return
    this.lastTime = performance.now()
    this.jumped = true
    if (this.startPaused) this.clock.pause()
    else this.clock.play()
    if (this.hidden) this.onVisibility()
    this.frameHandle = requestAnimationFrame(this.animate)
  }

  private plan() {
    const pilotOf = (root: number, tick: number) => this.world.crewOf(root, tick).find((p) => p.seat === 0)?.id ?? -1
    return planShots(this.match, this.replay.startTick, this.replay.endTick, { pilotOf, opensOn: this.firstPlayer() })
  }

  /** Who is picked when it opens: the first of the crew that starts as USMC */
  private firstPlayer() {
    const { rounds, firstAction } = this.match
    const crew = rounds[0]?.teams[1] === 2 ? 1 : 0
    return ([crew, 1 - crew] as (0 | 1)[]).flatMap((c) => this.world.lineUp(c, firstAction)).find((x) => x.id >= 0)?.id ?? -1
  }

  /** Something for the metal and glass to reflect when the arena brings nothing */
  private addEnvironment() {
    const generator = new PMREMGenerator(this.renderer)
    const sky = new Scene()
    sky.background = new Color('#9fb2c9')
    const target = generator.fromScene(sky)
    this.scene.environment = target.texture
    this.scene.environmentIntensity = 0.45
    generator.dispose()
  }

  /** Metres; where the arena has not loaded, the helicopter maps' */
  get seaLevel() {
    return this.arena?.seaLevel ?? 141.4
  }

  heightAt(x: number, z: number) {
    return this.arena?.heightAt(x, z) ?? 0
  }

  private readonly raycaster = new Raycaster()

  private readonly blockedAt = (from: Vector3, to: Vector3) => {
    const { arena, raycaster } = this
    if (!arena) return Infinity
    raycaster.near = 0
    raycaster.far = from.distanceTo(to)
    raycaster.set(from, _ray.copy(to).sub(from).normalize())
    // From the helicopter outwards, so that walls are met from their front
    return raycaster.intersectObjects([...arena.objects, ...arena.ground], true)[0]?.distance ?? Infinity
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Commands

  applySettings(settings: Settings) {
    const quality = this.preferences.quality !== settings.quality
    this.preferences = settings
    this.settings = this.clean ? withoutOverlays(settings) : settings
    this.clock.skipDead = settings.skipDead
    this.clock.autoSlow = settings.autoSlow
    this.orbit.sensitivity = settings.sensitivity
    if (quality) this.arena?.setQuality(settings.quality)
    this.pixelRatio = Math.min(window.devicePixelRatio, settings.quality === 'high' ? 2 : 1)
    this.renderer.setPixelRatio(this.pixelRatio)
    this.slowFrames = 0
    this.lastHud = 0
  }

  /** Only the game's picture: no name plates, silhouettes, trails or other marks in it */
  setClean(clean: boolean) {
    this.clean = clean
    this.applySettings(this.preferences)
  }

  get cameraMode() {
    return this.mode
  }

  get playerId() {
    return this.player
  }

  setCamera(mode: CameraMode, player = this.player) {
    this.player = player
    if (mode !== this.mode) this.orbit.reset()
    this.mode = mode
    const free = mode === 'free'
    this.orbit.enabled = !free && mode !== 'pov' && mode !== 'team' && mode !== 'cockpit' && mode !== 'tv'
    this.spectator.enabled = free
    if (free) this.spectator.syncFromCamera()
    this.lastHud = 0
  }

  /** Picks a player: the auto-director and the cameras without a subject go to the chase camera on them */
  setPlayer(player: number) {
    const keeps = this.mode === 'follow' || FOLLOWING.includes(this.mode)
    this.setCamera(keeps ? this.mode : 'pov', player)
  }

  /** Dragging the auto-director's picture keeps its camera and hands it over */
  private takeOver() {
    if (this.mode !== 'auto') return
    const shot = shotAt(this.shots, this.clock.tick)
    if (!shot || shot.camera === 'pov' || shot.camera === 'tv') return
    this.mode = shot.camera
    if (shot.player >= 0) this.player = shot.player
    this.lastHud = 0
  }

  /** Whose view the picture is about: the picked player, or the auto-director's */
  get observedId() {
    if (this.mode === 'auto') return shotAt(this.shots, this.clock.tick)?.player ?? -1
    if (this.launch && (this.mode === 'impact' || this.mode === 'missile' || this.mode === 'tv')) return this.launch.owner
    return this.mode === 'team' ? this.seats().pilot : this.player
  }

  /** Who flies and who shoots in the picked player's crew; the pilot is the picked player when it has none. -1: nobody */
  private seats() {
    const { tick } = this.clock
    const crew = crewIndexOf(this.replay, this.match.crews, this.player, tick)
    const at = (crew === null ? [] : this.world.lineUp(crew, tick)).filter((x) => x.id >= 0).map(({ id, member }) => {
      const p = this.world.playerAt(id, tick)
      return { id, seat: p?.seated ? p.seat : member.seat }
    })
    const pilot = at.find((x) => x.seat === 0)?.id ?? this.player
    return { pilot, gunner: at.find((x) => x.seat === 1 && x.id !== pilot)?.id ?? -1 }
  }

  /** The speed and the view from before a missile was picked, to go back to */
  private beforeLaunch: { speed: number; mode: CameraMode; player: number } | null = null
  /** The speed of picked missiles: a slow one chosen while looking at them stays for the next */
  private missileSpeed = MISSILE_SPEED

  /** Shows a missile's analysis and slows the playback down for it; null goes back to the view and the speed before */
  selectLaunch(index: number | null) {
    this.analysis?.dispose()
    this.analysis = null
    this.launch = index === null ? null : (this.match.launches[index] ?? null)
    this.clock.stopAt = null
    const { beforeLaunch: before, clock } = this
    if (this.launch && !before) {
      this.beforeLaunch = { speed: clock.normalSpeed, mode: this.mode, player: this.player }
      clock.setSpeed(this.missileSpeed)
    } else if (!this.launch && before) {
      this.beforeLaunch = null
      if (clock.normalSpeed < 1) this.missileSpeed = clock.normalSpeed
      clock.setSpeed(before.speed)
      // A camera picked since stays
      if (ON_MISSILE.includes(this.mode)) this.setCamera(before.mode === 'impact' ? 'follow' : before.mode, before.player)
    }
    if (this.launch && this.models) {
      this.analysis = new MissileAnalysis(this.launch, this.world, this.models, this.hitboxes)
      this.scene.add(this.analysis.group)
    }
    this.spectator.speed = this.launch ? 6 : 60
    this.lastHud = 0
  }

  get selectedLaunch() {
    return this.launch
  }

  /** Opens a missile: its whole flight, slowly, from just before the launch, stopping where it hits or passes */
  openLaunch(index: number, camera: CameraMode = 'missile') {
    this.selectLaunch(index)
    if (!this.launch) return
    this.clock.loop = null
    this.clock.seek(this.launch.start - TICK_RATE * 0.7)
    this.clock.stopAt = launchKeyTick(this.launch)
    this.setCamera(camera, this.launch.owner)
    this.clock.play()
  }

  /** The hit, frame by frame, with the camera around it */
  inspectLaunch(index = this.launch?.index ?? -1) {
    if (index < 0) return
    if (this.launch?.index !== index) this.selectLaunch(index)
    this.setCamera('impact', this.launch!.owner)
    this.clock.pause()
    this.clock.seek(launchKeyTick(this.launch!))
  }

  seekSeconds(seconds: number) {
    this.clock.seek(this.clock.tick + seconds * TICK_RATE)
  }

  seekRound(direction: 1 | -1) {
    const { rounds } = this.match
    if (!rounds.length) return
    const current = roundIndexAt(this.match, this.clock.tick + 3 * TICK_RATE)
    // Back goes to this round's start first, like a music player
    const into = current >= 0 ? this.clock.tick - rounds[current].start : 0
    const index = direction > 0 ? current + 1 : into > 3 * TICK_RATE ? current : current - 1
    this.seekRoundIndex(Math.min(Math.max(index, 0), rounds.length - 1))
  }

  seekRoundIndex(index: number) {
    const round = this.match.rounds[index]
    if (round) this.clock.seek(round.start - 2 * TICK_RATE)
  }

  seekKill(direction: 1 | -1) {
    const lead = 4 * TICK_RATE
    const { kills } = this.match
    const at = this.clock.tick
    const kill = direction > 0 ? kills.find((k) => k.t - lead > at + 1 && k.t <= this.clock.end) : kills.findLast((k) => k.t < at - TICK_RATE)
    if (kill) this.clock.seek(kill.t - lead)
  }

  instantReplay() {
    const kill = this.match.kills.findLast((k) => k.t <= this.clock.tick)
    if (!kill) return false
    const launch = kill.launch >= 0 ? this.match.launches[kill.launch] : null
    const from = launch ? Math.max(launch.start - TICK_RATE * 0.5, kill.t - 6 * TICK_RATE) : kill.t - 3 * TICK_RATE
    this.clock.instantReplay(from, kill.t + 1.5 * TICK_RATE, 0.4)
    return true
  }

  /** The A-B loop: the first press marks A, the second B and starts it, the third clears it */
  toggleLoop() {
    if (this.clock.loop) {
      this.clock.loop = null
      this.loopStart = null
    } else if (this.loopStart === null || this.clock.tick <= this.loopStart + 5) this.loopStart = this.clock.tick
    else {
      this.clock.loop = { from: this.loopStart, to: this.clock.tick }
      this.loopStart = null
      this.clock.seek(this.clock.loop.from)
      this.clock.play()
    }
    this.lastHud = 0
  }

  clearLoop() {
    this.clock.loop = null
    this.loopStart = null
    this.lastHud = 0
  }

  setKey(code: string, down: boolean) {
    this.spectator.setKey(code, down)
  }

  clearKeys() {
    this.spectator.clearKeys()
  }

  private onFlyWheel = (e: WheelEvent) => {
    if (this.mode !== 'free') return
    e.preventDefault()
    // The spectator controls' wheel moves the camera: here it sets the speed
    e.stopImmediatePropagation()
    this.changeFlySpeed(Math.exp(-Math.sign(e.deltaY) * 0.15))
  }

  /** The flight speed of the free camera, m/s */
  changeFlySpeed(factor: number) {
    this.spectator.speed = Math.min(Math.max(this.spectator.speed * factor, 2), 600)
    this.lastHud = 0
  }

  /** The picture without the HUD */
  screenshot(): Promise<Blob | null> {
    this.render()
    return new Promise((resolve) => this.renderer.domElement.toBlob(resolve, 'image/png'))
  }

  get canvas() {
    return this.renderer.domElement
  }

  get info() {
    return this.renderer.info
  }

  get averageFrameMs() {
    return this.frameTimes.length ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length : 0
  }

  /** The last frame's picture, for what is drawn over a player's own (hud/game-hud) */
  get picture(): Picture {
    return { frame: this.frame, player: this.observedId }
  }

  /** The second picture and where it is, null when there is none */
  get inset(): (Picture & { box: Box }) | null {
    const { second, insetBox: box } = this
    return second.shown && box ? { frame: second.frame, player: second.player, box } : null
  }

  /** Where the Team's view has its second picture; null takes it away */
  setInsetBox(box: Box | null) {
    this.insetBox = box
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Frame

  private onContextLost = () => {
    if (this.disposed) return
    cancelAnimationFrame(this.frameHandle)
    this.onLost()
  }

  private onVisibility = () => {
    this.hidden = document.hidden
    if (this.hidden) {
      this.pausedByHiding = this.preferences.pauseHidden && this.clock.playing
      this.followedLive = this.clock.following
      if (this.pausedByHiding) this.clock.pause()
      this.clearKeys()
    } else {
      const now = performance.now()
      this.moveLive(now)
      // It played on unseen. In steps as while it plays: the time between rounds is left out, a loop goes round
      for (let ms = now - this.lastTime; ms > 0 && this.clock.playing; ms -= 100) this.clock.advance(Math.min(ms, 100))
      this.lastTime = now
      this.lastHud = 0
      if (this.pausedByHiding && this.followedLive && this.live) this.clock.goLive()
      else if (this.pausedByHiding) this.clock.play()
      this.pausedByHiding = false
    }
  }

  private animate = (now: number) => {
    if (this.disposed) return
    this.frameHandle = requestAnimationFrame(this.animate)
    // Firefox still asks for a frame a second in a background tab
    if (this.hidden) return
    const elapsed = now - this.lastTime
    const dtMs = Math.min(elapsed, 100)
    this.lastTime = now
    this.frameTimes.push(elapsed)
    if (this.frameTimes.length > 120) this.frameTimes.shift()
    this.adaptResolution(elapsed)

    this.moveLive(now)
    this.clock.advance(dtMs)
    const { tick } = this.clock
    const dt = (tick - this.lastTick) / TICK_RATE
    // A seek, and any step back: the springs of the cameras start over
    const jumped = this.jumped || dt < 0 || dt > 1.2
    this.jumped = false
    this.lastTick = tick

    this.updateCamera(dtMs, jumped ? 0 : dt, jumped)
    this.updateSecond(jumped ? 0 : dt, jumped)
    this.updateFog()
    this.analysis?.update(tick)
    if (this.analysis) this.analysis.group.visible = !this.clean
    for (const models of this.builtSince) models.update(tick)
    this.hideCursor()
    const drawn = this.needsDrawing(now)
    if (drawn) {
      this.render(jumped ? 0 : dt, dtMs)
      this.updatePlates(tick)
    }
    for (const listener of this.onFrame) listener(tick, drawn)
    if (now - this.lastHud > HUD_MS) {
      this.lastHud = now
      this.publish(tick)
    }
  }

  /** What the last picture was drawn of: the moment and the cameras */
  private drawnOf: number[] = []
  private drawUntil = 0

  /**
   * Paused, the picture on the screen stays until the moment or a camera is another one, or something was changed
   * (lastHud 0: a setting, the view, a missile), and for DRAW_ON_MS after it
   */
  private needsDrawing(now: number) {
    if (this.clock.playing) this.drawUntil = now + DRAW_ON_MS
    else {
      const { second, insetBox: box } = this
      const of = [this.clock.tick, second.shown && box ? 1 : 0]
      for (const camera of second.shown && box ? [this.camera, second.camera] : [this.camera]) of.push(...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov, camera.near, camera.aspect)
      if (second.shown && box) of.push(box.x, box.y, box.width, box.height)
      const same = of.length === this.drawnOf.length && of.every((x, i) => Math.abs(x - this.drawnOf[i]) < 1e-5)
      if (!same) this.drawnOf = of
      if (!same || this.lastHud === 0) this.drawUntil = now + DRAW_ON_MS
    }
    return now <= this.drawUntil
  }

  /** The mouse pointer is in the way while the camera is flown or turned */
  private hideCursor() {
    const moving = this.spectator.moving || this.orbit.looking
    if (moving === this.cursorHidden) return
    this.cursorHidden = moving
    this.renderer.domElement.style.cursor = moving ? 'none' : ''
  }

  private cursorHidden = false

  /** Everything on the canvas. dt: replay seconds since the last time, dtMs: milliseconds; 0 draws the same again */
  private render(dt = 0, dtMs = 0) {
    const { renderer, second, insetBox: box } = this
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    // Its own gunner's picture, or the missile's
    const own = ['pov', 'cockpit', 'tv'].includes(this.shownMode)
    this.draw(this.camera, this.frame, own ? this.observedId : -1, dt, dtMs)
    if (!second.shown || !box) return
    const from = height - box.y - box.height
    renderer.setViewport(box.x, from, box.width, box.height)
    renderer.setScissor(box.x, from, box.width, box.height)
    renderer.setScissorTest(true)
    setRibbonResolution(box.width, box.height)
    this.draw(second.camera, second.frame, second.player, 0, 0)
    renderer.setScissorTest(false)
    renderer.setViewport(0, 0, width, height)
    setRibbonResolution(width, height)
  }

  /** One picture: what is in the scene, and how, depends on whose it is and where its camera is. player: whose own view it is, -1 nobody's */
  private draw(camera: PerspectiveCamera, frame: Frame, player: number, dt: number, dtMs: number) {
    const { tick } = this.clock
    camera.updateMatrixWorld()
    this.updateVehicles(tick, dt, frame)
    this.updateSoldiers(tick, frame)
    this.updateMissileTrails(tick, frame)
    // The motor's glow and the explosion hide the hit they come from: a selected missile is drawn by its analysis
    const effects = this.settings.effects && (!this.analysis || this.clean)
    if (this.effects) {
      this.effects.group.visible = effects
      this.effects.setHidden(frame.riding)
      if (effects) this.effects.update(tick, camera)
    }
    if (effects) this.flash?.update(tick, camera.position, frame.tv, player)
    else if (this.flash) this.flash.mesh.visible = false
    // Paused, the water and the trees stand still too
    this.arena?.update(camera, this.clock.playing ? dtMs / 1000 : 0, tick)
    this.renderer.render(this.scene, camera)
    if (frame.tv && this.settings.tvFilter) this.tvPicture.render(this.renderer, this.clock.playing)
    if (this.settings.launchPath) {
      const p = this.world.playerAt(this.observedId, tick)
      if (p?.seated && p.life > 0) this.launchPath.render(this.world, p.root, tick, this.settings.launchPathLength, frame.inside?.root === p.root, this.renderer, camera)
    }
  }

  private readonly rodeToTheEnd = (launch: Launch) => rodeToTheEnd(launch, this.context(0, true))

  /** A slow machine gets fewer pixels before it gets fewer frames */
  private adaptResolution(elapsed: number) {
    if (this.hidden || elapsed > 400) return
    this.slowFrames = elapsed > 24 ? this.slowFrames + 1 : Math.max(this.slowFrames - 0.5, 0)
    if (this.slowFrames > 90 && this.pixelRatio > 0.75) {
      this.pixelRatio = Math.max(this.pixelRatio * 0.8, 0.75)
      this.renderer.setPixelRatio(this.pixelRatio)
      this.slowFrames = 0
      this.lastHud = 0
    }
  }

  private context(dt: number, jumped: boolean): RigContext {
    return {
      world: this.world, tick: this.clock.tick, dt, jumped, width: this.container.clientWidth, height: this.container.clientHeight, fov: this.settings.fov,
      seaLevel: this.seaLevel, heightAt: (x, z) => this.heightAt(x, z), blockedAt: this.blockedAt, killerOf: this.killerOf, user: this.orbit,
    }
  }

  /** The wreck breaks up, and the player dies, a moment before or after the kill's event */
  private readonly killerOf = (player: number, tick: number) => {
    const attacker = this.match.kills.find((k) => k.victims.includes(player) && Math.abs(k.t - tick) < TICK_RATE)?.attacker
    return attacker === undefined || attacker < 0 || attacker === player ? null : attacker
  }

  private rig(mode: CameraMode, player: number, launch: Launch | null, c: RigContext, out: Frame): boolean {
    if (FOLLOWING.includes(mode) && this.rigs.down(player, c, out)) return true
    switch (mode) {
      case 'pov':
      case 'cockpit':
        return this.rigs.pov(player, c, out, mode === 'cockpit') !== null || this.rigs.chase(player, c, out) || this.rigs.versus(c, out)
      case 'chase':
        return this.rigs.chase(player, c, out) || this.rigs.versus(c, out)
      case 'orbit':
        return this.rigs.orbit(player, c, out) || this.rigs.versus(c, out)
      case 'flyby':
        return this.rigs.flyby(player, c, out) || this.rigs.versus(c, out)
      case 'missile':
        return launch ? this.rigs.missile(launch, c, out) : this.rigs.chase(player, c, out)
      case 'tv':
        return launch ? this.rigs.tv(launch, c, out) : this.rig('pov', player, null, c, out)
      case 'impact':
        return launch ? this.rigs.impact(launch, c, out) : this.rigs.versus(c, out)
      case 'top':
        return this.rigs.top(c, out)
      default:
        return this.rigs.versus(c, out)
    }
  }

  /** The missile the missile cameras ride on: the selected one, else the player's (or anyone's) in the air, held a moment */
  private launchFor(player: number, mode: CameraMode) {
    if (this.launch) return this.launch
    const { tick } = this.clock
    const held = (l: Launch) => (mode === 'missile' && hitTarget(l) ? 2.5 : 1) * TICK_RATE
    const flying = this.match.launches.filter((l) => l.kind === 'tv' && tick >= l.start && tick <= l.end + held(l))
    return flying.findLast((l) => l.owner === player) ?? flying.at(-1) ?? null
  }

  /** The missile the Auto view is on: the one in the air of the player's crew until its gunner leaves it, a moment longer when it hits */
  private rideFor(player: number) {
    const { tick } = this.clock
    const crew = crewIndexOf(this.replay, this.match.crews, player, tick)
    const until = (l: Launch) => (hitTarget(l) ? l.end + 0.3 * TICK_RATE : l.left < 0 ? rideEnd(l) : Math.min(rideEnd(l), l.left + 1))
    return this.match.launches.findLast((l) => l.kind === 'tv' && (l.owner === player || (crew !== null && l.crew === crew)) && tick >= l.start && tick <= until(l)) ?? null
  }

  private shownMode: CameraMode = 'versus'

  private updateCamera(dtMs: number, dt: number, jumped: boolean) {
    if (this.mode === 'free') {
      this.frame.inside = this.frame.riding = null
      this.frame.tv = false
      this.frame.label = 'Free'
      this.frame.fov = this.settings.fov
      this.shownMode = 'free'
      this.setNear(this.camera, this.frame)
      this.viewKey = 'free'
      this.blend = 1
      if (Math.abs(this.camera.fov - this.settings.fov) > 1e-3) {
        this.camera.fov = this.settings.fov
        this.camera.updateProjectionMatrix()
      }
      // The picture moves by a pixel and a half for one of the mouse, at any size and field of view
      this.spectator.lookSpeed = (1.5 * MathUtils.degToRad(this.camera.fov) * this.pixelRatio * this.settings.sensitivity) / this.renderer.domElement.height
      this.spectator.update(dtMs)
      const floor = this.heightAt(this.camera.position.x, this.camera.position.z) + 0.6
      if (this.camera.position.y < floor) this.camera.position.y = floor
      return
    }
    this.orbit.update(dtMs)
    const { tick } = this.clock
    let mode = this.mode
    let { player } = this
    let launch: Launch | null
    let key: string
    let glide = false
    if (mode === 'auto') {
      const shot = shotAt(this.shots, tick)
      if (!shot) return
      mode = shot.camera
      player = shot.player
      launch = shot.launch >= 0 ? this.match.launches[shot.launch] : this.launchFor(player, mode)
      glide = shot.glide === true
      key = `auto:${shot.from}`
    } else if (mode === 'team') {
      launch = null
      player = this.seats().pilot
      mode = 'pov'
      key = `team:${player}`
    } else if (mode === 'follow') {
      launch = this.rideFor(player)
      mode = launch ? 'tv' : 'chase'
      key = `follow:${player}:${launch?.index ?? ''}`
    } else {
      launch = this.launchFor(player, mode)
      key = `${mode}:${player}:${mode === 'missile' || mode === 'tv' || mode === 'impact' ? (launch?.index ?? '') : ''}`
    }
    this.shownMode = mode

    const { frame } = this
    const changed = key !== this.viewKey
    if (changed) {
      Object.assign(this.blendFrom, { fov: this.camera.fov, cut: frame.cut })
      this.blendFrom.position.copy(this.camera.position)
      this.blendFrom.quaternion.copy(this.camera.quaternion)
      this.rigs.reset()
      this.viewKey = key
    }
    frame.tv = frame.cut = false
    frame.inside = frame.riding = null
    if (!this.rig(mode, player, launch, this.context(dt, jumped || changed), frame)) return
    if (changed) {
      const near = this.blendFrom.position.distanceTo(frame.position) < BLEND_DISTANCE
      this.blend = near && !jumped && (glide || (!frame.cut && !this.blendFrom.cut)) ? 0 : 1
    } else if (jumped) this.blend = 1
    if (this.blend < 1) {
      this.blend = Math.min(this.blend + dtMs / BLEND_MS, 1)
      const u = this.blend * this.blend * (3 - 2 * this.blend)
      frame.position.lerpVectors(this.blendFrom.position, frame.position, u)
      frame.quaternion.copy(_q.copy(this.blendFrom.quaternion).slerp(frame.quaternion, u))
      frame.fov = this.blendFrom.fov + (frame.fov - this.blendFrom.fov) * u
    }
    applyFrame(this.camera, frame)
    this.setNear(this.camera, frame)
  }

  /** The gunner's own picture in the pilot's, while the gunner lives: dead, both see the same wreck */
  private updateSecond(dt: number, jumped: boolean) {
    const { second, insetBox: box } = this
    const player = this.mode === 'team' && box ? this.seats().gunner : -1
    const fresh = jumped || !second.shown || player !== second.player
    second.player = player
    second.shown = false
    if (player < 0 || !box) return
    const { frame, camera } = second
    frame.tv = frame.cut = false
    frame.inside = frame.riding = null
    if (fresh) second.rigs.reset()
    second.shown = second.rigs.pov(player, { ...this.context(dt, fresh), width: box.width, height: box.height }, frame) !== null
    if (!second.shown) return
    const aspect = box.width / box.height
    if (camera.aspect !== aspect) {
      camera.aspect = aspect
      camera.updateProjectionMatrix()
    }
    applyFrame(camera, frame)
    this.setNear(camera, frame)
  }

  /** A player's picture has the fog the player saw, a camera high over the map can still see it */
  private updateFog() {
    this.arena?.setFog(this.settings.fog, OUTSIDE.includes(this.shownMode) ? this.camera.position.y - this.seaLevel : 0)
  }

  /** The head-up display's frame is 28 cm from the pilot's eyes */
  private setNear(camera: PerspectiveCamera, frame: Frame) {
    const near = frame.inside?.cockpit ? 0.1 : 0.3
    if (camera.near === near) return
    camera.near = near
    camera.updateProjectionMatrix()
  }

  private updateVehicles(tick: number, dt: number, frame: Frame) {
    const { settings, models } = this
    if (!models) return
    const seen = new Set<VehicleTrack>()
    const { inside } = frame
    for (const { track, i } of this.world.vehiclesAt(tick)) {
      seen.add(track)
      const view = this.vehicles.get(track) ?? this.addVehicle(track, models)
      this.world.pose(track, i, tick, _pose)
      const attack = isAttackHeli(track.template)
      const object = view.heli?.group ?? view.box!
      // It is used by the other crew once the teams swap; empty it keeps the colours it has
      const team = track.team[i]
      if (team > 0 && team !== view.team) {
        view.team = team
        const color = teamColor(team)
        if (view.trail) view.trail.color = color
        if (view.aim) view.aim.color = color
        view.plate?.root.style.setProperty('--team', color)
        if (view.highlight) view.heli?.setHighlight(color)
      }
      object.position.copy(_pose.position)
      object.quaternion.copy(_pose.quaternion)
      const own = inside?.root === track.id
      const drawnByAnalysis = !this.clean && (this.analysis?.hides(track.id, tick) ?? false)
      object.visible = !drawnByAnalysis
      if (view.heli) {
        const health = track.health[i]
        if (Math.abs(health - view.health) > 0.004) view.heli.setHealth((view.health = health))
        view.heli.setFirstPerson(own ? inside!.seat : null, inside?.cockpit)
        const crew = this.world.crewOf(track.id, tick)
        view.heli.setCrew(crew.some((p) => p.seat === 0), crew.some((p) => p.seat === 1))
        const rotor = this.world.rotor(track, tick)
        view.heli.setRotor(rotor.speed, rotor.running)
        const highlight = settings.xray && !own && !frame.tv && crew.length > 0
        if (highlight !== view.highlight) {
          view.highlight = highlight
          view.heli.setHighlight(highlight ? teamColor(view.team) : null)
        }
        const gunner = attack ? crew.find((p) => p.seat === 1) : undefined
        const aim = gunner ? this.world.aim(gunner.id, tick, _pose2, _aim) : null
        view.heli.setGun(aim?.weapon ? _q.copy(_pose.quaternion).invert().multiply(_aim.quaternion) : null)
        view.heli.update(dt)
        if (view.aim) {
          view.aim.mesh.visible = settings.aimLines && !!aim?.weapon && !own
          if (view.aim.mesh.visible) {
            forwardOf(_aim.quaternion, _v)
            view.aim.setPoints([_aim.position.clone().addScaledVector(_v, 450), _aim.position.clone().addScaledVector(_v, 150), _aim.position])
          }
        }
      }
      if (view.trail) {
        view.trail.mesh.visible = settings.trails && !frame.tv
        if (view.trail.mesh.visible) this.updateTrail(view.trail, track, i, tick)
      }
      const hitbox = settings.hitboxes && attack && !own && !drawnByAnalysis ? this.hitboxes.get(track.template.toLowerCase()) : undefined
      if (hitbox && !view.hitbox) {
        view.hitbox = new HitboxModel(hitbox, TESTED_COLOR, PARTS_COLOR, 0.5)
        this.scene.add(view.hitbox.hull, view.hitbox.parts)
      }
      if (view.hitbox) {
        for (const part of [view.hitbox.hull, view.hitbox.parts]) {
          part.visible = !!hitbox
          part.position.copy(_pose.position)
          part.quaternion.copy(_pose.quaternion)
        }
      }
    }
    for (const [track, view] of this.vehicles) if (!seen.has(track)) this.removeVehicle(track, view)
  }

  private updateTrail(trail: Ribbon, track: VehicleTrack, i: number, tick: number) {
    let count = 0
    const from = Math.max(track.ticks[0], tick - TRAIL_TICKS)
    const step = Math.max((tick - from) / (TRAIL_POINTS - 1), 1)
    // Backwards from now while the flight is unbroken, on ticks that do not move with the view
    let index = i
    for (let t = tick; t >= from && count < TRAIL_POINTS; t -= step) {
      while (index > 0 && track.ticks[index] > t) index--
      if (track.ticks[index] > t || t - track.ticks[index] > 4) break
      this.world.pose(track, index, t, _pose2)
      if (count && _pose2.position.distanceTo(_points[count - 1]) > 20 * step) break
      _points[count++].copy(_pose2.position)
    }
    trail.setPoints(_points.slice(0, count).reverse())
  }

  private addVehicle(track: VehicleTrack, models: Models): VehicleView {
    // Neutral until its first crew gets in
    const team = track.team.find((t) => t > 0) ?? 0
    const color = teamColor(team)
    const attack = isAttackHeli(track.template)
    const heli = attack ? models.heli(track.template.toLowerCase()) : null
    const box = heli ? null : new Mesh(new BoxGeometry(2.6, 1.9, 5.2), new MeshLambertMaterial({ color: new Color('#8b8b7a').lerp(new Color(color), 0.4) }))
    this.scene.add(heli?.group ?? box!)
    const trail = attack ? new Ribbon(color, TRAIL_POINTS, { width: 3, opacity: 0.75, fade: 1 }) : null
    const aim = attack ? new Ribbon(color, 3, { width: 1.6, opacity: 0.65, fade: 1 }) : null
    for (const r of [trail, aim]) if (r) this.scene.add(r.mesh)
    const view: VehicleView = { track, heli, box, trail, aim, hitbox: null, plate: attack ? this.addPlate(color) : null, highlight: false, team, health: 1 }
    this.vehicles.set(track, view)
    return view
  }

  private removeVehicle(track: VehicleTrack, view: VehicleView) {
    if (view.heli) {
      view.heli.group.removeFromParent()
      view.heli.dispose()
    }
    if (view.box) {
      view.box.removeFromParent()
      disposeTree(view.box)
    }
    view.trail?.dispose()
    view.aim?.dispose()
    if (view.hitbox) {
      for (const part of [view.hitbox.hull, view.hitbox.parts]) {
        part.removeFromParent()
        disposeTree(part)
      }
    }
    view.plate?.root.remove()
    this.vehicles.delete(track)
  }

  /** The paths of the TV missiles in the air and just gone, in their crew's colour */
  private updateMissileTrails(tick: number, frame: Frame) {
    const shown = this.settings.missileTrails && !frame.tv && !this.analysis
    const launches = shown ? this.match.launches.filter((l) => l.kind === 'tv' && l.track && tick >= l.start && tick < l.end + MISSILE_TRAIL_TICKS) : []
    for (const launch of launches) {
      let trail = this.missileTrails.get(launch.index)
      if (!trail) {
        const team = launch.crew === null ? 0 : (this.match.rounds[launch.round]?.teams ?? [2, 1])[launch.crew]
        trail = new Ribbon(teamColor(team), launch.track!.ticks.length + 1, { width: 2.2, fade: 0.6 })
        this.missileTrails.set(launch.index, trail)
        this.scene.add(trail.mesh)
      }
      trail.opacity = 0.8 * Math.min((launch.end + MISSILE_TRAIL_TICKS - tick) / TICK_RATE, 1)
      const { ticks, pos } = launch.track!
      const points: Vector3[] = []
      for (let i = 0; i < ticks.length && ticks[i] <= Math.min(tick, launch.end); i++) points.push(new Vector3(pos[i * 3], pos[i * 3 + 1], -pos[i * 3 + 2]))
      points.push(missilePose(launch, tick, this.world, _pose).position.clone())
      trail.setPoints(points)
    }
    for (const [index, trail] of this.missileTrails) {
      if (launches.some((l) => l.index === index)) continue
      trail.dispose()
      this.missileTrails.delete(index)
    }
  }

  private updateSoldiers(tick: number, frame: Frame) {
    const seen = new Set<number>()
    for (const id of this.world.playerIds) {
      const p = this.world.playerAt(id, tick)
      if (!p || p.life === 0 || p.seated) continue
      seen.add(id)
      let mesh = this.soldiers.get(id)
      if (!mesh) {
        mesh = new Mesh(this.soldierGeometry, new MeshLambertMaterial({ color: teamColor(p.team) }))
        this.soldiers.set(id, mesh)
        this.scene.add(mesh)
      }
      ;(mesh.material as MeshLambertMaterial).color.set(teamColor(p.team))
      this.world.pose(p.track, p.i, tick, _pose)
      mesh.position.copy(_pose.position)
      mesh.position.y += 0.9
      mesh.visible = !(frame.position.distanceTo(mesh.position) < 1.5)
    }
    for (const [id, mesh] of this.soldiers) {
      if (seen.has(id)) continue
      mesh.removeFromParent()
      ;(mesh.material as MeshBasicMaterial).dispose()
      this.soldiers.delete(id)
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Name plates: DOM over the canvas, so the text stays sharp at any resolution

  private addPlate(color: string): Plate {
    const root = document.createElement('div')
    root.className = 'replay-plate'
    root.style.setProperty('--team', color)
    root.style.display = 'none'
    const say = root.appendChild(document.createElement('div'))
    say.className = 'replay-plate-say'
    const name = root.appendChild(document.createElement('div'))
    const track = root.appendChild(document.createElement('div'))
    track.className = 'replay-plate-bar'
    const bar = track.appendChild(document.createElement('div'))
    this.plates.appendChild(root)
    return { root, say, name, bar, said: '', text: '', width: -1, shown: false }
  }

  private updatePlates(tick: number) {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    // The second picture is in front of the names
    const box = this.inset?.box
    const clip = box ? `path(evenodd, "M0 0H${width}V${height}H0ZM${box.x} ${box.y}h${box.width}v${box.height}h${-box.width}Z")` : ''
    if (clip !== this.plateClip) this.plates.style.clipPath = this.plateClip = clip
    for (const { track, plate, heli } of this.vehicles.values()) {
      if (!plate || !heli) continue
      let shown = this.settings.plates && this.frame.inside?.root !== track.id && !this.frame.tv
      if (shown) {
        _v.copy(heli.group.position)
        const distance = _v.distanceTo(this.camera.position)
        _v.y += 4.6
        _v.project(this.camera)
        shown = _v.z < 1 && Math.abs(_v.x) < 1.05 && Math.abs(_v.y) < 1.05 && distance > 9
        if (shown) {
          const crew = this.world.crewOf(track.id, tick)
          const text = crew.map((p) => shortName(this.world.nameOf(p.id, tick))).join(' · ')
          if (text !== plate.text) plate.name.textContent = plate.text = text
          let said = ''
          for (const p of crew) {
            const say = this.settings.radio && this.radio.text(p.id, tick)
            if (say) said = crew.length > 1 ? `${shortName(this.world.nameOf(p.id, tick))}: ${say}` : say
          }
          if (said !== plate.said) plate.say.textContent = plate.said = said
          const i = Math.max(Math.min(Math.floor(tick - track.ticks[0]), track.ticks.length - 1), 0)
          const health = this.world.vehicleAt(track.id, tick)?.i ?? i
          const percent = Math.round(track.health[health] * 100)
          if (percent !== plate.width) plate.bar.style.width = `${(plate.width = percent)}%`
          plate.root.style.transform = `translate(-50%,-100%) translate(${((_v.x + 1) / 2) * width}px,${((1 - _v.y) / 2) * height - 6}px)`
          shown = crew.length > 0
        }
      }
      if (shown !== plate.shown) {
        plate.shown = shown
        plate.root.style.display = shown ? '' : 'none'
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------------
  // HUD

  private readonly crewCache: [HudCrew | null, HudCrew | null] = [null, null]

  private hudCrew(index: 0 | 1, tick: number, score: [number, number], team: number): HudCrew {
    const { world, match, replay } = this
    const crew = match.crews[index]
    const at = world.crewVehicle(index, tick)
    const lineUp = world.lineUp(index, tick)
    const ids = world.memberIds(index, tick).filter((id) => id >= 0)
    const members = ids.map((id) => world.playerAt(id, tick))
    const alive = members.some((p) => p?.life === 1)
    let tv = 1
    let tvFlying = false
    let tvShots = 0
    const roundStart = match.rounds[roundIndexAt(match, tick)]?.start ?? replay.startTick
    for (const l of match.launches) {
      if (l.start > tick) break
      if (l.kind !== 'tv' || l.crew !== index) continue
      if (l.start >= roundStart) tvShots++
      tv = Math.min((tick - l.start) / TV_RELOAD_TICKS, 1)
      tvFlying = tick <= l.end
    }
    let damage = 0
    let damageAge = Infinity
    for (let i = replay.events.length - 1; i >= 0; i--) {
      const e = replay.events[i]
      if (e.t > tick) continue
      if (e.t < tick - 2.5 * TICK_RATE) break
      if (e.k !== 'damage' || !ids.includes(e.victim)) continue
      damage += damageTaken(e, replay)
      damageAge = Math.min(damageAge, (tick - e.t) / TICK_RATE)
    }
    const last = this.crewCache[index]
    const current: HudCrew = {
      name: crew.name,
      team: members.find((p) => p?.team)?.team ?? team,
      score: score[index],
      alive,
      health: at ? at.track.health[at.i] : alive ? (last?.health ?? 1) : 0,
      template: at?.track.template ?? last?.template ?? '',
      players: lineUp.map(({ member: m, id }) => {
        const p = id < 0 ? null : world.playerAt(id, tick)
        return { id, name: id < 0 ? m.name : world.nameOf(id, tick), country: m.country, seat: p?.seated ? p.seat : m.seat, alive: p?.life === 1, ping: m.bot ? null : (p?.ping ?? 0), kills: this.killsOf(m.key, tick) }
      }),
      tv: Math.round(tv * 50) / 50,
      tvFlying,
      tvShots,
      // Not on the new helicopter of a crew that was just shot down
      damage: damage > 0 && !(alive && at && at.track.health[at.i] > 0.999) ? { amount: Math.round(damage), age: Math.round(damageAge * 4) / 4 } : null,
      speed: at ? Math.round(world.speedOf(at.track, at.i) * 3.6) : 0,
      altitude: at ? Math.round(at.track.pos[at.i * 3 + 1] - this.seaLevel) : 0,
    }
    this.crewCache[index] = current
    return current
  }

  /** Enemies a player killed in the rounds so far: what the statistics count */
  private killsOf(key: string, tick: number) {
    let kills = 0
    for (const k of this.match.kills) {
      if (k.t > tick) break
      if (k.counts && k.attackerKey === key) kills += k.victims.length
    }
    return kills
  }

  private publish(tick: number) {
    const { match, replay, world, clock } = this
    const round = roundIndexAt(match, tick)
    const info = match.rounds[round]
    const score = scoreAt(match, tick)
    const teams = info?.teams ?? [2, 1]
    const crews: [HudCrew, HudCrew] = [this.hudCrew(0, tick, score, teams[0]), this.hudCrew(1, tick, score, teams[1])]

    const kills: number[] = []
    match.kills.forEach((k, i) => {
      if (k.t <= tick && k.t > tick - 7 * TICK_RATE) kills.push(i)
    })
    const chat = replay.events.flatMap((e, id) => (e.k === 'chat' && e.t <= tick && e.t > tick - 9 * TICK_RATE ? [{ id, name: plainText(e.name), text: plainText(e.text), team: world.playerAt(e.player, e.t)?.team ?? 0 }] : [])).slice(-5)

    const ended = match.rounds.findLast((r) => !r.open && r.end <= tick && tick < r.end + 5 * TICK_RATE)
    const banner = ended ? { round: ended.index, winner: ended.winner, weapon: match.kills.findLast((k) => k.round === ended.index)?.weapon ?? '' } : null

    const id = this.observedId
    const at = id >= 0 ? world.playerPose(id, tick, _pose) : null
    let observed: HudObserved = null
    if (at) {
      forwardOf(_pose.quaternion, _v)
      observed = {
        id,
        name: world.nameOf(id, tick),
        crew: crewIndexOf(replay, match.crews, id, tick),
        speed: Math.round(world.speedOf(at.vehicle ?? at.player.track, at.i) * 3.6),
        altitude: Math.round(_pose.position.y - this.seaLevel),
        view: this.mode === 'free' ? `Free, ${Math.round(this.spectator.speed)} m/s` : this.frame.label,
        ping: at.player.ping,
        lag: at.player.lag,
        seated: at.player.seated,
      }
    }
    const one = world.crewVehicle(0, tick)
    const two = world.crewVehicle(1, tick)
    let range = null
    if (one && two) {
      const distance = world.pose(one.track, one.i, tick, _pose).position.distanceTo(world.pose(two.track, two.i, tick, _pose2).position)
      const seconds = this.flightSeconds(distance)
      range = { distance: Math.round(distance), seconds: seconds > TV_LIFE_SECONDS ? null : Math.round(seconds * 10) / 10 }
    }

    this.hud.set({
      ...initialHud,
      ready: true,
      tick: Math.floor(tick),
      playing: clock.playing,
      speed: clock.speed,
      effectiveSpeed: clock.effectiveSpeed,
      replaying: clock.replaying,
      loop: clock.loop ? { ...clock.loop } : null,
      loopStart: this.loopStart,
      round,
      roundClock: info ? Math.min(tick, info.end) - info.start : (match.rounds[0]?.start ?? tick) - tick,
      live: !!info && tick <= info.end,
      crews,
      kills,
      chat,
      banner,
      camera: this.mode,
      shot: this.shownMode,
      cameraLabel: this.frame.label,
      observed,
      inset: this.second.shown ? { name: shortName(world.nameOf(this.second.player, tick)), view: this.second.frame.label } : null,
      range,
      launch: this.launch?.index ?? null,
      version: this.version,
      end: clock.live ? Math.floor(clock.end / TICK_RATE) * TICK_RATE : clock.end,
      stream: clock.live ? { following: clock.following, behind: Math.round((clock.end - tick) / TICK_RATE), waiting: clock.following && (this.live?.waiting ?? false) } : null,
      fps: Math.round(1000 / Math.max(this.averageFrameMs, 1)),
    })
  }

  /** How long a TV missile flies for a distance: from this match's own flights, or a typical speed-up */
  private flightSeconds(distance: number) {
    this.profile ??= this.flightProfile()
    const { profile } = this
    for (let i = 1; i < profile.length; i++) {
      if (profile[i] >= distance) return (i - 1 + (distance - profile[i - 1]) / Math.max(profile[i] - profile[i - 1], 1e-3)) / TICK_RATE
    }
    const last = profile.length - 1
    const speed = Math.max(profile[last] - profile[last - 1], 0.5)
    return (last + (distance - profile[last]) / speed) / TICK_RATE
  }

  /** Where the TV missile's gunner has the cursor in a picture (see tv-cursor.ts), before the launch in the middle; null when it is not a TV picture */
  tvCursor({ tv, riding, fov }: Readonly<Frame>): { x: number; y: number } | null {
    if (!tv) return null
    return riding ? this.cursors.at(riding, this.clock.tick, MathUtils.degToRad(fov)) : { x: 0, y: 0 }
  }

  private profile: number[] | null = null

  private flightProfile() {
    let longest: { pos: Float32Array; ticks: Int32Array } | null = null
    for (const l of this.match.launches) if (l.kind === 'tv' && l.track && l.track.ticks.length > (longest?.ticks.length ?? 20)) longest = l.track
    if (!longest) return Array.from({ length: 150 }, (_, i) => (i < 60 ? i * i * 0.027 : 97 + (i - 60) * 3.3))
    const out = [0]
    for (let i = 1; i < longest.ticks.length; i++) {
      const p = longest.pos
      const step = Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2], p[i * 3 + 2] - p[i * 3 - 1])
      out.push(out[i - 1] + step)
    }
    return out
  }

  private resize() {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    if (!width || !height) return
    this.renderer.setSize(width, height)
    setRibbonResolution(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    // The new size has cleared it
    this.lastHud = 0
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.frameHandle)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.resizeObserver.disconnect()
    this.orbit.dispose()
    this.renderer.domElement.removeEventListener('wheel', this.onFlyWheel)
    // A canvas with this listener outlives its lost context, and the whole scene with it
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
    this.spectator.dispose()
    this.selectLaunch(null)
    for (const [track, view] of [...this.vehicles]) this.removeVehicle(track, view)
    for (const mesh of this.soldiers.values()) (mesh.material as MeshLambertMaterial).dispose()
    this.soldierGeometry.dispose()
    for (const trail of this.missileTrails.values()) trail.dispose()
    this.launchPath.dispose()
    this.effects?.dispose()
    this.flash?.dispose()
    this.tvPicture.dispose()
    this.arena?.dispose()
    for (const models of this.builtSince) models.dispose()
    this.models?.dispose()
    this.scene.environment?.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
    this.plates.remove()
    this.onFrame.clear()
    this.onClock.clear()
  }
}

const _aim = makePose()

/** The hulls' triangles of the hitboxes, for hull.ts */
function hullsOf(hitboxes: HitboxSet) {
  const hulls = new Map<string, HullMesh>()
  for (const [template, { hull }] of hitboxes) {
    const index = hull.geometry.getIndex()
    if (index) hulls.set(template, hullMesh(hull.geometry.getAttribute('position').array, index.array, (v) => v.applyQuaternion(hull.quaternion).add(hull.position)))
  }
  return hulls
}
