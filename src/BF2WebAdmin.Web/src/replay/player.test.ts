// Tests of the player's pure parts: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { PlaybackClock } from './clock.ts'
import { launchPriority, planShots, shotAt } from './director.ts'
import { buildMatch, launchKeyTick, passedNear, roundIndexAt, scoreAt } from './match.ts'
import { createMockReplay } from './mock.ts'
import { launchText, plainText } from './format-text.ts'
import { computeStats } from './stats.ts'
import { indexAt, presentAt, samplePosition, sampleRotation, sampleVelocity } from './track.ts'

const replay = createMockReplay()
const match = buildMatch(replay)

test('index and presence follow the ticks and their gaps', () => {
  const ticks = Int32Array.from([10, 11, 12, 20, 21])
  assert.equal(indexAt(ticks, 9), -1)
  assert.equal(indexAt(ticks, 11.5), 1)
  assert.equal(indexAt(ticks, 100), 4)
  assert.equal(presentAt(ticks, 12.5), 2)
  assert.equal(presentAt(ticks, 15), -1)
  assert.equal(presentAt(ticks, 20), 3)
  assert.equal(presentAt(ticks, 30), -1)
})

test('positions go through the samples, stay on a straight line and do not bridge a teleport', () => {
  const ticks = Int32Array.from([0, 1, 2, 3, 4])
  const pos = Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 500, 0, 0, 501, 0, 0])
  const out = new Vector3()
  assert.equal(samplePosition(ticks, pos, 1, 1, out).x, 1)
  assert.ok(Math.abs(samplePosition(ticks, pos, 0, 0.5, out).x - 0.5) < 1e-6)
  assert.equal(samplePosition(ticks, pos, 2, 2.9, out).x, 2)
  assert.ok(Math.abs(samplePosition(ticks, pos, 3, 3.5, out).x - 500.5) < 1e-6)
  assert.ok(Math.abs(sampleVelocity(ticks, pos, 1, out).x - 30) < 1e-6)
})

test('rotations take the short way round north', () => {
  const ticks = Int32Array.from([0, 1])
  const rot = Float32Array.from([350, 0, 0, 10, 0, 0])
  const q = sampleRotation(ticks, rot, 0, 0.5, new Quaternion(), new Quaternion())
  const forward = new Vector3(0, 0, -1).applyQuaternion(q)
  assert.ok(forward.z < -0.999)
})

test('the clock plays, stops, skips dead time, loops and returns from an instant replay', () => {
  const clock = new PlaybackClock(0, 1000)
  clock.dead = [{ from: 100, to: 300 }]
  clock.play()
  clock.advance(1000)
  assert.equal(clock.tick, 30)
  clock.seek(99.5)
  clock.advance(100)
  assert.equal(clock.tick, 300)
  // A seek into dead time stays there
  clock.seek(200)
  clock.advance(100)
  assert.equal(clock.tick, 203)
  clock.loop = { from: 400, to: 410 }
  clock.tick = 409
  clock.advance(100)
  assert.equal(clock.tick, 400)
  clock.loop = null
  clock.seek(500)
  clock.instantReplay(450, 460, 0.5)
  assert.equal(clock.replaying, true)
  clock.advance(1000)
  assert.equal(clock.tick, 500)
  assert.equal(clock.speed, 1)
  clock.seek(995)
  clock.advance(1000)
  assert.equal(clock.tick, 1000)
  assert.equal(clock.playing, false)
})

test('a frame step lands on whole ticks', () => {
  const clock = new PlaybackClock(0, 100)
  clock.seek(10.4)
  clock.step(1)
  assert.equal(clock.tick, 11)
  clock.step(-1)
  assert.equal(clock.tick, 10)
})

