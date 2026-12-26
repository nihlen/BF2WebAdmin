// Screenshots and measurements of the arena from fixed cameras, with the installed Chrome's GPU.
//
//   npx vite --port 5211 --strictPort                    (in another terminal)
//   node dev/arena-shoot.mjs --out ../../artifacts/arena [--only heli-us,mid-5] [--query 'q=low&shadow=1'] [--base http://localhost:5211]

import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const args = Object.fromEntries(process.argv.slice(2).reduce((p, a, i, all) => (a.startsWith('--') ? [...p, [a.slice(2), all[i + 1]]] : p), []))
const out = path.resolve(args.out ?? '../../artifacts/arena')
const only = args.only ? new Set(args.only.split(',')) : null
fs.mkdirSync(out, { recursive: true })

// three.js positions: x east, y up, z south. Heights above the ground are resolved in the page ('+5')
const shots = {
  'heli-us': [[285, '+9', 285], [250, '+2', 255]],
  'heli-us-low': [[262, '+1.8', 268], [235, '+1.5', 240]],
  'heli-ch': [[-190, '+12', -200], [-225, '+2', -150]],
  'heli-ch-low': [[-210, '+1.8', -172], [-222, '+2', -140]],
  'mid-5': [[0, '+5', 0], [-60, '+4', 60]],
  'mid-5b': [[30, '+5', -60], [120, '+10', 80]],
  'mid-50': [[60, '+50', 120], [-60, '+0', -40]],
  'mid-300': [[250, 450, 420], [-40, 150, -40]],
  'top': [[-20, 1100, 60], [-20, 150, 0]],
  carrier: [[640, 175, 40], [776, 158, -90]],
  'towards-sea': [[-100, 210, -40], [776, 150, -75]],
  shore: [[300, 147, 200], [340, 141, 120]],
  mountains: [[-100, 230, 100], [-900, 260, -500]],
  sun: [[100, 190, -50], [-50, 230, -300]],
  forest: [[-330, '+3', 120], [-390, '+6', 160]],
  // As the helicopters fly, 20 to 150 m up
  'fly-1': [[180, '+35', 180], [-60, '+15', -40]],
  'fly-2': [[-150, '+60', -190], [120, '+5', 60]],
  'fly-3': [[20, '+110', 260], [40, '+0', -60]],
  'fly-4': [[-200, '+25', 60], [60, '+20', -80]],
  'fly-5': [[330, '+90', -60], [0, '+0', 40]],
  // The box of ?shadow=1 and its shadow
  shadow: [[30, '+22', 20], [0, '+0', 45]],
  grass: [[-150, '+2.2', -30], [-180, '+0.5', -10]],
  // As a screenshot taken in the game from the northern cooling tower
  'game-tower': [[-70, 218.5, 120.6], [0.7, 174.2, 191.3], 62.6],
  tower: [[-150, '+25', 60], [60, '+30', 80]],
}

const browser = await chromium.launch({
  executablePath: args.chrome ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 1500)))
page.on('pageerror', (e) => console.log('page error', e.message))
await page.goto(`${args.base ?? 'http://localhost:5211'}/dev/arena.html?still=1&${args.query ?? ''}`)
await page.waitForFunction(() => 'harness' in window, null, { timeout: 60000 })
console.log(await page.evaluate(() => harness.probe()))
const table = {}
for (const [name, [eye, at, fov]] of Object.entries(shots)) {
  if (only && !only.has(name)) continue
  table[name] = await page.evaluate(
    async ([eye, at, fov]) => {
      const place = ([x, y, z]) => [x, typeof y === 'string' ? harness.arena.heightAt(x, z) + Number(y) : y, z]
      harness.look(place(eye), place(at), fov ?? 60)
      return harness.stats()
    },
    [eye, at, fov],
  )
  await page.screenshot({ path: path.join(out, `${name}.png`) })
}
console.table(table)
await browser.close()
