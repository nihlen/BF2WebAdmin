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
page.on('pageerror', (e) => console.log('pageerror', e.message))
await page.goto(`http://localhost:${process.env.PORT ?? 5317}/dev/effects.html`)
await page.waitForFunction(() => window.arena, null, { timeout: 12_000 })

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
  await shot('highlight', () => { arena.model('ahe_ah1z', { highlight: '#ff9d3c', at: [0, 13.5, 0] }); arena.look([30, 14, 20], [0, 13, 0], 30); arena.render() })
  await shot('highlight-air', () => { arena.model('ahe_z10', { highlight: '#4aa8ff' }); arena.look([-9, 43, -11], [0, 40, 0], 50); arena.render() })
  await shot('missile', () => { arena.model('ahe_z10', {}).group.visible = false; const m = arena.models.missile(); const r = arena.models.rocket(); m.position.set(0, 40, 0); r.position.set(0, 39.6, 0); arena.scene.add(m, r); arena.look([-1.6, 40.5, -1.2], [0, 39.85, 0], 45); arena.render(); arena.scene.remove(m, r) })
}
if (set === 'extra') await page.evaluate(fs.readFileSync(0, 'utf8'))
console.log('progress', await page.evaluate(() => arena.progress()))
await browser.close()
