import { Raycaster, Scene, Vector3, WebGLRenderer } from 'three'
import { type Arena, loadArena } from '../src/replay/arena'

/** Runs in the page of arena-check.mjs */
export async function check({ arena }: { arena: Arena }) {
  const failures: string[] = []
  const expect = (ok: boolean, what: string) => ok || failures.push(what)
  const ray = new Raycaster()
  const down = new Vector3(0, -1, 0)
  let worst = 0
  let hits = 0
  for (let i = 0; i < 400; i++) {
    const x = ((i * 137.5) % 1000) - 500
    const z = ((i * 71.3) % 1000) - 500
    ray.set(new Vector3(x, 900, z), down)
    const hit = ray.intersectObjects(arena.ground, false)[0]
    if (!hit) {
      failures.push(`no ground under ${x}, ${z}`)
      break
    }
    const height = arena.heightAt(x, z)
    if (height > arena.seaLevel) {
      worst = Math.max(worst, Math.abs(hit.point.y - height))
      hits++
    }
  }
  expect(worst < 0.1, `the raycast and heightAt differ by ${worst} m`)
  // The carrier's deck, from above
  ray.set(new Vector3(776, 400, -90), down)
  const started = performance.now()
  const deck = ray.intersectObjects(arena.objects, false)[0]
  const objectRayMs = performance.now() - started
  expect(!!deck && deck.point.y > arena.seaLevel + 5, 'no carrier under the ray')

  const renderer = new WebGLRenderer()
  const scene = new Scene()
  const again = await loadArena('dalian_2_v_2', [], scene, renderer, () => {}, new AbortController().signal)
  again.dispose()
  expect(scene.children.length === 0 && scene.fog === null, 'dispose leaves something in the scene')
  const abort = new AbortController()
  const loading = loadArena('dalian_2_v_2', [], scene, renderer, () => {}, abort.signal)
  abort.abort()
  const outcome = await loading.then(() => 'loaded', (e: Error) => e.name)
  expect(outcome === 'AbortError', `an abort ends in ${outcome}`)
  const missing = await loadArena('no_arena', [], scene, renderer, () => {}, new AbortController().signal).then(
    (a) => ({ hasArena: a.hasArena, ground: a.ground.length }), (e: Error) => String(e))
  // The live viewer's map under a name it has
  const real = window.fetch
  window.fetch = (input, init) => (String(input).includes('/arena/') ? Promise.resolve(new Response('', { status: 404 })) : real(input, init))
  const fallback = await loadArena('dalian_2_v_2', [], scene, renderer, () => {}, new AbortController().signal)
  window.fetch = real
  expect(!fallback.hasArena && fallback.ground.length > 0, 'no fallback to the live map')
  const difference = Math.abs(fallback.heightAt(60, 120) - arena.heightAt(60, 120))
  expect(difference < 1, `the live map's ground is ${difference} m off`)
  fallback.dispose()
  renderer.dispose()
  return { failures, hits, worst, deck: deck?.point.y, objectRayMs, missing, difference }
}
