// Screenshots of the replay viewer's models and effects, from the harness (effects.html):
//   UI_FIXTURES=1 PORT=5317 npx vite          (in another terminal)
//   node dev/effects-shoot.mjs <out folder> models|effects|perf [name filter]
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const [out, set, filter = ''] = process.argv.slice(2)
fs.mkdirSync(out, { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().includes('X4122') && console.log(m.type(), m.text().slice(0, 600)))
if (process.env.VERBOSE) page.on('console', (m) => m.type() === 'log' && console.log(m.text()))
page.on('pageerror', (e) => console.log('pageerror', e.message))
await page.goto(`http://localhost:${process.env.PORT ?? 5317}/dev/effects.html${process.env.QUERY ?? ''}`)
await page.waitForFunction(() => window.arena, null, { timeout: 25_000 })

const shot = async (name, fn, arg) => {
  if (!name.includes(filter)) return
  await page.evaluate(fn, arg)
  await page.screenshot({ path: path.join(out, `${name}.png`) })
}

if (set === 'models') {
  const views = {
    front: [[-9, 43, -11], [0, 40, -1.5], 42],
    side: [[-15, 40.5, 0], [0, 40, 2], 50],
    rear: [[9, 44, 14], [0, 40, 1.5], 50],
    nose: [[-3.2, 40.3, -8], [0, 39.7, -3.2], 45],
    engine: [[-5, 42.5, 4.5], [0, 40.6, 0.5], 45],
  }
  for (const h of ['ahe_ah1z', 'ahe_z10', 'ahe_havoc']) {
    if (h === 'ahe_havoc') {
      await page.evaluate(() => arena.model('ahe_havoc', {}))
      await page.waitForTimeout(1500)
    }
    for (const [v, look] of Object.entries(views))
      await shot(`${h}-${v}`, ([h, look, v]) => { arena.effects.group.visible = false; arena.model(h, { dt: v === 'side' ? 0 : 0.016 }); arena.look(...look); arena.render() }, [h, look, v])
    if (h !== 'ahe_havoc') // the live viewer's hitboxes have only the two others
    await shot(`${h}-hitbox-side`, ([h]) => { arena.model(h, { hitbox: true, dt: 0 }); arena.look([-17, 40.5, 1.5], [0, 40, 1.5], 50); arena.render() }, [h])
    if (h !== 'ahe_havoc') await shot(`${h}-hitbox-top`, ([h]) => { arena.model(h, { hitbox: true, dt: 0 }); arena.look([0.01, 58, 1.5], [0, 40, 1.5], 50); arena.render() }, [h])
    await shot(`${h}-gun`, ([h]) => { arena.model(h, { gun: [0.7, -0.4, -0.6] }); arena.look([3.2, 39.4, -9.5], [0, 39.3, -4], 45); arena.render() }, [h])
    await shot(`${h}-hurt`, ([h]) => { arena.model(h, { health: 0.2 }); arena.look([-9, 43, 9], [0, 40, 1.5], 50); arena.render() }, [h])
    await shot(`${h}-wreck`, ([h]) => { arena.model(h, { health: 0 }); arena.look([-9, 43, -9], [0, 40, 1.5], 50); arena.render() }, [h])
    await shot(`${h}-cockpit0`, ([h]) => { arena.model(h, { seat: 0 }); const s = { ahe_ah1z: [0, 0.827, -2.22], ahe_z10: [0, 1.1, -1.6], ahe_havoc: [0, 0.85, -1.8] }[h]; arena.look([s[0], 40 + s[1], s[2]], [0, 40.4, -10], 65); arena.render() }, [h])
  }
  for (const h of ['ahe_ah1z', 'ahe_z10', 'ahe_havoc'])
    for (const [side, x] of [['left', -1], ['right', 1]])
      await shot(`${h}-crew-${side}`, ([h, x]) => { arena.effects.group.visible = false; arena.model(h, { dt: 0 }); arena.look([x * 3.6, 41.6, -5.6], [0, 40.5, -2.4], 40); arena.render() }, [h, x])
  await shot('highlight', () => { arena.model('ahe_ah1z', { highlight: '#ff9d3c', at: [0, arena.heightAt(0, 0) + 1, 0] }); arena.look([90, arena.heightAt(90, 60) + 3, 60], [0, arena.heightAt(0, 0) + 3, 0], 14); arena.render() })
  await shot('highlight-air', () => { arena.model('ahe_z10', { highlight: '#4aa8ff' }); arena.look([-9, 43, -11], [0, 40, 0], 50); arena.render() })
  await shot('missile', () => { arena.model('ahe_z10', {}).group.visible = false; const m = arena.models.missile(); const r = arena.models.rocket(); m.position.set(0, 40, 0); r.position.set(0, 39.6, 0); arena.scene.add(m, r); arena.look([-1.6, 40.5, -1.2], [0, 39.85, 0], 45); arena.render(); arena.scene.remove(m, r) })
}
if (set === 'effects') {
  const T0 = 1000
  const at = (name, tick, from, to, fov = 55) =>
    shot(name, ([tick, from, to, fov]) => { arena.effects.group.visible = true; arena.look(from, to, fov); arena.pose(tick); arena.render(); console.log(arena.effects.count) }, [T0 + tick, from, to, fov])
  // The camera beside something that moves: a vehicle or a flight, in BF2 coordinates
  const beside = async (name, tick, what, off, fov = 55) => {
    const p = await page.evaluate(([what, tick]) => {
      const r = arena.replay
      const t = what[0] === 'v' ? r.vehicles[+what.slice(1)] : r.projectiles[+what.slice(1)]
      const i = Math.min(t.ticks.length - 1, Math.max(0, Math.floor(tick - t.ticks[0])))
      return [t.pos[i * 3], t.pos[i * 3 + 1], -t.pos[i * 3 + 2]]
    }, [what, T0 + tick])
    await at(name, tick, p.map((c, j) => c + off[j]), p, fov)
  }
  const impact = await page.evaluate(() => arena.replay.events.filter((e) => e.k === 'impact' || e.k === 'destroyed').map((e) => ({ t: e.t - 1000, k: e.k, p: [e.p[0], e.p[1], -e.p[2]], template: e.template, hit: e.hit })))
  const missileGround = impact.find((e) => e.template.includes('hellfire') && e.p[0] > 0 && !e.hit)
  const missileWater = impact.find((e) => e.template.includes('hellfire') && e.p[0] < -150)
  const dead = impact.find((e) => e.k === 'destroyed')
  await beside('gun-side', 45.4, 'v0', [-12, 3, 10])
  await beside('gun-muzzle', 45.4, 'v0', [-4, 0, -9])
  await beside('gun-wide', 46.4, 'v0', [-45, 25, 45])
  await beside('missile-near', 74.5, 'p0', [-4, 1.2, 3.5])
  await beside('missile-mid', 76.5, 'p0', [-9, 4, 14])
  await beside('missile-far', 82.5, 'p0', [-25, 12, 40])
  await beside('rockets', 190.3, 'v2', [18, 9, 26])
  await at('impacts-gun', 88.4, [20, 22, 40], [0, 6, 0])
  for (const a of [1, 4, 9, 18, 40, 80]) await at(`explosion-ground-${String(a).padStart(2, '0')}`, missileGround.t + a, missileGround.p.map((c, j) => c + [14, 7, 14][j]), missileGround.p.map((c, j) => c + [0, 3, 0][j]))
  for (const a of [2, 10, 22, 45]) await at(`explosion-water-${String(a).padStart(2, '0')}`, missileWater.t + a, missileWater.p.map((c, j) => c + [14, 6, 14][j]), missileWater.p.map((c, j) => c + [0, 3, 0][j]))
  for (const a of [1, 5, 12, 25, 50, 110]) await at(`destroyed-${String(a).padStart(3, '0')}`, dead.t + a, dead.p.map((c, j) => c + [24, 5, 24][j]), dead.p.map((c, j) => c + [0, -a * 0.08, 0][j]))
  await beside('smoke-light', 300.5, 'v2', [16, 6, 16])
  await beside('smoke-heavy', 450.5, 'v2', [16, 6, 16])
  await beside('smoke-fire', 590.5, 'v2', [16, 6, 16])
  await beside('wash-water', 760.5, 'v3', [16, 8, 16])
}
if (set === 'perf') {
  if (process.env.COMPILE)
    console.log('compile', await page.evaluate(async () => { const a = performance.now(); arena.pose(1180); await arena.renderer.compileAsync(arena.scene, arena.camera); return Math.round(performance.now() - a) }), 'ms')
  // Every effect at the busiest moments, drawn as fast as it goes; the GPU is waited for with readPixels
  const r = await page.evaluate(async () => {
    const gl = arena.renderer.getContext()
    const px = new Uint8Array(4)
    const out = []
    for (const start of [1180, 1420, 1620, 1810]) {
      arena.look([70, 45, 70], [0, 20, 0], 60)
      let cpu = 0, most = 0, sprites = 0, worst = 0
      const frames = 120
      const t0 = performance.now()
      for (let i = 0; i < frames; i++) {
        const a = performance.now()
        arena.effects.update(start + i * 0.5, arena.camera)
        const b = performance.now()
        cpu += b - a
        most = Math.max(most, b - a)
        arena.pose(start + i * 0.5)
        arena.render()
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
        worst = Math.max(worst, performance.now() - a)
        sprites = Math.max(sprites, arena.effects.count)
      }
      out.push({ start, frameMs: ((performance.now() - t0) / frames).toFixed(2), worstMs: worst.toFixed(1), updateMs: (cpu / frames).toFixed(2), updateMostMs: most.toFixed(2), sprites, calls: arena.renderer.info.render.calls, triangles: arena.renderer.info.render.triangles })
    }
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return { gpu: gl.getParameter(info.UNMASKED_RENDERER_WEBGL), out }
  })
  console.log(r.gpu)
  console.table(r.out)
}
if (set === 'scrub') {
  // The same tick must give the same picture however it is reached: from before, from after, and again
  const hash = (path) => page.evaluate(async (path) => {
    for (const t of path) arena.effects.update(t, arena.camera)
    const b = arena.effects.sprites.buffer.array.slice(0, arena.effects.count * 24)
    return [...new Uint8Array(await crypto.subtle.digest('SHA-1', b))].map((v) => v.toString(16)).join('')
  }, path)
  await page.evaluate(() => arena.look([70, 45, 70], [0, 20, 0], 60))
  let bad = 0
  for (const t of [1090.4, 1200.25, 1450.7, 1622.1, 1700, 1820.9]) {
    const a = await hash([1000, t])
    const b = await hash([2190, 1900, t + 30, t + 0.1, t])
    if (a !== b) bad++
  }
  console.log(bad ? `${bad} ticks differ` : 'scrubbing: 6 of 6 ticks are the same from both sides')
}
if (set === 'extra') await page.evaluate(fs.readFileSync(0, 'utf8'))
console.log('progress', await page.evaluate(() => arena.progress()))
await browser.close()
