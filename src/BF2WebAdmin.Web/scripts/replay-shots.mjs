// Screenshots and checks of the replay player (src/pages/replay.tsx) in the installed Chrome.
//
//   UI_FIXTURES=1 npx vite --port 5188 --strictPort        (in another terminal)
//   node scripts/replay-shots.mjs --out <dir> [--base http://localhost:5188] [--file match.bf2r] [--only name,name] [--perf]
//
// Without --file it plays the made-up match (/replays/mock). Each shot sets the player up through window.__replay (the
// scene, in development only) or by keys, and prints the console's errors.

import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1] === undefined || all[i + 1].startsWith('--') ? 'true' : all[i + 1]]] : pairs), []),
)
const base = args.base ?? 'http://localhost:5188'
const out = path.resolve(args.out ?? 'replay-shots')
const only = args.only?.split(',')
fs.mkdirSync(out, { recursive: true })

const sizes = { desktop: { width: 1920, height: 1080 }, laptop: { width: 1366, height: 768 }, phone: { width: 390, height: 844 }, phoneWide: { width: 844, height: 390 } }

/** at: a tick from the match's data. Runs in the page with the scene */
const shots = [
  { name: 'director', run: (r) => r.clock.seek(r.match.rounds[0].start + 200) },
  { name: 'pov', run: (r) => { const l = r.match.launches.find((x) => x.kind === 'tv'); r.setCamera('pov', l.owner); r.clock.seek(l.start - 20) } },
  { name: 'tv-missile', run: (r) => { const l = r.match.launches.find((x) => x.outcome === 'kill'); r.setCamera('pov', l.owner); r.clock.seek((l.start + l.end) / 2 + 8) } },
  { name: 'team', run: (r) => { const l = r.match.launches.find((x) => x.kind === 'tv'); r.setCamera('team', l.owner); r.clock.seek(l.start - 20) } },
  { name: 'team-missile', run: (r) => { const l = r.match.launches.find((x) => x.outcome === 'kill'); r.setCamera('team', l.owner); r.clock.seek((l.start + l.end) / 2 + 8) } },
  { name: 'cockpit-pilot', run: (r) => { r.setCamera('cockpit', r.match.crews[0].members[0].ids[0].id); r.clock.seek(r.match.rounds[0].start + 330) } },
  { name: 'chase', run: (r) => { r.setCamera('chase', r.match.crews[0].members[0].ids[0].id); r.clock.seek(r.match.rounds[0].start + 400) } },
  { name: 'versus', run: (r) => { r.setCamera('versus'); r.clock.seek(r.match.rounds[0].start + 500) } },
  { name: 'missile', run: (r) => { const l = r.match.launches.find((x) => x.outcome === 'kill'); r.setCamera('missile', l.owner); r.clock.seek(l.end - 25) } },
  { name: 'top', run: (r) => { r.setCamera('top'); r.clock.seek(r.match.rounds[0].start + 600) } },
  { name: 'flyby', run: (r) => { r.setCamera('flyby', r.match.crews[1].members[0].ids[0].id); r.clock.seek(r.match.rounds[0].start + 380) } },
  { name: 'kill', run: (r) => r.clock.seek(r.match.kills[0].t + 22) },
  { name: 'analysis-hit', keys: ['KeyM'], run: (r) => r.inspectLaunch(r.match.launches.find((x) => x.outcome === 'kill').index) },
  { name: 'analysis-miss', keys: ['KeyM'], run: (r) => r.inspectLaunch(r.match.launches.filter((x) => x.kind === 'tv' && x.outcome !== 'kill' && x.closest && x.closest.tick > x.start + 5).sort((a, b) => a.closest.tested - b.closest.tested)[0].index) },
  { name: 'stats', keys: ['KeyJ'], run: (r) => r.clock.seek(r.match.rounds.at(-1).end) },
  { name: 'view', click: 'What the view shows', run: (r) => { r.setCamera('orbit', r.match.crews[1].members[0].ids[0].id); r.clock.seek(r.match.rounds[1].start + 300) } },
  { name: 'help', keys: ['Shift+Slash'], run: (r) => r.clock.seek(r.match.rounds[1].start + 300) },
  { name: 'round-end', run: (r) => r.clock.seek(r.match.rounds[0].end + 20) },
  { name: 'laptop', size: 'laptop', run: (r) => { r.setCamera('versus'); r.clock.seek(r.match.rounds[1].start + 260) } },
  { name: 'phone', size: 'phone', run: (r) => { r.setCamera('chase', r.match.crews[0].members[0].ids[0].id); r.clock.seek(r.match.rounds[1].start + 260) } },
  { name: 'phone-team', size: 'phone', run: (r) => { r.setCamera('team', r.match.crews[0].members[0].ids[0].id); r.clock.seek(r.match.rounds[1].start + 260) } },
  { name: 'phone-wide', size: 'phoneWide', run: (r) => { r.setCamera('versus'); r.clock.seek(r.match.rounds[1].start + 260) } },
]

