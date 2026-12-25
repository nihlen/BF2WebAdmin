import { type Camera, DirectionalLight, FogExp2, Group, type Object3D, Raycaster, type Scene, Vector3, type WebGLRenderer } from 'three'
import { disposeTree, FOG_DENSITY, loadMapWorld } from '@/viewer/world'

// The replay player's world. A map with an arena build (tools/arena-map) gets that; another one the live viewer's map
// (viewer/world.ts), which has the same coordinates.

export interface Arena {
  group: Group
  seaLevel: number
  /** Terrain meshes, for raycasts (camera collision, tracer ends) */
  ground: Object3D[]
  /** Static objects, for raycasts */
  objects: Object3D[]
  /** In the group, direction and colour set from the map's sky */
  sun: DirectionalLight
  /** Height of the terrain or the sea at a three.js world position; cheap */
  heightAt(x: number, z: number): number
  /** False: no arena build for this map, it is the live viewer's world */
  hasArena: boolean
  /** Every frame: the sky follows the camera, the water moves, levels of detail */
  update(camera: Camera, dt: number): void
  setQuality(q: 'low' | 'high'): void
  dispose(): void
}

/** Loads a map's world into the scene and sets the scene's background and fog. An abort rejects with an AbortError */
export function loadArena(
  map: string,
  scene: Scene,
  _renderer: WebGLRenderer,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<Arena> {
  return loadFallback(map, scene, onProgress, signal)
}

async function loadFallback(map: string, scene: Scene, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Arena> {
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
  onProgress(1, 1)
  group.updateMatrixWorld(true)

  const ray = new Raycaster()
  const down = new Vector3(0, -1, 0)
  const from = new Vector3()
  return {
    group,
    seaLevel: world.seaLevel,
    ground: world.ground,
    objects: world.objects,
    sun,
    hasArena: false,
    heightAt(x, z) {
      ray.set(from.set(x, 2000, z), down)
      const hit = ray.intersectObjects(world.ground, false)[0]
      return Math.max(world.seaLevel, hit ? hit.point.y : -Infinity)
    },
    update(camera) {
      if (world.sky) camera.getWorldPosition(world.sky.position)
    },
    setQuality() {},
    dispose,
  }
}
