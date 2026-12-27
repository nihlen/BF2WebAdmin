import { type Camera, Color, DirectionalLight, FogExp2, Group, type Object3D, Raycaster, type Scene, Vector3, type WebGLRenderer } from 'three'
import { viewerAssets } from '@/lib/static-assets'
import { disposeTree, FOG_DENSITY, loadMapWorld } from '@/viewer/world'
import { loadGrass } from './arena-grass'
import { loadRoads, StaticObjects } from './arena-objects'
import { ArenaPack, loadMeta } from './arena-pack'
import { gameFogDensity } from './arena-shading'
import { Heights, Terrain } from './arena-terrain'
import { loadSkyAndWater } from './arena-water'
import type { BuiltObject } from './built'
import { BuiltModels } from './built-models'
import type { Settings } from './settings'

// The replay player's world. A map with an arena build (tools/arena-map) gets that; another one the live viewer's map
// (viewer/world.ts), which has the same coordinates.

export interface Arena {
  group: Group
  seaLevel: number
  /** Terrain meshes, for raycasts (camera collision, tracer ends) */
  ground: Object3D[]
  /** Static objects, the map builder's that stand there now too, for raycasts */
  readonly objects: Object3D[]
  /** In the group, direction and colour set from the map's sky */
  sun: DirectionalLight
  /** Height of the terrain or the sea at a three.js world position; cheap */
  heightAt(x: number, z: number): number
  /** False: no arena build for this map, it is the live viewer's world */
  hasArena: boolean
  /** Every frame: the sky follows the camera, the water moves, levels of detail, what is built at the tick */
  update(camera: Camera, dt: number, tick: number): void
  setQuality(q: 'low' | 'high'): void
  /**
   * The game's fog, which ends the view, or a thin one. above: how high over the sea an outside camera is; from higher
   * than anyone flies the game's fog would hide the whole map. A map without an arena has only a thin one
   */
  setFog(fog: Settings['fog'], above?: number): void
  dispose(): void
}

/**
 * Loads a map's world into the scene and sets the scene's background and fog. Without an arena build (tools/arena-map)
 * it is the live viewer's map. An abort rejects with an AbortError.
 * `built` is what the map builder had on it during the recording
 */
