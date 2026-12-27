import { BoxGeometry, DirectionalLight, Mesh, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { type Arena, loadArena } from '../src/replay/arena'

// The arena alone: npx vite, then /dev/arena.html (orbit with the mouse), or dev/arena-shoot.mjs for screenshots and
// measurements. ?map= another map, ?q=low the low quality, ?shadow=1 a box with a shadow map over the ground.

const params = new URLSearchParams(location.search)
const canvas = document.querySelector('canvas')!
const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(innerWidth, innerHeight, false)
renderer.info.autoReset = false
const scene = new Scene()
const camera = new PerspectiveCamera(60, innerWidth / innerHeight, 0.5, 30000)
const controls = new OrbitControls(camera, canvas)

/** For arena-shoot.mjs */
interface Harness {
  arena: Arena
  ms: number
  look(eye: [number, number, number], at: [number, number, number], fov?: number): void
  stats(): Promise<Record<string, number>>
  probe(): Record<string, unknown>
}

const started = performance.now()
const arena = await loadArena(params.get('map') ?? 'dalian_2_v_2', [], scene, renderer, () => {}, new AbortController().signal)
const ms = Math.round(performance.now() - started)
if (params.get('q') === 'low') arena.setQuality('low')
arena.setFog(params.get('fog') === 'thin' ? 'thin' : 'game')
if (params.has('shadow')) {
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  const box = new Mesh(new BoxGeometry(8, 3, 16), new MeshStandardMaterial({ color: '#66705a' }))
  box.position.set(-10, arena.heightAt(-10, 30) + 8, 30)
  box.castShadow = true
  const sun: DirectionalLight = arena.sun
  sun.castShadow = true
  sun.target.position.copy(box.position)
  sun.position.add(box.position)
  sun.shadow.mapSize.set(1024, 1024)
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 2000 })
  scene.add(box)
}

function frame(dt: number) {
  camera.updateMatrixWorld()
  arena.update(camera, dt, 0)
  renderer.info.reset()
  renderer.render(scene, camera)
}

const harness: Harness = {
  arena,
  ms,
  look(eye, at, fov = 60) {
    camera.fov = fov
    camera.updateProjectionMatrix()
    camera.position.set(...eye)
    controls.target.set(...at)
    controls.update()
    frame(1 / 60)
    frame(1 / 60)
  },
  async stats() {
    const gl = renderer.getContext()
    const pixel = new Uint8Array(4)
    const cpu: number[] = []
    const total: number[] = []
    for (let i = 0; i < 40; i++) {
      const a = performance.now()
      frame(1 / 60)
      cpu.push(performance.now() - a)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      total.push(performance.now() - a)
    }
    const median = (v: number[]) => Math.round(v.sort((a, b) => a - b)[v.length >> 1] * 100) / 100
    return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, cpuMs: median(cpu), frameMs: median(total) }
  },
  probe() {
    const debug = renderer.getContext().getExtension('WEBGL_debug_renderer_info')
    return { gpu: debug && renderer.getContext().getParameter(debug.UNMASKED_RENDERER_WEBGL), hasArena: arena.hasArena, ms, textures: renderer.info.memory.textures }
  },
}
Object.assign(window, { harness })

harness.look([-150, 200, -60], [-218, 153, -159])
if (!params.has('still')) {
  let last = performance.now()
  renderer.setAnimationLoop((now) => {
    controls.update()
    frame(Math.min((now - last) / 1000, 0.1))
    last = now
  })
}
