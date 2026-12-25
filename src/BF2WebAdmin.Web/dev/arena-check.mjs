// Checks what screenshots do not show: raycasts against heightAt, dispose, an abort, and a map without an arena.
//
//   npx vite --port 5211 --strictPort      (in another terminal)
//   node dev/arena-check.mjs [--base http://localhost:5211]

import { chromium } from 'playwright-core'

const at = process.argv.indexOf('--base')
const base = at > 0 ? process.argv[at + 1] : 'http://localhost:5211'
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 600)))
page.on('pageerror', (e) => console.log('page error', e.message))
// The arena's files are made to look absent for this map name, as the server answers for an unknown path
await page.route('**/arena/no_arena/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }))
await page.goto(`${base}/dev/arena.html?still=1`)
await page.waitForFunction(() => 'harness' in window, null, { timeout: 60000 })
const result = await page.evaluate(async () => {
  const { check } = await import('/dev/arena-check.ts')
  return check(harness)
})
console.log(result)
await browser.close()
process.exitCode = result.failures.length ? 1 : 0
