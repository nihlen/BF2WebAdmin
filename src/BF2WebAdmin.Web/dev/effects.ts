// The harness of the replay viewer's models and effects: a small world with synthetic tracks, driven by
// effects-shoot.mjs through window.arena. Only the dev server serves it; it is not in a build.
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
  Group,
  HemisphereLight,
  Mesh,
  MeshLambertMaterial,
  MeshPhongMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three'
import { Effects } from '../src/replay/effects'
import { loadModels, type HeliModel, type Models } from '../src/replay/helis'
import { HitboxModel, loadHitboxes } from '../src/viewer/hitboxes'
import { loadMapWorld } from '../src/viewer/world'
import { syntheticReplay } from './effects-tracks'

const MAP = new URLSearchParams(location.search).get('map')
let heightAt = (x: number, z: number) => 6 * Math.sin(x * 0.021) * Math.cos(z * 0.017) + 1.2 * Math.sin(x * 0.11 + z * 0.07) + (x < -120 ? (x + 120) * 0.15 : 0) + 6
let SEA = 0

/** The ground's height in a grid of 2 m, from the terrain's triangles: a ray per bullet would take seconds */
function heightGrid(ground: Object3D[]) {
  const N = 1024
  const grid = new Float32Array(N * N).fill(-1e3)
  const v = [new Vector3(), new Vector3(), new Vector3()]
  for (const o of ground) {
    const mesh = o as Mesh
    const p = mesh.geometry.getAttribute('position')
    const index = mesh.geometry.getIndex()!
    for (let i = 0; i < index.count; i += 3) {
      v.forEach((c, k) => c.fromBufferAttribute(p, index.getX(i + k)).applyMatrix4(mesh.matrixWorld))
      const [a, b, c] = v
      const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)
      if (Math.abs(area) < 1e-6) continue
      const cell = (w: number) => w / 2 + N / 2
      for (let gz = Math.max(0, Math.ceil(cell(Math.min(a.z, b.z, c.z)))); gz <= Math.min(N - 1, cell(Math.max(a.z, b.z, c.z))); gz++)
        for (let gx = Math.max(0, Math.ceil(cell(Math.min(a.x, b.x, c.x)))); gx <= Math.min(N - 1, cell(Math.max(a.x, b.x, c.x))); gx++) {
          const x = (gx - N / 2) * 2
          const z = (gz - N / 2) * 2
          const s = ((x - a.x) * (c.z - a.z) - (c.x - a.x) * (z - a.z)) / area
          const t = ((b.x - a.x) * (z - a.z) - (x - a.x) * (b.z - a.z)) / area
          if (s >= -1e-4 && t >= -1e-4 && s + t <= 1.0001) grid[gz * N + gx] = Math.max(grid[gz * N + gx], a.y + s * (b.y - a.y) + t * (c.y - a.y))
        }
    }
  }
  return (x: number, z: number) => {
    const fx = Math.min(Math.max(x / 2 + N / 2, 0), N - 1.01)
    const fz = Math.min(Math.max(z / 2 + N / 2, 0), N - 1.01)
    const i = Math.floor(fz) * N + Math.floor(fx)
    const u = fx % 1
    const w = fz % 1
    return (grid[i] * (1 - u) + grid[i + 1] * u) * (1 - w) + (grid[i + N] * (1 - u) + grid[i + N + 1] * u) * w
  }
}

