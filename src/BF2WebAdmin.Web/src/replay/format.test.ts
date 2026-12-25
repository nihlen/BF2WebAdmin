import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { decodeReplay, ReplayFormatError, sampleAt } from './format.ts'

// The golden file is a recorded bot match; MatchReplayTests.cs reads the same one with the server's decoder. A change
// that breaks either test breaks the replays people have: it needs a new file version (docs/replays.md).
const golden = () => new Uint8Array(fs.readFileSync(new URL('../../../../test/BF2WebAdmin.Tests/Fixtures/replay-v1.bf2r', import.meta.url)))

const GOLDEN = { vehicleSamples: 13328, vehiclePositions: 298314859, aimSamples: 8832, shots: 4, missiles: 4 }

const sum = (v: ArrayLike<number>) => Array.from(v).reduce((a, b) => a + b, 0)

test('the golden replay reads as it was recorded', async () => {
  const r = await decodeReplay(golden())
  assert.equal(r.head.map, 'dalian_2_v_2')
  assert.equal(r.rounds.length, 1)
  assert.equal(r.players.length, 4)
  assert.equal(sum(r.vehicles.map((v) => v.ticks.length)), GOLDEN.vehicleSamples)
  // In the file's own units (5 mm), which are whole numbers, so the sum is exact
  assert.equal(sum(r.vehicles.map((v) => sum(Array.from(v.pos, (x) => Math.round(x * 200))))), GOLDEN.vehiclePositions)
  assert.equal(sum(r.aims.map((a) => a.ticks.length)), GOLDEN.aimSamples)
  assert.equal(r.shots.ticks.length, GOLDEN.shots)
  assert.equal(r.missiles.length, GOLDEN.missiles)
})

test('a tested target is where its vehicle was a tick later, without lag', async () => {
  const r = await decodeReplay(golden())
  let checked = 0
  for (const m of r.missiles)
    for (const target of m.targets)
      for (const v of r.vehicles.filter((x) => x.id === target.root))
        for (let k = 0; k < m.length - 1; k++) {
          const tick = m.firstTick + k + 1
          const i = sampleAt(v.ticks, tick)
          if (i < 0 || v.ticks[i] !== tick) continue
          const distance = Math.hypot(...[0, 1, 2].map((a) => v.pos[i * 3 + a] - target.testedPos[k * 3 + a]))
          if (distance < 0.02) checked++
        }
  assert.ok(checked > 100, `${checked} poses agree`)
})

test('a file that is cut off plays up to its last whole chunk', async () => {
  const bytes = golden()
  const r = await decodeReplay(bytes.subarray(0, bytes.length - 40))
  assert.equal(r.foot, null)
  assert.equal(r.players.length, 4)
  assert.ok(r.endTick > r.startTick)
})

test('anything else is refused', async () => {
  await assert.rejects(decodeReplay(new Uint8Array(100)), ReplayFormatError)
  const newer = golden()
  newer[4] = 2
  await assert.rejects(decodeReplay(newer), /newer/)
})