export async function loadArena(
  map: string,
  built: BuiltObject[],
  scene: Scene,
  renderer: WebGLRenderer,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<Arena> {
  const base = `${viewerAssets()}/arena/${map.toLowerCase()}`
  const meta = await loadMeta(base, signal)
  if (!meta) return loadFallback(map, built, scene, onProgress, signal)
  const pack = await ArenaPack.load(base, meta, onProgress, signal)
  return buildArena(pack, built, scene, renderer, signal)
}

async function buildArena(pack: ArenaPack, built: BuiltObject[], scene: Scene, renderer: WebGLRenderer, signal: AbortSignal): Promise<Arena> {
  const { meta } = pack
  const disposables: { dispose(): void }[] = []
  /** Everything loads side by side; what is ready is disposed of again when another part fails */
  const keep = async <T extends { dispose(): void }>(part: Promise<T>) => {
    const done = await part
    disposables.push(done)
    return done
  }
  const dispose = () => {
    for (const d of disposables) d.dispose()
  }
  const [heights, sunMap, skyMap] = await Promise.all([
    Heights.load(pack),
    keep(pack.texture('sun', { grey: true })),
    keep(pack.texture('sky', { grey: true })),
  ])
  // What the level itself has (nearly everything that can be built) looks as it does on the map
  const own = new Set(meta.templates.map((t) => t.name))
  const parts = await Promise.allSettled([
    keep(Terrain.load(pack, renderer, heights, sunMap, skyMap)),
    keep(StaticObjects.load(pack, renderer, built.filter((o) => own.has(o.template)))),
    keep(loadSkyAndWater(pack, renderer, sunMap)),
    keep(BuiltModels.load(built.filter((o) => !own.has(o.template)))),
  ])
  const failed = parts.find((p) => p.status === 'rejected')
  if (failed || signal.aborted) {
    dispose()
    signal.throwIfAborted()
    throw failed!.reason
  }
  const [terrain, objects, sea, models] = parts.map((p) => (p as PromiseFulfilledResult<unknown>).value) as [
    Terrain, StaticObjects, Awaited<ReturnType<typeof loadSkyAndWater>>, BuiltModels,
  ]
  const [roads, grass] = await Promise.all([keep(loadRoads(pack, renderer, terrain.lightUniforms)), keep(loadGrass(pack, terrain))])

  const group = new Group()
  group.name = 'arena'
  // For what is lit by three.js's lights, the helicopters: the arena's own materials have the game's light in them
  const sun = new DirectionalLight('#ffe9cf', 3)
  sun.position.fromArray(meta.sun.direction).multiplyScalar(1000)
  group.add(sun, sun.target, sea.sky, terrain.outer, terrain.mesh, roads.mesh, grass.mesh, ...objects.meshes, models.group, sea.water)
  scene.add(group)
  const colors = { game: new Color(meta.fog.game.color), thin: new Color(meta.fog.color) }
  const fog = new FogExp2(colors.game.getHex(), gameFogDensity(meta.fog.game.end))
  scene.fog = fog
  scene.background = new Color(meta.fog.color)
  group.updateMatrixWorld(true)

  return {
    group,
    seaLevel: meta.seaLevel,
    ground: [terrain.mesh],
    get objects() {
      return [...objects.solid, ...models.shown]
    },
    sun,
    hasArena: true,
    heightAt: (x, z) => heights.at(x, z),
    update(camera, dt, tick) {
      camera.updateMatrixWorld()
      camera.getWorldPosition(sea.sky.position)
      sea.time.value += dt
      terrain.update(camera)
      objects.update(camera, dt, tick)
      models.update(tick)
      grass.update(camera, dt, (x, z) => heights.ground(x, z))
    },
    setQuality(q) {
      const high = q === 'high'
      terrain.reach = high ? 2.4 : 1.7
      terrain.uniforms.uFade.value = high ? 420 : 160
      objects.detail = high ? 1 : 0.5
      objects.setNormalMaps(high)
      grass.enabled = high
    },
    setFog(which, above = 0) {
      fog.color.copy(colors[which])
      fog.density = which === 'game' ? gameFogDensity(Math.max(meta.fog.game.end, above * 3)) : meta.fog.density
    },
    dispose() {
      scene.remove(group)
      if (scene.fog === fog) scene.fog = null
      sun.dispose()
      dispose()
    },
  }
}

async function loadFallback(map: string, built: BuiltObject[], scene: Scene, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Arena> {
  const group = new Group()
  const sun = new DirectionalLight('#fff4e0', 2.2)
  sun.position.set(-500, 900, 400)
  group.add(sun, sun.target)
  scene.fog = new FogExp2('#b1bad0', FOG_DENSITY)
  scene.add(group)
  const dispose = () => {
    scene.remove(group)
    disposeTree(group)
    sun.dispose()
  }
  const world = await loadMapWorld(map, group, scene, sun, () => signal.aborted).catch((e: unknown) => {
    dispose()
    throw e
  })
  if (signal.aborted) {
    dispose()
    signal.throwIfAborted()
  }
  const models = await BuiltModels.load(built)
  if (signal.aborted) {
    models.dispose()
    dispose()
    signal.throwIfAborted()
  }
  group.add(models.group)
  onProgress(1, 1)
  group.updateMatrixWorld(true)

  const ray = new Raycaster()
  const down = new Vector3(0, -1, 0)
  const from = new Vector3()
  return {
    group,
    seaLevel: world.seaLevel,
    ground: world.ground,
    get objects() {
      return [...world.objects, ...models.shown]
    },
    sun,
    hasArena: false,
    heightAt(x, z) {
      ray.set(from.set(x, 2000, z), down)
      const hit = ray.intersectObjects(world.ground, false)[0]
      return Math.max(world.seaLevel, hit ? hit.point.y : -Infinity)
    },
    update(camera, _dt, tick) {
      if (world.sky) camera.getWorldPosition(world.sky.position)
      models.update(tick)
    },
    setQuality() {},
    setFog() {},
    dispose() {
      models.dispose()
      dispose()
    },
  }
}