async function main() {
  const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
  renderer.setSize(innerWidth, innerHeight)
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.1
  renderer.shadowMap.enabled = true
  document.body.append(renderer.domElement)
  const scene = new Scene()
  scene.background = new Color('#a9c1d3')
  scene.fog = new FogExp2('#a9c1d3', 0.0009)
  scene.add(new HemisphereLight('#dfe8f2', '#5a5444', 1.6))
  const sun = new DirectionalLight('#fff3e0', 2.6)
  sun.position.set(400, 650, 350)
  scene.add(sun)
  const camera = new PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 5000)

  // With ?map= the live viewer's build of a map, and the fight around &at=x,z of it
  if (MAP) {
    const at = new URLSearchParams(location.search).get('at')?.split(',').map(Number) ?? [0, 0]
    const world = new Group()
    world.position.set(-at[0], 0, -at[1])
    scene.add(world)
    const loaded = await loadMapWorld(MAP, world, scene, sun, () => false)
    SEA = loaded.seaLevel
    world.updateMatrixWorld(true)
    heightAt = heightGrid(loaded.ground)
  }

  const geometry = new PlaneGeometry(1200, 1200, 300, 300)
  geometry.rotateX(-Math.PI / 2)
  const p = geometry.getAttribute('position')
  for (let i = 0; i < p.count; i++) p.setY(i, heightAt(p.getX(i), p.getZ(i)))
  geometry.computeVertexNormals()
  const ground = new Mesh(geometry, new MeshLambertMaterial({ color: '#77734f' }))
  scene.add(ground)
  const water = new Mesh(new PlaneGeometry(8000, 8000), new MeshPhongMaterial({ color: '#2f4d5e', transparent: true, opacity: 0.88, shininess: 40 }))
  water.rotation.x = -Math.PI / 2
  water.position.y = SEA
  water.renderOrder = -1
  scene.add(water)
  ground.visible = water.visible = !MAP

  let progress = [0, 0]
  const models: Models = await loadModels(renderer, (l, t) => (progress = [l, t]), new AbortController().signal)
  const effects = new Effects(scene, models)
  effects.setTerrain(heightAt, SEA)
  const replay = syntheticReplay(heightAt, SEA)
  effects.setTracks(replay)
  const hitboxes = await loadHitboxes('/viewer/models/heli-hitboxes.json')

  const helis = new Map<string, HeliModel>()
  const heli = (key: string, template: string) => {
    let h = helis.get(key)
    if (!h) {
      helis.set(key, (h = models.heli(template)))
      scene.add(h.group)
    }
    return h
  }
  const overlays = new Map<string, HitboxModel>()

  const look = (from: number[], at: number[], fov = 50) => {
    camera.position.fromArray(from)
    camera.fov = fov
    camera.updateProjectionMatrix()
    camera.lookAt(new Vector3().fromArray(at))
    camera.updateMatrixWorld()
  }

  const arena = {
    renderer,
    scene,
    camera,
    models,
    effects,
    replay,
    helis,
    look,
    progress: () => progress,
    heightAt,
    Vector3,
    Quaternion,
    ground,
    water,
    /** One helicopter alone in the air at the origin of the view */
    model(template: string, o: { health?: number; gun?: number[]; highlight?: string | null; seat?: number | null; rotor?: boolean; hitbox?: boolean; at?: number[]; dt?: number }) {
      for (const h of helis.values()) h.group.visible = false
      const h = heli(template, template)
      h.group.visible = true
      h.group.position.fromArray(o.at ?? [0, 40, 0])
      h.group.quaternion.identity()
      h.setHealth(o.health ?? 1)
      h.setGun(o.gun ? new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), new Vector3().fromArray(o.gun).normalize()) : null)
      h.setHighlight(o.highlight ?? null)
      h.setFirstPerson(o.seat ?? null)
      h.setRotor(o.rotor ?? true)
      for (let i = 0; i < 40; i++) h.update(o.dt ?? 0.016)
      for (const b of overlays.values()) b.hull.visible = b.parts.visible = false
      if (o.hitbox) {
        let b = overlays.get(template)
        if (!b) {
          overlays.set(template, (b = new HitboxModel(hitboxes.get(template)!, '#ff2020', '#20a0ff', 0.4)))
          scene.add(b.hull, b.parts)
        }
        b.hull.visible = b.parts.visible = true
        b.hull.position.copy(h.group.position)
        b.parts.position.copy(h.group.position)
      }
      return h
    },
    /** The whole scene at a tick, as the player would draw it */
    pose(tick: number) {
      for (const h of helis.values()) h.group.visible = false
      for (const v of replay.vehicles) {
        if (tick < v.ticks[0] || tick > v.ticks[v.ticks.length - 1]) continue
        const i = Math.min(v.ticks.length - 1, Math.max(0, Math.floor(tick - v.ticks[0])))
        const h = heli(`v${v.id}`, v.template)
        h.group.visible = true
        h.group.position.set(v.pos[i * 3], v.pos[i * 3 + 1], -v.pos[i * 3 + 2])
        h.group.rotation.set((-v.rot[i * 3 + 1] * Math.PI) / 180, (-v.rot[i * 3] * Math.PI) / 180, (v.rot[i * 3 + 2] * Math.PI) / 180, 'YXZ')
        h.setHealth(v.health[i])
        // The gun along the vehicle's last shot
        let n = replay.shots.ticks.length - 1
        while (n >= 0 && (replay.shots.root[n] !== v.id || replay.shots.ticks[n] > tick)) n--
        const { velocity } = replay.shots
        if (n >= 0) h.setGun(h.group.quaternion.clone().invert().multiply(new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), new Vector3(velocity[n * 3], velocity[n * 3 + 1], -velocity[n * 3 + 2]).normalize())))
        h.update(1 / 60)
      }
      effects.update(tick, camera)
    },
    render() {
      renderer.render(scene, camera)
    },
  }
  ;(window as unknown as { arena: typeof arena }).arena = arena
}

void main()
