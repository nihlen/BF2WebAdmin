// The harness of the replay viewer's models and effects: a small world with synthetic tracks, driven by
// effects-shoot.mjs through window.arena. Only the dev server serves it; it is not in a build.
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  FogExp2,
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
} from 'three'
import { Effects } from '../src/replay/effects'
import { loadModels, type HeliModel, type Models } from '../src/replay/helis'
import { HitboxModel, loadHitboxes } from '../src/viewer/hitboxes'
import { syntheticReplay } from './effects-tracks'

const heightAt = (x: number, z: number) => 6 * Math.sin(x * 0.021) * Math.cos(z * 0.017) + 1.2 * Math.sin(x * 0.11 + z * 0.07) + (x < -120 ? (x + 120) * 0.15 : 0) + 6
const SEA = 0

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
