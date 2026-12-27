import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PlaybackClock } from './clock.ts'
import { continueShots, type Shot } from './director.ts'
import { decodeReplay, ReplayDecoder } from './format.ts'
import { type Decode, LiveEdge, LiveFeed, type LiveStatus } from './live.ts'
import { roundByNumber, type RoundInfo } from './match.ts'
import { prepare } from './prepare.ts'

const fixture = () => new Uint8Array(readFileSync(new URL('../../../../test/BF2WebAdmin.Tests/Fixtures/replay-v1.bf2r', import.meta.url)))

/** Where the file's chunks end that a recording is written up to */
function piecesOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const ends: number[] = []
  for (let at = 8; at < bytes.length; ) {
    const type = String.fromCharCode(...bytes.subarray(at, at + 4))
    at += 12 + view.getUint32(at + 4, true)
    if (type === 'EVNT' || type === 'FOOT') ends.push(at)
  }
  return ends
}

test('a file decoded a piece at a time is the file decoded at once', async () => {
  const bytes = fixture()
  const decoder = new ReplayDecoder()
  let from = 0
  let grown = null
  for (const end of piecesOf(bytes)) {
    await decoder.add(bytes.subarray(from, end))
    from = end
    grown = decoder.build()
  }
  assert.ok(piecesOf(bytes).length > 1)
  assert.deepEqual(grown, await decodeReplay(bytes))
})

const status = (x: Partial<LiveStatus>): LiveStatus => ({ sizeBytes: 1, endTick: 3000, ageSeconds: 0, behindSeconds: 70, nextSeconds: 60, ended: false, ...x })

test('the live point moves with the time, never back and never past what there is', () => {
  const edge = new LiveEdge()
  edge.update(status({ ageSeconds: 10 }), 1000)
  edge.has(0, 3000)
  // 60 s behind the last tick
  assert.equal(edge.tickAt(1000), 1200)
  assert.equal(edge.tickAt(11_000), 1500)
  // A second off: it runs five percent slower until it is right
  edge.update(status({ ageSeconds: 19 }), 11_000)
  assert.ok(Math.abs(edge.tickAt(21_000) - 1785) < 0.01)
  assert.ok(Math.abs(edge.tickAt(41_000) - 2370) < 0.01)
  assert.equal(edge.waiting, false)
  assert.equal(edge.tickAt(80_000), 3000)
  assert.equal(edge.waiting, true)
  edge.has(0, 4800)
  assert.ok(edge.tickAt(80_000) > 3000)
  edge.ended = true
  assert.equal(edge.over, false)
  assert.equal(edge.tickAt(300_000), 4800)
  assert.deepEqual([edge.over, edge.waiting], [true, false])
})

test('at the live point the clock goes with it; a pause, a seek back or a slow speed leaves it', () => {
  const clock = new PlaybackClock(0, 1000)
  const events: string[] = []
  clock.onEvent = (e) => events.push(e)
  clock.setEnd(1000, true)
  clock.goLive()
  clock.setEnd(1003, true)
  clock.advance(16)
  assert.equal(clock.tick, 1003)
  // No faster than live
  clock.setSpeed(2)
  assert.deepEqual([clock.following, clock.speed], [true, 1])

  clock.seek(700)
  assert.equal(clock.following, false)
  clock.advance(1000)
  assert.equal(clock.tick, 730)
  // Fast forward ends at the live point, at its speed
  clock.setSpeed(8)
  clock.advance(2000)
  assert.deepEqual([clock.following, clock.speed, clock.tick, clock.playing], [true, 1, 1003, true])
  assert.equal(events.at(-1), 'live')

  clock.pause()
  clock.setEnd(1200, true)
  assert.deepEqual([clock.following, clock.tick], [false, 1003])
  clock.play()
  assert.equal(clock.following, false)
  clock.seek(1190)
  assert.equal(clock.following, true)
  clock.setSpeed(0.5)
  assert.equal(clock.following, false)

  // A look at the last kill comes back to the live point, which has gone on
  clock.goLive()
  clock.instantReplay(1100, 1130, 0.5)
  assert.equal(clock.following, false)
  clock.setEnd(1260, true)
  clock.advance(2100)
  assert.deepEqual([clock.following, clock.tick, clock.speed], [true, 1260, 1])

  // The recording is over
  clock.setEnd(1300, false)
  clock.advance(16)
  assert.deepEqual([clock.playing, clock.tick, events.at(-1)], [false, 1300, 'end'])
})

test('the time without a round at the end is skipped to the live point', () => {
  const clock = new PlaybackClock(0, 1000)
  clock.setEnd(900, true)
  clock.dead = [{ from: 600, to: 1000 }]
  clock.seek(599)
  clock.play()
  clock.advance(100)
  assert.deepEqual([clock.following, clock.tick], [true, 900])
})

test('a feed reads each piece once, waits for the first, and asks again for what did not arrive', async () => {
  const bytes = fixture()
  const ends = piecesOf(bytes)
  const steps: (Partial<LiveStatus> | 'down')[] = [{ sizeBytes: 0 }, { sizeBytes: ends[0] }, { sizeBytes: ends[0] }, 'down', { sizeBytes: 0 }, { sizeBytes: bytes.length, ended: true }]
  const asked: [number, number][] = []
  const decoder = new ReplayDecoder()
  let disposed = false
  const decode: Decode = {
    add: async (piece) => {
      await decoder.add(piece)
      return prepare(decoder.build())
    },
    dispose: () => (disposed = true),
  }
  const feed = new LiveFeed({
    status: async () => {
      const step = steps.shift()!
      if (step === 'down') throw new Error('502')
      return status({ nextSeconds: 0, ...step })
    },
    bytes: async (from, to) => {
      asked.push([from, to])
      return bytes.slice(from, to)
    },
  }, () => decode, 0)
  const warn = console.warn
  console.warn = () => {}
  const signal = new AbortController().signal
  const first = await feed.open(signal, () => {})
  const grown: number[] = []
  await feed.follow(signal, async ({ replay }) => void grown.push(replay.endTick))
  console.warn = warn
  const whole = await decodeReplay(bytes)
  assert.ok(first.replay.endTick < whole.endTick)
  assert.deepEqual(grown, [whole.endTick])
  assert.deepEqual(asked, [[0, ends[0]], [ends[0], bytes.length]])
  assert.deepEqual([steps.length, disposed, feed.edge.ended], [0, true, true])
})

test('the director keeps the shot it is on when the recording grows', () => {
  const shot = (from: number, to: number, player: number): Shot => ({ from, to, camera: 'chase', player, launch: -1 })
  const before = [shot(0, 300, 1), shot(300, 700, 2), shot(700, 1000, 3)]
  const after = [shot(0, 400, 4), shot(400, 720, 5), shot(720, 900, 6), shot(900, 2000, 7)]
  // Shown at 500: that one stays, what comes after it is new. The 20 ticks of the next are too short for a shot
  assert.deepEqual(continueShots(before, after, 500, 1000), [before[0], before[1], shot(700, 900, 6), shot(900, 2000, 7)])
  assert.deepEqual(continueShots(before, after, 990, 1000).map((x) => x.player), [1, 2, 3, 7])
  assert.deepEqual(continueShots([], after, 0, 0), after)
})

test('a round number is the round that was played, not the one dropped before it', () => {
  const rounds = [[1, false], [2, true], [2, false], [3, true]].map(([number, open]) => ({ number, open }) as RoundInfo)
  assert.deepEqual([1, 2, 3, 4].map((n) => roundByNumber({ rounds }, n)), [0, 2, 3, -1])
})