test('the match has its crews, rounds and score', () => {
  assert.deepEqual(match.crews.map((c) => c.members.map((m) => m.name)), [['WA Falcon', 'WA Viper'], ['PRE Dragon', 'PRE Mantis']]); assert.deepEqual(match.crews.map((c) => c.name), ['WA', 'PRE'])
  assert.equal(match.rounds.length, 5)
  const last = match.rounds[4]
  assert.equal(last.after[0] + last.after[1], 5)
  assert.deepEqual(scoreAt(match, last.start), last.before)
  assert.deepEqual(scoreAt(match, last.end), last.after)
  assert.equal(roundIndexAt(match, last.start + 10), 4)
  assert.equal(match.dead.length, 5)
})

test('every kill has its missile, and both victims are one kill', () => {
  assert.equal(match.kills.length, 5)
  for (const kill of match.kills) {
    assert.equal(kill.victims.length, 2)
    assert.ok(kill.launch >= 0)
    assert.equal(match.launches[kill.launch].outcome, 'kill')
  }
  for (const launch of match.launches) if (launch.trace) assert.ok(launch.closest && launch.closest.tested >= 0)
})

test('a missile is shown at its hit, or where it passed the enemy', () => {
  const hit = match.launches.find((l) => l.kind === 'tv' && l.outcome === 'kill')!
  assert.equal(passedNear(hit), false)
  assert.equal(launchKeyTick(hit), hit.impact)
  const near = { ...hit, outcome: 'terrain' as const, closest: { ...hit.closest!, tick: hit.start + 40.4, tested: 1.13 } }
  assert.equal(launchKeyTick(near), Math.round(hit.start + 40.4))
  assert.equal(launchText(near, match, replay), 'Passed 1.1 m from the hull')
  assert.equal(launchKeyTick({ ...near, closest: { ...near.closest, tested: 90 } }), hit.impact)
})

test('a helicopter without an enemy in it is an object', () => {
  const parked = structuredClone(replay)
  const hit = match.launches.find((l) => l.kind === 'tv' && l.outcome === 'kill')!
  const root = hit.closest!.root
  // Its crew walks: nobody is in the helicopter the missile hits
  for (const p of parked.playerTracks) for (let i = 0; i < p.ticks.length; i++) if (p.root[i] === root) p.flags[i] &= ~1
  parked.events = parked.events.filter((e) => e.k !== 'kill')
  const launch = buildMatch(parked).launches[hit.index]
  assert.equal(launch.outcome, 'object')
  assert.equal(launch.closest, null)
})

test('chat loses the colour and font codes of the game', () => {
  assert.equal(plainText('\u00a7C1001Red\u00a7C1001 \u00a73big'), 'Red big')
})

test('crews are followed when the teams swap', () => {
  const swapped = structuredClone(replay)
  for (const p of swapped.rounds[1].players) p.team = 3 - p.team
  swapped.rounds[1].winner = 3 - swapped.rounds[1].winner
  const m = buildMatch(swapped)
  assert.deepEqual(m.rounds[1].teams, [1, 2])
  assert.equal(m.rounds[1].winner, match.rounds[1].winner)
})

test('statistics add up', () => {
  const stats = computeStats(replay, match)
  assert.equal(stats.players.reduce((n, p) => n + p.deaths, 0), 10)
  assert.equal(stats.players.reduce((n, p) => n + p.tvHits, 0), 5)
  assert.equal(stats.players.reduce((n, p) => n + p.tvShots, 0), match.launches.filter((l) => l.kind === 'tv').length)
  for (const p of stats.players) assert.ok(p.avgSpeed > 20 && p.avgSpeed < 300, `${p.name} ${p.avgSpeed}`)
})

test('the director covers the match without holes, shows every kill and keeps its shots', () => {
  const shots = planShots(match, replay.startTick, replay.endTick)
  assert.equal(shots[0].from, replay.startTick)
  assert.equal(shots.at(-1)!.to, replay.endTick)
  for (let i = 1; i < shots.length; i++) assert.equal(shots[i].from, shots[i - 1].to)
  for (const kill of match.kills) assert.equal(shotAt(shots, kill.t)?.camera, 'impact')
  const short = shots.filter((s) => s.to - s.from < 20)
  assert.equal(short.length, 0, JSON.stringify(short))
  assert.ok(match.launches.some((l) => launchPriority(l) === 100))
})
