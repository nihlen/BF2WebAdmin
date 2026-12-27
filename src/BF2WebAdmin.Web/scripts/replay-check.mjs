// Uses the replay pages like a visitor, in the installed Chrome: the list, a file from this computer, every key, the
// timeline, a clip and a picture, the state in the URL, and what is left after leaving the player.
//
//   UI_FIXTURES=1 npx vite --port 5188 --strictPort        (in another terminal)
//   node scripts/replay-check.mjs --file match.bf2r --out <dir> [--base http://localhost:5188] [--only list,file,url,leak]

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values: args } = parseArgs({ options: { base: { type: 'string', default: 'http://localhost:5188' }, out: { type: 'string', default: 'replay-check' }, file: { type: 'string' }, only: { type: 'string', default: 'list,file,url,leak' } } })
fs.mkdirSync(args.out, { recursive: true })
const shot = (page, name) => page.screenshot({ path: path.join(args.out, `${name}.png`) })
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] })
let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`)
}
const open = async (viewport = { width: 1920, height: 1080 }) => {
  const page = await browser.newPage({ viewport, acceptDownloads: true })
  page.on('console', (m) => (m.type() === 'error' || (m.type() === 'warning' && !m.text().includes('X4122'))) && !page.url().endsWith('/nothing-here') && check('console', false, m.text().slice(0, 300)))
  page.on('pageerror', (e) => check('page error', false, e.stack?.slice(0, 500)))
  return page
}
const ready = (page) => page.waitForFunction(() => window.__replay?.hud.get().ready, null, { timeout: 25_000 })
const scene = (page, f, arg) => page.evaluate(`(${f})(window.__replay, ${JSON.stringify(arg ?? null)})`)

const parts = {
  async list() {
    const page = await open()
    await page.goto(`${args.base}/replays?mock`)
    await page.getByRole('button', { name: /^Delete/ }).first().waitFor()
    await shot(page, 'list')
    const all = await page.getByRole('link', { name: /^Play/ }).count()
    await page.getByLabel('Player').fill('zzz')
    await page.getByText('No replay matches the filters').waitFor()
    await page.getByLabel('Player').fill('')
    await page.waitForFunction((n) => document.querySelectorAll('a[aria-label^="Play"]').length === n, all)
    check('the list filters by player', true, `${all} replays`)
    await page.locator('button[aria-label^="Delete"]:not([disabled])').first().click()
    await page.getByRole('button', { name: 'Delete replay' }).waitFor()
    await shot(page, 'list-delete')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot(page, 'list-phone')
  },
  async file() {
    const page = await open()
    await page.goto(`${args.base}/replays?mock`)
    await page.locator('input[type=file]').setInputFiles(args.file)
    await ready(page)
    check('a file plays', page.url().endsWith('/replays/local'), page.url())
    const from = await scene(page, (r) => r.clock.tick)
    await page.waitForTimeout(1000)
    const played = (await scene(page, (r) => r.clock.tick)) - from
    check('it plays at normal speed', played > 20 && played < 45, `${played.toFixed(1)} ticks in about a second`)
    await page.keyboard.press('Space')
    // The timeline: click and drag
    const line = page.getByRole('slider', { name: /time/i }).first()
    const box = await line.boundingBox()
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2)
    await page.waitForTimeout(150)
    await shot(page, 'timeline-hover')
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    const share = await scene(page, (r) => (r.clock.tick - r.replay.startTick) / (r.replay.endTick - r.replay.startTick))
    check('dragging the timeline seeks', Math.abs(share - 0.6) < 0.02, share.toFixed(3))
    // Every key
    const camera = {}
    for (const [key, mode] of Object.entries({ KeyV: 'pov', Digit6: 'team', Digit5: 'follow', KeyB: 'cockpit', KeyC: 'chase', KeyO: 'orbit', KeyT: 'missile', KeyY: 'tv', KeyU: 'versus', KeyK: 'flyby', KeyI: 'top', KeyF: 'free', KeyG: 'auto' })) {
      await page.keyboard.press(key)
      await page.waitForTimeout(60)
      const now = await scene(page, (r) => r.cameraMode)
      if (now !== mode) camera[key] = now
    }
    check('camera keys', Object.keys(camera).length === 0, JSON.stringify(camera))
    const tick = () => scene(page, (r) => Math.round(r.clock.tick))
    // From a whole tick: playing stops between two
    await page.keyboard.press('Period')
    const a = await tick()
    await page.keyboard.press('Period')
    const b = await tick()
    await page.keyboard.press('Comma')
    check('single ticks', b === a + 1 && (await tick()) === a, `${a} ${b}`)
    for (const key of ['BracketLeft', 'BracketRight', 'KeyP', 'KeyN', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Digit0', 'KeyR', 'KeyX', 'KeyX', 'KeyM', 'KeyH', 'Escape', 'KeyJ', 'Escape', 'Shift+Slash', 'Escape', 'KeyZ', 'KeyZ', 'Digit1', 'Digit2', 'Digit3', 'Digit4']) {
      await page.keyboard.press(key)
      await page.waitForTimeout(40)
    }
    check('player keys', (await scene(page, (r) => r.playerId === r.match.crews[1].members[1].ids[0].id)) === true)
    // Fly
    await page.keyboard.press('KeyF')
    const at = await scene(page, (r) => r.camera.position.toArray())
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(400)
    await page.keyboard.up('KeyW')
    const to = await scene(page, (r) => r.camera.position.toArray())
    check('the free camera flies', Math.hypot(...at.map((x, i) => x - to[i])) > 5)
    await page.mouse.move(900, 400)
    await page.mouse.wheel(0, -300)
    check('the wheel sets its speed', (await scene(page, (r) => r.spectator.speed)) > 61)
    // A picture and a clip of a two-second loop
    await page.keyboard.press('KeyG')
    const picture = page.waitForEvent('download')
    await page.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Save a picture' }).click()
    await (await picture).saveAs(path.join(args.out, 'picture.png'))
    await scene(page, (r) => { const k = r.match.kills[0].t; r.clock.loop = { from: k - 45, to: k + 15 }; r.clock.seek(k - 45); r.clock.play() })
    await page.waitForTimeout(200)
    // The controls hide when the mouse rests
    await page.mouse.move(700, 480)
    const clip = page.waitForEvent('download', { timeout: 15_000 })
    await page.getByRole('button', { name: 'Save the A-B loop as a video' }).click()
    const video = await clip
    await video.saveAs(path.join(args.out, 'clip.webm'))
    // At 8x the loop is over within a frame or two: the clip is still one time through it
    await scene(page, (r) => { const k = r.match.kills[0].t; r.clock.setSpeed(8); r.clock.loop = { from: k - 400, to: k + 80 }; r.clock.seek(k - 400); r.clock.play(); window.__loops = 0; r.onClock.add((e) => e === 'loop' && window.__loops++) })
    const fast = page.waitForEvent('download', { timeout: 15_000 })
    await page.evaluate(() => (window.__loops = 0))
    await page.mouse.move(700, 500)
    await page.getByRole('button', { name: 'Save the A-B loop as a video' }).click()
    await fast
    const loops = await page.evaluate(() => window.__loops)
    check('a clip at 8x is one loop', loops <= 1, `${loops} loops`)
    check('the loop is saved as a video', fs.statSync(path.join(args.out, 'clip.webm')).size > 100_000, `${video.suggestedFilename()}, ${fs.statSync(path.join(args.out, 'clip.webm')).size} bytes`)
  },
  async url() {
    const page = await open({ width: 1366, height: 768 })
    await page.goto(`${args.base}/replays/mock?t=50&cam=chase&player=3`)
    await ready(page)
    const state = await scene(page, (r) => ({ t: (r.clock.tick - r.replay.startTick) / 30, cam: r.cameraMode, player: r.playerId }))
    check('the URL is restored', state.t >= 50 && state.t < 54 && state.cam === 'chase' && state.player === 3, JSON.stringify(state))
    await page.keyboard.press('Space')
    await page.waitForTimeout(600)
    check('the URL follows a pause', /tick=1[56]\d\d(\.\d+)?&player=3&cam=chase&paused=1/.test(page.url()), page.url())
    // A link to a hit: the very tick, standing still, with both boxes of the target
    const hit = await scene(page, (r) => { const l = r.match.launches.find((x) => x.outcome === 'kill'); r.inspectLaunch(l.index); return { index: l.index, tick: l.impact } })
    await page.waitForURL(/shot=/)
    const link = page.url()
    await page.goto('about:blank')
    await page.goto(link)
    await ready(page)
    await page.waitForTimeout(400)
    const opened = await scene(page, (r) => ({ camera: r.cameraMode, index: r.selectedLaunch?.index, tick: r.clock.tick, playing: r.clock.playing, boxes: r.analysis.targets.filter((t) => t.testedGhost.visible && t.currentGhost.visible).length, hull: r.selectedLaunch?.closest?.hull, tested: r.selectedLaunch?.closest?.tested }))
    check('a link to a hit opens at it, paused', opened.camera === 'impact' && opened.index === hit.index && opened.tick === hit.tick && !opened.playing && opened.boxes === 1 && opened.hull && opened.tested === 0, `${link} ${JSON.stringify(opened)}`)
    await shot(page, 'link-to-hit')
    await page.goto(`${args.base}/replays/nothing-here`)
    await page.getByText('This replay could not be opened').waitFor({ timeout: 10_000 }).then(() => check('a missing replay says so', true), () => check('a missing replay says so', false))
    await shot(page, 'missing')
  },
  async leak() {
    const page = await open({ width: 1366, height: 768 })
    await page.goto(`${args.base}/replays?mock`)
    const heap = []
    for (let i = 0; i < 8; i++) {
      await page.getByRole('link', { name: /^Play/ }).first().click()
      await ready(page)
      await page.waitForTimeout(300)
      await page.evaluate(() => { (window.__old ??= []).push(new WeakRef(window.__replay)); window.__info = window.__replay.info })
      await page.getByRole('button', { name: 'Back to the replays' }).click()
      await page.getByRole('link', { name: /^Play/ }).first().waitFor()
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('HeapProfiler.collectGarbage')
      heap.push(await page.evaluate(() => ({ mb: Math.round(performance.memory.usedJSHeapSize / 1e6), geometries: window.__info.memory.geometries, textures: window.__info.memory.textures, canvases: document.querySelectorAll('canvas').length, scenes: window.__old.filter((s) => s.deref()).length })))
    }
    check('nothing is left after leaving', heap[7].scenes <= 2 && heap[7].mb - heap[3].mb < 15, heap.map((h) => `${h.mb} MB, ${h.scenes} scenes, ${h.geometries} geometries`).join('; '))
  },
}
await Promise.all(args.only.split(',').map((name) => parts[name]().catch((e) => check(name, false, e.message.slice(0, 400)))))
await browser.close()
console.log(failed ? `${failed} failed` : 'all ok')
process.exitCode = failed ? 1 : 0
