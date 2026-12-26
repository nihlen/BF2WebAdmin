// What a .bf2r file holds and where its bytes go: node scripts/replay-info.ts <file> (docs/replays.md)
import fs from 'node:fs'
import { decodeReplay } from '../src/replay/format.ts'

const bytes = new Uint8Array(fs.readFileSync(process.argv[2]))
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const sizes: Record<string, number> = {}
for (let at = 8; at + 12 <= bytes.length; ) {
  const type = String.fromCharCode(...bytes.subarray(at, at + 4))
  const length = view.getUint32(at + 4, true)
  if (!/^[A-Z]{4}$/.test(type)) break
  sizes[type] = (sizes[type] ?? 0) + 12 + length
  at += 12 + length
}
const started = performance.now()
const r = await decodeReplay(bytes)
const minutes = (r.endTick - r.startTick) / 30 / 60
console.log(`${r.head.map} ${r.head.startedAt} ${r.head.trigger}: ${minutes.toFixed(1)} min, ${bytes.length} bytes, ${(bytes.length / 1024 / minutes).toFixed(1)} KB/min`)
console.log(`chunks ${JSON.stringify(sizes)}, decoded in ${(performance.now() - started).toFixed(0)} ms`)
console.log(`rounds ${r.rounds.map((x) => `${x.number}:${x.winner}${x.endTick ? `(${((x.endTick - x.startTick) / 30).toFixed(0)}s)` : '(open)'}`).join(' ')}`)
console.log(`players ${r.players.map((p) => p.name).join(', ')}`)
console.log(`vehicles ${r.vehicles.map((v) => `${v.id} ${v.template} ${v.ticks.length}`).join(', ')}`)
console.log(`projectiles ${r.projectiles.length}, shots ${r.shots.ticks.length}, missiles ${r.missiles.map((m) => `${m.outcome}/${m.length}/${m.targets.length}`).join(' ')}`)
console.log(`shots by weapon ${JSON.stringify(Object.fromEntries([...new Set(r.shots.weapon)].map((w) => [r.strings[w], r.shots.weapon.filter((x) => x === w).length])))}`)
console.log(`TV aims ${r.tvAims.reduce((n, a) => n + a.ticks.length, 0)} of ${r.tvAims.length} gunners`)
const kinds: Record<string, number> = {}
for (const e of r.events) kinds[e.k] = (kinds[e.k] ?? 0) + 1
console.log(`events ${JSON.stringify(kinds)}`)
// The dropped frames: the module sends the latest state only when the link is behind
for (const p of r.playerTracks) {
  let missing = 0
  for (let i = 1; i < p.ticks.length; i++) missing += p.ticks[i] - p.ticks[i - 1] - 1
  console.log(`player ${p.id}: ${p.ticks.length} samples, ${missing} ticks missing, lag ${p.lag[p.lag.length >> 1]} ms`)
}
