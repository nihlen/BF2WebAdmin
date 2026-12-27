// Plays a whole replay fast and prints the memory as it goes: node scripts/replay-soak.mjs --file match.bf2r [--speed 8] [--base http://localhost:5188]
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values: args } = parseArgs({ options: { base: { type: 'string', default: 'http://localhost:5188' }, file: { type: 'string' }, speed: { type: 'string', default: '8' } } })
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] })
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
page.on('console', (m) => m.type() === 'error' && console.log(`[error] ${m.text().slice(0, 300)}`))
page.on('pageerror', (e) => console.log(`[pageerror] ${e.stack?.slice(0, 500)}`))
// The player asks for the list's entry first: a recording that has ended
await page.route('**/api/replays/file', (route) => route.fulfill({ json: { endedAt: new Date().toISOString() } }))
await page.route('**/api/replays/file/file', (route) => route.fulfill({ body: fs.readFileSync(args.file) }))
await page.goto(`${args.base}/replays/file`)
await page.waitForFunction(() => window.__replay?.hud.get().ready, null, { timeout: 25_000 })
await page.evaluate((speed) => { const r = window.__replay; r.clock.seek(r.replay.startTick); r.clock.setSpeed(speed); r.clock.play() }, Number(args.speed))
const cdp = await page.context().newCDPSession(page)
for (;;) {
  await cdp.send('HeapProfiler.collectGarbage')
  const now = await page.evaluate(() => {
    const r = window.__replay
    return { at: `${Math.round((r.clock.tick - r.replay.startTick) / 30)} s of ${Math.round((r.replay.endTick - r.replay.startTick) / 30)}`, round: r.hud.get().round + 1, heapMb: Math.round(performance.memory.usedJSHeapSize / 1e6), geometries: r.info.memory.geometries, textures: r.info.memory.textures, frameMs: Math.round(r.averageFrameMs * 10) / 10, elements: document.querySelectorAll('*').length, playing: r.clock.playing }
  })
  console.log(JSON.stringify(now))
  if (!now.playing) break
  await page.waitForTimeout(8000)
}
// Seeks across the whole match, each to its next frame
const seeks = await page.evaluate(async () => {
  const r = window.__replay
  const times = []
  for (let i = 0; i < 30; i++) {
    const start = performance.now()
    r.clock.seek(r.replay.startTick + ((i * 7) % 30) / 30 * (r.replay.endTick - r.replay.startTick))
    await new Promise((resolve) => { const f = () => { r.onFrame.delete(f); resolve() }; r.onFrame.add(f) })
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  return { median: times[15], worst: times[29] }
})
console.log('seek to picture, ms', JSON.stringify(seeks))
await browser.close()