const browser = await chromium.launch({ executablePath: args.chrome ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] })
let problems = 0
const open = async (size) => {
  const page = await browser.newPage({ viewport: sizes[size], hasTouch: size.startsWith('phone') })
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return
    problems++
    console.log(`[${m.type()}] ${m.text().slice(0, 400)}`)
  })
  page.on('requestfailed', (q) => console.log(`[failed] ${q.url().slice(0, 200)} ${q.failure()?.errorText}`))
  page.on('pageerror', (e) => {
    problems++
    console.log(`[pageerror] ${e.stack?.slice(0, 600)}`)
  })
  if (args.file) {
    // The player asks for the list's entry first: a recording that has ended
    await page.route('**/api/replays/file', (route) => route.fulfill({ json: { endedAt: new Date().toISOString() } }))
    await page.route('**/api/replays/file/file', (route) => route.fulfill({ body: fs.readFileSync(args.file), contentType: 'application/octet-stream' }))
  }
  const started = Date.now()
  await page.goto(`${base}/replays/${args.file ? 'file' : 'mock'}`)
  await page.waitForFunction(() => window.__replay?.hud.get().ready, null, { timeout: 60_000 })
  console.log(`${size}: ready after ${Date.now() - started} ms`)
  return page
}

const pages = {}
for (const shot of shots) {
  if (only && !only.includes(shot.name)) continue
  const size = shot.size ?? 'desktop'
  const page = (pages[size] ??= await open(size))
  await page.evaluate(() => { window.__replay.selectLaunch(null); window.__replay.setCamera('auto', -1); window.__replay.clock.pause() })
  try {
    await page.evaluate(`(${shot.run})(window.__replay)`)
    for (const key of shot.keys ?? []) await page.keyboard.press(key)
    if (shot.click) await page.getByRole('button', { name: shot.click }).click()
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(out, `${shot.name}.png`) })
    for (const key of shot.keys ?? []) await page.keyboard.press(key)
    if (shot.click) await page.getByRole('button', { name: shot.click }).click()
  } catch (e) {
    problems++
    console.log(`${shot.name}: ${String(e).split('\n')[0]}`)
  }
}

if (args.perf) {
  const page = (pages.desktop ??= await open('desktop'))
  for (const mode of ['auto', 'chase', 'versus', 'top', 'pov', 'team']) {
    const result = await page.evaluate(async (camera) => {
      const r = window.__replay
      r.selectLaunch(null)
      r.setCamera(camera, r.match.crews[0].members[0].ids[0].id)
      r.clock.seek(r.match.rounds[0].start + 100)
      r.clock.play()
      const frames = []
      let last = performance.now()
      await new Promise((resolve) => {
        const end = last + 5000
        const step = (now) => {
          frames.push(now - last)
          last = now
          if (now > end) resolve()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      })
      frames.sort((a, b) => a - b)
      const info = r.info
      return { mean: frames.reduce((a, b) => a + b, 0) / frames.length, p95: frames[Math.floor(frames.length * 0.95)], worst: frames.at(-1), calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures }
    }, mode)
    console.log(mode, JSON.stringify(result, (_, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)))
  }
}
console.log(problems ? `${problems} problems` : 'no console errors')
await browser.close()
