// Tests of the player's pure parts: npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { makeFrame, missilePose, type OrbitInput, Rigs, rodeToTheEnd } from './cameras.ts'
import { builtMatrix, builtObjects, standsAt } from './built.ts'
import { PlaybackClock } from './clock.ts'
import { launchPriority, planShots, shotAt } from './director.ts'
import { Flash } from './flash.ts'
import { type HullMesh, hullDistance, hullMesh, measureHulls } from './hull.ts'
import { buildMatch, crewTitles, hasPlayers, isAttackHeli, type Launch, launchKeyTick, type Match, passedNear, rideEnd, roundIndexAt, scoreAt, steeredUntil, summaryCrews } from './match.ts'
import { createMockReplay } from './mock.ts'
import { hitOn, hitText, launchText, objectName, plainText } from './format-text.ts'
import { Radio } from './radio.ts'
import { settleFlights, settleReplay, steadyCamera } from './settle.ts'
import { computeStats } from './stats.ts'
import { indexAt, presentAt, samplePosition, sampleRotation, sampleVelocity } from './track.ts'
import { crosshairPoints, estimatedCursor, TvCursors } from './tv-cursor.ts'
import { ChaseState, chaseCamera, MISSILE_CAMERA } from '../viewer/cameras.ts'
import { rotToQuaternion, vecToWorld } from '../viewer/coords.ts'
import { Drag } from '../viewer/drag.ts'
import type { PlayerTrack, Replay, ReplayEvent } from './types.ts'
import { readUrlState, writeUrlState } from './url-state.ts'
import { makePose, ReplayWorld } from './world.ts'

const replay = createMockReplay()
const match = buildMatch(replay)

/** Kills by name, as the HUD and as the statistics count them */
const hudKills = (m: Match) => Object.fromEntries(m.crews.flatMap((c) => c.members.map((x) => [x.name, m.kills.filter((k) => k.counts && k.attackerKey === x.key).reduce((n, k) => n + k.victims.length, 0)])))
const statKills = (r: Replay, m: Match) => Object.fromEntries(computeStats(r, m).players.map((p) => [p.name, p.kills]))
const kill = (t: number, victim: number, attacker: number, weapon = 'ahe_z10_Gun') => ({ t, k: 'kill' as const, victim, attacker, weapon, kind: 0, vp: [0, 0, 0], ap: [0, 0, 0], vehicle: '' })
const addEvents = (r: Replay, ...events: Replay['events']) => {
  r.events.push(...events)
  r.events.sort((a, b) => a.t - b.t)
}
/** A box of a helicopter's size: half sizes in metres */
function boxHull(x: number, y: number, z: number): HullMesh {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [i & 1 ? x : -x, i & 2 ? y : -y, i & 4 ? z : -z])
  return hullMesh(corners, [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3])
}
/** Moves what a player does after tick to another id, as after a reconnect */
function moveId(r: Replay, from: number, to: number, after: number) {
  const old = r.playerTracks.find((t) => t.id === from && t.ticks[t.ticks.length - 1] > after)!
  const at = old.ticks.findIndex((t) => t > after)
  const cut = (part: 0 | 1) => Object.fromEntries(Object.entries(old).map(([k, v]) => {
    if (typeof v === 'number') return [k, part ? to : from]
    const size = v.length / old.ticks.length
    return [k, part ? v.slice(at * size) : v.slice(0, at * size)]
  })) as unknown as PlayerTrack
  r.playerTracks.splice(r.playerTracks.indexOf(old), 1, cut(0), cut(1))
}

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
  assert.equal(launchText(near, match, replay), 'Passed 1.1 m from its centre')
  assert.equal(launchText({ ...near, closest: { ...near.closest, tested: 0.46, hull: true } }, match, replay), 'Passed 0.46 m from the hull')
  assert.equal(launchText({ ...near, closest: { ...near.closest, tested: 0.004, hull: true } }, match, replay), 'Brushed the hull without a hit')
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

test('a hit says what it was on, and one that is not on the rewound hull is rare', () => {
  const launch = match.launches.find((l) => l.kind === 'tv' && l.outcome === 'kill')!
  const collision = { ...launch.trace!.collisions[0], kind: 'object' as const, rootTemplate: 'AHE_Z10', part: 'ahe_z10', player: -1, rewound: true }
  const on = (change: Partial<typeof collision>, lagMs = 150) => hitOn({ outcome: 'kill', lagMs, trace: { ...launch.trace!, collisions: [{ ...collision, ...change }] } })!
  const words = (change: Partial<typeof collision>, lagMs?: number) => [hitText(on(change, lagMs)), on(change, lagMs).rare]
  assert.deepEqual(words({}), ['Hull, rewound', false])
  assert.deepEqual(words({ rewound: false }), ['Hull, direct', true])
  // Bots have no lag: nothing to rewind is nothing rare
  assert.deepEqual(words({ rewound: false }, 0), ['Hull, direct', false])
  assert.deepEqual(words({ part: 'ahe_z10_MainRotor', rewound: false }), ['Main rotor, direct', true])
  assert.deepEqual(words({ part: 'us_heavy_soldier', player: 3 }), ['Crew, rewound', true])
  assert.deepEqual(words({ part: 'ahe_z10_left_door', rewound: false }), ['Left door, direct', true])
  assert.equal(hitOn({ ...launch, outcome: 'object' }), null)
})

test('map objects have names people know', () => {
  assert.deepEqual(['nc_birch_cluster02', 'lrgstrgbuilding_03', 'fence_corrugated_3x12m', 'nc_some_statue_01'].map(objectName), ['a tree', 'a building', 'a fence', 'some statue'])
})

test('the radio menu is open around a click, with what was clicked lit, and the message stays a moment', () => {
  const said = structuredClone(replay)
  said.events = []
  addEvents(said, { t: 1000, k: 'radio', player: 1, say: 'spotted' }, { t: 1100, k: 'radio', player: 1, say: 'roger' }, { t: 1200, k: 'radio', player: 1, say: '99' })
  const radio = new Radio(said)
  assert.equal(radio.rose(1, 990), null)
  assert.deepEqual(radio.rose(1, 1000), { open: 1, lit: 'spotted' })
  const closing = radio.rose(1, 1001)!
  assert.ok(closing.open > 0 && closing.open < 1)
  assert.equal(radio.rose(1, 1003), null)
  // The pointer goes from the middle to the line
  assert.equal(radio.rose(1, 1094)?.lit, 'spotted')
  assert.equal(radio.rose(1, 1099)?.lit, 'roger')
  assert.equal(radio.rose(0, 1000), null)
  assert.equal(radio.text(1, 999), null)
  assert.equal(radio.text(1, 1000), 'Spotted')
  assert.equal(radio.text(1, 1080), null)
  assert.equal(radio.text(1, 1101), 'Roger that')
  // A message without a name, as of another mod, is nothing
  assert.equal(radio.text(1, 1201), null)
  assert.equal(radio.rose(1, 1200), null)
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
  const world = new ReplayWorld(replay, match)
  const shots = planShots(match, replay.startTick, replay.endTick, { pilotOf: (root, tick) => world.crewOf(root, tick)[0]?.id ?? -1, opensOn: 1 })
  assert.equal(shotAt(shots, match.firstAction)?.player, 1)
  assert.equal(shots[0].from, replay.startTick)
  assert.equal(shots.at(-1)!.to, replay.endTick)
  for (let i = 1; i < shots.length; i++) assert.equal(shots[i].from, shots[i - 1].to)
  // On the missile through its hit, and off one that has passed
  for (const l of match.launches.filter((x) => x.outcome === 'kill')) {
    for (const t of [l.end - 1, l.end + 1]) assert.deepEqual([shotAt(shots, t)?.launch, ['missile', 'tv'].includes(shotAt(shots, t)!.camera)], [l.index, true])
    assert.equal(shotAt(shots, l.end + 30)?.camera, 'missile')
  }
  for (const l of match.launches.filter((x) => passedNear(x) && x.end - x.closest!.tick > 40)) assert.notEqual(shotAt(shots, l.end)?.launch, l.index)
  const short = shots.filter((s) => s.to - s.from < 20)
  assert.equal(short.length, 0, JSON.stringify(short))
  assert.ok(match.launches.some((l) => launchPriority(l) === 100))
})

test('a missile is worth riding until it hits, has passed or is no longer turned', () => {
  const hit = match.launches.find((l) => l.kind === 'tv' && l.outcome === 'kill' && l.track)!
  assert.equal(rideEnd(hit), hit.end)
  const ticks = Int32Array.from({ length: 101 }, (_, i) => 1000 + i)
  const flight = (turnedFor: number, closest: number | null) => ({
    ...hit, start: 1000, end: 1100, impact: -1, outcome: 'miss' as const,
    track: { ...hit.track!, ticks, rot: Float32Array.from({ length: 303 }, (_, i) => (i % 3 ? 0 : Math.min(i / 3, turnedFor))) },
    closest: closest === null ? null : { ...hit.closest!, tick: closest, tested: 6 },
  })
  assert.equal(steeredUntil(flight(50, null)), 1050)
  assert.equal(rideEnd(flight(50, null)), 1058)
  assert.equal(rideEnd(flight(100, null)), 1100)
  // Turned to the end, but it has passed
  assert.equal(rideEnd(flight(100, 1060)), 1078)
  // Straight at them without a turn: it is watched to the pass
  assert.equal(rideEnd(flight(0, 1060)), 1078)
  assert.equal(rideEnd(flight(0, null)), 1036)
})

test('the distance to a hull is to its nearest face, edge or corner, and 0 through it', () => {
  const hull = boxHull(1, 1, 7)
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z)
  const near = (a: Vector3, b: Vector3) => hullDistance(hull, a, b)!
  assert.ok(Math.abs(near(v(3, 0, -20), v(3, 0, 20)).distance - 2) < 1e-6)
  // Between the segment's ends, past an edge
  const edge = near(v(5, -3, 0), v(-3, 5, 0))
  assert.ok(Math.abs(edge.distance - 0) < 1e-6)
  assert.ok(Math.abs(near(v(6, -2, 0), v(-2, 6, 0)).distance - Math.SQRT2) < 1e-6)
  assert.ok(Math.abs(near(v(2, 2, 8), v(9, 9, 9)).distance - Math.sqrt(3)) < 1e-6)
  assert.equal(near(v(-5, 0.2, 0.3), v(5, 0.2, 0.3)).distance < 1e-6, true)
  assert.ok(Math.abs(near(v(-5, 3, 0), v(5, 3, 0)).point.y - 1) < 1e-6)
  assert.equal(hullDistance(hull, v(9, 0, 0), v(9, 1, 0), 5), null)
})

test('misses are measured from the hull, and a hull hit is at no distance', async () => {
  const m = buildMatch(replay)
  const centre = m.launches.map((l) => l.closest)
  const hulls = new Map(['ahe_ah1z', 'ahe_z10'].map((t) => [t, boxHull(1, 1.5, 7)]))
  await measureHulls(m.launches, replay, hulls)
  let measured = 0
  for (const l of m.launches) {
    if (!l.closest?.hull) continue
    measured++
    assert.ok(l.closest.tested <= centre[l.index]!.tested && l.closest.tested >= centre[l.index]!.tested - 7.3, `${l.index}`)
    if (l.outcome === 'kill') assert.deepEqual([l.closest.tested, l.closest.tick], [0, l.impact])
  }
  assert.ok(measured > 5, `${measured}`)
  // Without the mesh nothing changes
  const bare = buildMatch(replay)
  await measureHulls(bare.launches, replay, new Map())
  assert.deepEqual(bare.launches.map((l) => l.closest), centre)
})

test('the mock tests a missile against the target of the next tick, rewound by the lag', () => {
  for (const trace of replay.missiles) {
    const [target] = trace.targets
    const vehicle = replay.vehicles.find((v) => v.id === target.root)!
    const lag = trace.lag[0] / (1000 / 30)
    for (let k = 0; k < trace.length - 1; k++) {
      const i = indexAt(vehicle.ticks, Math.round(trace.firstTick + k + 1 - lag))
      for (const c of [0, 1, 2]) assert.ok(Math.abs(vehicle.pos[i * 3 + c] - target.testedPos[k * 3 + c]) < 0.01)
    }
  }
})

test('a missing sample of the target is interpolated for where it really was', () => {
  const whole = match.launches.find((l) => l.trace && l.outcome !== 'kill' && l.closest!.tick % 1 > 0.01)!
  const holed = structuredClone(replay)
  const v = holed.vehicles.find((x) => x.id === whole.closest!.root)!
  const gap = v.ticks.indexOf(Math.ceil(whole.closest!.tick))
  const keep = Array.from(v.ticks.keys()).filter((i) => i !== gap)
  Object.assign(v, { ticks: v.ticks.filter((_, i) => i !== gap), health: v.health.filter((_, i) => i !== gap), team: v.team.filter((_, i) => i !== gap), pos: Float32Array.from(keep.flatMap((i) => [...v.pos.slice(i * 3, i * 3 + 3)])), rot: Float32Array.from(keep.flatMap((i) => [...v.rot.slice(i * 3, i * 3 + 3)])) })
  const closest = buildMatch(holed).launches[whole.index].closest!
  assert.ok(Math.abs(closest.current - whole.closest!.current) < 0.05, `${closest.current} ${whole.closest!.current}`)
})

test('an id given to someone else later is followed by player and tick', () => {
  // The first crew's pilot leaves, the enemy's pilot comes back with that id, and a substitute joins
  const r = structuredClone(replay)
  const at = r.rounds[2].endTick! + 100
  r.players[0].to = r.players[2].to = at
  r.players.push({ ...r.players[2], id: 0, from: at + 1, to: r.endTick }, { id: 5, name: 'WA Late', hash: 'late', country: null, bot: false, from: at + 1, to: r.endTick })
  moveId(r, 0, 5, at)
  moveId(r, 2, 0, at)
  for (const round of r.rounds) if (round.startTick > at) for (const p of round.players) {
    if (p.id === 2) p.id = 0
    else if (p.id === 0) Object.assign(p, { id: 5, name: 'WA Late', hash: 'late' })
  }
  const m = buildMatch(r)
  const world = new ReplayWorld(r, m)
  const mid = r.rounds[3].startTick + 300
  const crew = m.crews.map((c) => Object.fromEntries(c.members.map((x, i) => [x.name, world.memberIds(c.index, mid)[i]])))
  assert.deepEqual(crew, [{ 'WA Falcon': -1, 'WA Late': 5, 'WA Viper': 1 }, { 'PRE Dragon': 0, 'PRE Mantis': 3 }])
  assert.equal(world.crewVehicle(0, mid)!.track.template, 'ahe_ah1z')
  assert.equal(world.crewVehicle(1, mid)!.track.template, 'ahe_z10')
  // Keys 1 and 2 are for those who play
  assert.deepEqual(world.lineUp(0, mid).map((x) => x.id).sort(), [1, 5])
  assert.deepEqual(hudKills(m), statKills(r, m))
  assert.ok(planShots(m, r.startTick, r.endTick).every((s) => s.player >= 0))
})

test('a player who comes back with another tag and id is the same player', () => {
  const r = structuredClone(replay)
  const at = r.rounds[1].endTick! + 100
  r.players[1].to = at
  r.players.push({ ...r.players[1], id: 6, name: '=NEW= Viper', from: at + 1, to: r.endTick })
  moveId(r, 1, 6, at)
  for (const round of r.rounds) if (round.startTick > at) for (const p of round.players) if (p.id === 1) Object.assign(p, { id: 6, name: '=NEW= Viper' })
  for (const e of r.events) if (e.t > at && e.k === 'kill') {
    if (e.attacker === 1) e.attacker = 6
    if (e.victim === 1) e.victim = 6
  }
  const m = buildMatch(r)
  assert.equal(m.crews[0].members.length, 2)
  assert.deepEqual(new ReplayWorld(r, m).memberIds(0, r.rounds[3].startTick + 300), [0, 6])
  assert.deepEqual(hudKills(m), hudKills(match))
  assert.deepEqual(summaryCrews(r).map((c) => c.score), summaryCrews(replay).map((c) => c.score))
})

test('a team-mate outside the crew is no enemy', () => {
  const r = structuredClone(replay)
  for (const id of [2, 3]) r.playerTracks[id].team.fill(2)
  const m = buildMatch(r)
  assert.ok(m.kills.every((k) => !k.enemy && !k.counts))
  assert.ok(m.launches.every((l) => l.outcome !== 'hit' && l.outcome !== 'kill' && l.closest === null))
  assert.deepEqual(Object.values(statKills(r, m)), [0, 0, 0, 0])
})

test('warm-up kills count nowhere, after a dropped round neither', () => {
  const r = structuredClone(replay)
  r.rounds[1].endTick = null
  r.rounds[1].winner = 0
  addEvents(r, kill(r.rounds[2].startTick - 150, 0, 3))
  const m = buildMatch(r)
  // It ends with the crew that went down
  assert.ok(Math.abs(m.rounds[1].end - match.kills[1].t) <= 3, `${m.rounds[1].end} ${match.kills[1].t}`)
  assert.equal(m.rounds[1].open, true)
  assert.equal(m.dead.length, 5)
  assert.deepEqual(hudKills(m), hudKills(match))
  assert.deepEqual(statKills(r, m), hudKills(m))
})

test('a made-up round start does not hang', () => {
  const r = structuredClone(replay)
  Object.assign(r.rounds[0], { startTick: -1e15, endTick: null })
  const start = performance.now()
  buildMatch(r)
  assert.ok(performance.now() - start < 1000)
})

test('a mid-air collision is a kill per crew', () => {
  const r = structuredClone(replay)
  const t = r.rounds[1].startTick + 400
  addEvents(r, ...[0, 2, 1, 3].map((victim) => kill(t, victim, -1, '')))
  assert.deepEqual(buildMatch(r).kills.filter((k) => k.t === t).map((k) => [k.victims, k.victimCrew, k.counts]), [[[0, 1], 0, false], [[2, 3], 1, false]])
})

test("the map builder's objects stand from when they were built until they are removed or moved", () => {
  const house = { id: 1, template: 'House_01', p: [10, 150, 20], r: [90, 0, 0] }
  const events: ReplayEvent[] = [
    { t: 100, k: 'build', removed: [], added: [house, { ...house, id: 2, template: 'crate' }] },
    { t: 200, k: 'build', removed: [1], added: [{ ...house, p: [30, 150, 20] }] },
    { t: 300, k: 'build', removed: [1, 2, 7], added: [] },
    { t: 300, k: 'build', removed: [], added: [{ ...house, id: 3 }] },
  ]
  const built = builtObjects({ events })
  assert.deepEqual(built.map((o) => [o.template, o.position[0], o.from, o.to]), [['house_01', 10, 100, 200], ['crate', 10, 100, 300], ['house_01', 30, 200, 300], ['house_01', 10, 300, Infinity]])
  assert.deepEqual([99, 100, 199, 200].map((tick) => standsAt(built[0], tick)), [false, true, true, false])
  // Turned to the east, what was to the north of its middle is to the east of it (north is -z in the scene)
  const north = new Vector3(0, 0, -5).applyMatrix4(builtMatrix(built[0]))
  assert.ok(north.distanceTo(new Vector3(15, 150, -20)) < 1e-6, `${north.toArray()}`)
})

test('a recording of one player alone has one crew', () => {
  const r = structuredClone(replay)
  r.rounds = []
  r.players = r.players.slice(0, 1)
  r.playerTracks = r.playerTracks.filter((t) => t.id === 0)
  const m = buildMatch(r)
  assert.deepEqual(m.crews.map(hasPlayers), [true, false])
  assert.deepEqual(crewTitles(m), ['WA'])
})

test('two crews of one clan have different names', () => {
  const r = structuredClone(replay)
  const rename = (p: { name: string }) => (p.name = p.name.replace('WA', 'PRE'))
  r.players.forEach(rename)
  for (const round of r.rounds) round.players.forEach(rename)
  assert.deepEqual(buildMatch(r).crews.map((c) => c.name), ['PRE Falcon', 'PRE Dragon'])
  assert.deepEqual(summaryCrews(r).map((c) => c.name), ['PRE Falcon', 'PRE Dragon'])
})

test('a recording without the first rounds says where its score starts; one without rounds deals no crews', () => {
  const r = structuredClone(replay)
  assert.equal(match.scoreFrom, 0)
  r.rounds.forEach((x) => (x.number += 5))
  assert.equal(buildMatch(r).scoreFrom, 6)
  assert.deepEqual(summaryCrews({ rounds: [], players: r.players }).map((c) => c.players), [[], []])
})

test('the Havoc is an attack helicopter', () => {
  assert.ok(['ahe_ah1z', 'AHE_Havoc', 'ahe_z10'].every(isAttackHeli))
  assert.equal(isAttackHeli('ahe_mh60s'), false)
})

test('a link opens at the very tick, standing still when it was or shows a missile', () => {
  for (const launch of match.launches) {
    const state = { tick: launchKeyTick(launch) - replay.startTick, round: null, player: 1, camera: 'impact', shot: launch.index, paused: false }
    assert.deepEqual(readUrlState(`?${writeUrlState(state)}`), { ...state, paused: true })
  }
  const playing = { tick: 1234.56, round: null, player: -1, camera: 'auto', shot: null, paused: false }
  assert.deepEqual(readUrlState(`?${writeUrlState(playing)}`), playing)
  assert.equal(readUrlState(`?${writeUrlState({ ...playing, paused: true })}`).paused, true)
  // Links from before
  assert.deepEqual(readUrlState('?t=50.1&player=3&cam=chase'), { tick: 1503, round: null, player: 3, camera: 'chase', shot: null, paused: false })
  // From outside the player
  assert.equal(readUrlState('?round=3').round, 3)
  assert.equal(readUrlState('?t=x').tick, null)
})

test('the clock says that a loop is over at any speed', () => {
  for (const speed of [1, 4, 8]) {
    const clock = new PlaybackClock(0, 10_000)
    const events: string[] = []
    clock.loop = { from: 100.3, to: 400.7 }
    clock.speed = speed
    clock.tick = 100.3
    clock.play()
    clock.onEvent = (e) => events.push(e)
    let frames = 0
    while (!events.includes('loop') && frames < 1000) {
      clock.advance(1000 / 60)
      frames++
    }
    assert.equal(frames, Math.ceil((300.4 / 30 / speed) * 60 - 1e-9))
  }
})

test('a missile ends where it exploded, not after the half second the server keeps it there', () => {
  const replay = createMockReplay()
  const track = replay.projectiles.find((p) => p.template.toLowerCase().endsWith('tv'))!
  const last = track.ticks.length - 1
  const end = track.ticks[last]
  const hold = <T extends Int32Array | Float32Array>(a: T, width: number, value: (i: number, c: number) => number) => {
    const out = new (a.constructor as new (n: number) => T)(a.length + 15 * width)
    out.set(a)
    for (let i = 0; i < 15; i++) for (let c = 0; c < width; c++) out[a.length + i * width + c] = value(i, c)
    return out
  }
  const kept = {
    ...track, ticks: hold(track.ticks, 1, (i) => end + i + 1), pos: hold(track.pos, 3, (_, c) => track.pos[last * 3 + c]), rot: hold(track.rot, 3, (_, c) => track.rot[last * 3 + c]),
  }
  const recorded = {
    ...replay, projectiles: replay.projectiles.map((p) => (p === track ? kept : p)),
    events: replay.events.map((e) => (e.k === 'impact' && e.id === track.id && e.t >= track.ticks[0] && e.t <= end + 15 ? { ...e, t: end + 16 } : e)),
  }
  const settled = settleReplay(recorded)
  const flight = settled.projectiles.find((p) => p.id === track.id && p.ticks[0] === track.ticks[0])!
  assert.equal(flight.ticks.at(-1), end)
  assert.ok(settled.events.some((e) => e.k === 'impact' && e.id === track.id && e.t === end))
  assert.ok(settled.events.every((e, i, all) => !i || all[i - 1].t <= e.t))
  // A replay whose missiles end at once stays as it is
  assert.equal(settleFlights(settled), settled)
})

test("a seat's camera stands still in its helicopter, and a move is kept", () => {
  const n = 40
  const camPos = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) camPos.set(i < 30 ? [0, 0.825 + (i % 2) * 0.005, 2.22] : [1.29, -0.27, 1.16], i * 3)
  const track = {
    player: 1, ticks: Int32Array.from({ length: n }, (_, i) => i), relative: new Uint8Array(n).fill(1), flags: new Uint8Array(n).fill(1), camPos,
    camRot: new Float32Array(n * 3), weaponPos: new Float32Array(n * 3), weaponRot: new Float32Array(n * 3),
  }
  const out = steadyCamera(track).camPos
  for (let i = 1; i < 30; i++) assert.equal(out[i * 3 + 1], out[1])
  assert.ok(Math.abs(out[1] - 0.8275) < 1e-4)
  assert.ok(Math.abs(out[30 * 3] - 1.29) < 1e-5)
  // In the world a player's camera moves: not touched
  assert.deepEqual(steadyCamera({ ...track, relative: new Uint8Array(n) }).camPos, camPos)
})

test('the dead are where they went down: with their wreck as it falls, then where it was last', () => {
  const replay = createMockReplay()
  const match = buildMatch(replay)
  const world = new ReplayWorld(replay, match)
  const kill = match.kills.find((k) => k.enemy)!
  const victim = kill.victims[0]
  const alive = makePose()
  const dead = makePose()
  assert.equal(world.playerPose(victim, kill.t - 2, alive)!.since, undefined)
  let tick = kill.t
  while (world.playerAt(victim, tick)!.life !== 0) tick++
  const at = world.playerPose(victim, tick + 3, dead)!
  assert.ok(at.since !== undefined && at.since <= tick)
  assert.ok(at.vehicle && dead.position.distanceTo(alive.position) < 30)
})

test('the camera behind a missile turns around it, and the missile keeps its place in the picture', () => {
  const launch = match.launches.find((l) => l.kind === 'tv' && l.track && l.track.ticks.length > 40)!
  const world = new ReplayWorld(replay, match)
  const tick = launch.start + 20
  const missile = missilePose(launch, tick, world, makePose()).position
  for (const [yaw, pitch] of [[0, 0], [0.7, 0], [1.6, 0.4], [3.1, -0.3], [-2, 0.8]]) {
    const frame = makeFrame()
    new Rigs().missile(launch, { world, tick, dt: 0, jumped: true, width: 1600, height: 900, fov: 63, seaLevel: -1000, heightAt: () => -1000, blockedAt: () => Infinity, killerOf: () => null, user: { yaw, pitch, zoom: 1 } as OrbitInput }, frame)
    const seen = missile.clone().sub(frame.position).applyQuaternion(frame.quaternion.clone().invert())
    assert.ok(Math.abs(seen.length() - 8.5) < 0.01 && Math.abs(seen.x) < 0.01 && Math.abs(seen.y / seen.z - Math.tan(0.106)) < 0.002, `${yaw} ${pitch}: ${seen.toArray()}`)
  }
})

test('a TV launch goes from the launcher to the missile, although the server has the camera in the seat for a moment', () => {
  for (const bot of [false, true]) {
    const replay = createMockReplay()
    const match = buildMatch(replay)
    const launch = match.launches.find((l) => l.kind === 'tv' && l.track && l.track.ticks.length > 40)!
    const track = launch.track!
    const from = track.ticks[0]
    const aim = replay.aims.find((x) => x.player === track.owner)!
    const put = (tick: number, position: number[]) => {
      const i = aim.ticks.indexOf(tick)
      aim.relative[i] = 1
      aim.camPos.set(position, i * 3)
    }
    // A bot's camera goes back to the launcher, a player's is on the missile
    if (bot) for (let t = from; t <= track.ticks[track.ticks.length - 1]; t++) put(t, [1.29, -0.27, 1.16])
    // On its way there it is farther off than a seat, which is not a ride on the missile
    if (bot) put(from + 1, [1.29, -0.27, 7.2])
    for (const t of [from + 2, from + 3]) put(t, [0, 0.57, 3.03])
    const rigs = new Rigs()
    const c = { world: new ReplayWorld(replay, buildMatch(replay)), dt: 1 / 60, jumped: false, width: 1600, height: 900, fov: 63, seaLevel: 0, heightAt: () => -100, blockedAt: () => Infinity, killerOf: () => null, user: { yaw: 0, pitch: 0, zoom: 1 } as OrbitInput }
    for (let tick = from - 4; tick < from + 20; tick += 0.5) {
      const frame = makeFrame()
      assert.ok(rigs.pov(track.owner, { ...c, tick }, frame))
      assert.equal(frame.label, tick < from ? 'TV launcher' : bot ? 'TV missile (inferred)' : 'TV missile', `${bot ? 'bot' : 'player'}, tick ${tick - from}`)
    }
  }
})

test('a gunner who left their TV missile does not get back on it: the launcher shows its own picture while it flies on', () => {
  for (const rode of [0, 12]) {
    const replay = createMockReplay()
    const { track } = buildMatch(replay).launches.find((l) => l.kind === 'tv' && l.track && l.track.ticks.length > 40)!
    const [from, last] = [track!.ticks[0], track!.ticks[track!.ticks.length - 1]]
    const aim = replay.aims.find((x) => x.player === track!.owner)!
    // Off the missile (or never on it), in the seat, then in the launcher again
    for (let t = from + rode; t <= last; t++) {
      const i = aim.ticks.indexOf(t)
      aim.relative[i] = 1
      aim.camPos.set(t < from + 25 ? [0, 0.57, 3.03] : [1.29, -0.27, 1.16], i * 3)
    }
    const match = buildMatch(replay)
    assert.equal(match.launches.find((l) => l.track === track)!.left, rode ? from + rode - 1 : -1)
    const rigs = new Rigs()
    const c = { world: new ReplayWorld(replay, match), dt: 1 / 60, jumped: false, width: 1600, height: 900, fov: 63, seaLevel: 0, heightAt: () => -100, blockedAt: () => Infinity, killerOf: () => null, user: { yaw: 0, pitch: 0, zoom: 1 } as OrbitInput }
    for (let tick = from; tick < last; tick += 0.5) {
      const frame = makeFrame()
      assert.ok(rigs.pov(track!.owner, { ...c, tick }, frame))
      const at = tick - from
      assert.equal(frame.label, at < rode ? 'TV missile' : at < 25 ? 'Gunner' : 'TV launcher', `rode ${rode}, tick ${at}`)
      assert.equal(frame.riding !== null, at < rode)
    }
  }
})

test('a gunner is on their missile in a flight of a few ticks too, and its explosion is white while an earlier one flies on', () => {
  const replay = createMockReplay()
  const { track } = buildMatch(replay).launches.find((l) => l.kind === 'tv' && l.track && l.track.ticks.length > 40)!
  const i = replay.projectiles.indexOf(track!)
  const cut = { ...track!, ticks: track!.ticks.subarray(0, 6), pos: track!.pos.subarray(0, 18), rot: track!.rot.subarray(0, 18) }
  const aim = replay.aims.find((x) => x.player === track!.owner)!
  for (const [k, tick] of [...cut.ticks].entries()) {
    const at = aim.ticks.indexOf(tick)
    aim.relative[at] = 1
    // As recorded: the camera is a metre from the missile from the launch on
    aim.camPos.set([1.29, -0.27, [4, 7, 10.2, 13.9, 17.9, 22.1][k]], at * 3)
  }
  const match = buildMatch({ ...replay, projectiles: replay.projectiles.with(i, cut) })
  const launch = match.launches.find((l) => l.track === cut)!
  assert.equal(launch.left, launch.end)

  const flash = new Flash([{ ...launch, start: launch.start - 30, end: launch.end + 60 }, launch], () => true)
  flash.update(launch.end, new Vector3(1e4, 0, 0), false, launch.owner)
  assert.equal(flash.mesh.visible, true)
  flash.dispose()
})

test("a TV missile's explosion is white for the gunner who was on it until then, not for one who had left it", () => {
  // Leaves it this many ticks before the end; -1 stays
  for (const early of [-1, 1, 20]) {
    const replay = createMockReplay()
    const { track } = buildMatch(replay).launches.find((l) => l.kind === 'tv' && l.track && l.track.ticks.length > 40)!
    const last = track!.ticks[track!.ticks.length - 1]
    const aim = replay.aims.find((x) => x.player === track!.owner)!
    for (let t = last - early + 1; early > 0 && t <= last; t++) {
      const i = aim.ticks.indexOf(t)
      aim.relative[i] = 1
      aim.camPos.set([0, 0.57, 3.03], i * 3)
    }
    const match = buildMatch(replay)
    const launch = { ...match.launches.find((l) => l.track === track)!, outcome: 'terrain' as Launch['outcome'] }
    const c = { world: new ReplayWorld(replay, match), tick: 0, dt: 0, jumped: true, width: 1600, height: 900, fov: 63, seaLevel: 0, heightAt: () => -100, blockedAt: () => Infinity, killerOf: () => null, user: { yaw: 0, pitch: 0, zoom: 1 } as OrbitInput }
    assert.equal(rodeToTheEnd(launch, c), early < 0, `${early} ticks early`)
    // Who right-clicks as they hit a helicopter still sees it
    for (const outcome of ['kill', 'hit'] as const) assert.equal(rodeToTheEnd({ ...launch, outcome }, c), early < 20, `${outcome}, ${early} ticks early`)

    const flash = new Flash([launch], (l) => rodeToTheEnd(l, c))
    const at = missilePose(launch, launch.end, c.world, makePose()).position
    const far = at.clone().add(new Vector3(300, 0, 0))
    const white = (eye: Vector3, tv: boolean, watching: number) => {
      flash.update(launch.end, eye, tv, watching)
      return flash.mesh.visible
    }
    assert.equal(white(far, false, launch.owner), early < 0, `their own view, ${early} ticks early`)
    assert.equal(white(far, false, -1), false, 'anybody else far away')
    assert.equal(white(at, true, -1), true, "the missile's own picture")
    flash.dispose()
  }
})

/** A flight the server turns in bursts, and what a client that sees it `lag` ticks late sends while its gunner holds fire */
function steeredFlight(lag: number, crosshair: (tick: number) => { x: number; y: number }, held: (tick: number) => boolean) {
  const n = 120
  const first = 1000
  const pos = new Float32Array(n * 3)
  const rot = new Float32Array(n * 3)
  const at = [120, 230, -60]
  let [yaw, pitch] = [170, 3]
  for (let i = 0; i < n; i++) {
    pos.set(at, i * 3)
    rot.set([yaw > 180 ? yaw - 360 : yaw, pitch, 0], i * 3)
    const c = crosshair(first + i)
    if (i % 2) yaw += (c.x * 216 * 2) / 30
    if (i % 2) pitch += (c.y * 216 * 2) / 30
    const forward = vecToWorld([0, 0, 1]).applyQuaternion(rotToQuaternion([yaw, pitch, 0]))
    at[0] += forward.x * 4
    at[1] += forward.y * 4
    at[2] -= forward.z * 4
  }
  const flight = { id: 77, template: 'agm114_hellfire_tv', owner: 3, ticks: Int32Array.from({ length: n }, (_, i) => first + i), pos, rot }

  // The client: the viewer's own chase camera, drawn five times a tick
  const [state, pose] = [new ChaseState(), { position: new Vector3(), quaternion: new Quaternion(), fov: 0 }]
  const [ticks, eye, dir]: number[][] = [[], [], []]
  for (let step = 0; step < (n - 1) * 5; step++) {
    const i = Math.floor(step / 5)
    const u = (step % 5) / 5
    const position = vecToWorld(Array.from({ length: 3 }, (_, a) => pos[i * 3 + a] + (pos[i * 3 + 3 + a] - pos[i * 3 + a]) * u))
    const rotation = rotToQuaternion(Array.from(rot.subarray(i * 3, i * 3 + 3))).slerp(rotToQuaternion(Array.from(rot.subarray(i * 3 + 3, i * 3 + 6))), u)
    chaseCamera(state, 'missile', position, rotation, MISSILE_CAMERA, false, 1 / 150, -1000, pose)
    const seen = first + step / 5
    if (step % 5 || !held(seen)) continue
    const c = crosshair(seen)
    const h = 2 * Math.tan(0.3)
    const to = new Vector3(c.x * h, -c.y * h, -1).applyQuaternion(pose.quaternion).normalize()
    ticks.push(seen + lag)
    eye.push(pose.position.x, pose.position.y, -pose.position.z)
    dir.push(to.x, to.y, -to.z)
  }
  const aim = { player: 3, ticks: Int32Array.from(ticks), eye: Float32Array.from(eye), dir: Float32Array.from(dir), distance: new Float32Array(ticks.length).fill(300) }
  return { flight, aim }
}

test('the TV crosshair is where the gunner had it, at the moment they saw it', () => {
  const crosshair = (t: number) => ({ x: 0.17 * Math.sin((t - 1000) / 14), y: 0.12 * Math.sin((t - 1000) / 9 + 1) })
  for (const lag of [0, 3, 9]) {
    const { flight, aim } = steeredFlight(lag, crosshair, () => true)
    const points = crosshairPoints(flight, [aim])!
    assert.ok(points.ticks.length > 100)
    points.ticks.forEach((t, i) => {
      const c = crosshair(t)
      assert.ok(Math.hypot(points.x[i] - c.x, points.y[i] - c.y) < 0.012, `lag ${lag}, tick ${t}: ${points.x[i]}/${points.y[i]} for ${c.x}/${c.y}`)
    })
    const cursors = new TvCursors([aim])
    for (let t = 1003; t < 1115; t += 0.5) {
      const [seen, c] = [cursors.at(flight, t), crosshair(t)]
      assert.ok(Math.hypot(seen.x - c.x, seen.y - c.y) < 0.012, `lag ${lag}, tick ${t}: ${seen.x}/${seen.y} for ${c.x}/${c.y}`)
    }
  }
})

test('the TV crosshair stands still while fire is not held, and is estimated when nothing was sent', () => {
  const crosshair = (t: number) => ({ x: t < 1050 ? 0.1 : -0.1, y: 0 })
  const { flight, aim } = steeredFlight(4, crosshair, (t) => t < 1040 || t > 1070)
  const cursors = new TvCursors([aim])
  assert.ok(Math.abs(cursors.at(flight, 1050).x - 0.1) < 0.012)
  assert.ok(Math.abs(cursors.at(flight, 1065).x - 0.1) < 0.012)
  assert.ok(Math.abs(cursors.at(flight, 1080).x + 0.1) < 0.012)
  // What comes once the missile has exploded, with the camera still there, moves nothing
  const [x, y, z] = aim.dir.subarray(aim.dir.length - 3)
  const after = { ...aim, ticks: Int32Array.of(...aim.ticks, 1125), eye: Float32Array.of(...aim.eye, ...flight.pos.subarray(119 * 3)), dir: Float32Array.of(...aim.dir, x, y + 0.2, z) }
  assert.deepEqual(crosshairPoints(flight, [after]), crosshairPoints(flight, [aim]))
  // Another player's, or of another time, is not this one's
  for (const other of [{ ...aim, player: 4 }, { ...aim, ticks: aim.ticks.map((t) => t + 5000) }]) {
    assert.equal(crosshairPoints(flight, [other]), null)
    assert.deepEqual(new TvCursors([other]).at(flight, 1030), estimatedCursor(flight, 1030))
  }
  // A picture twice as wide as it is high shows less from top to bottom
  assert.ok(cursors.at(flight, 1030, 0.5).x > 0.11)
})

test('the estimated TV cursor moves smoothly although the server steers in bursts', () => {
  // Every second tick has all the turning of two, as with a real player: 10 a second to the right, then as much to the left
  const n = 90
  const rot = new Float32Array(n * 3)
  for (let i = 1; i < n; i++) {
    const rate = i <= 6 ? 0 : (i % 2 ? 20 : 0) * (i < 50 ? 1 : -1)
    rot.set([rot[i * 3 - 3] + rate / 30, rot[i * 3 - 2] + (i <= 6 ? 0 : 1.7 / 30), 0], i * 3)
  }
  const track = { ticks: Int32Array.from({ length: n }, (_, i) => 1000 + i), rot }
  assert.deepEqual(estimatedCursor(track, 990), { x: 0, y: 0 })
  assert.ok(Math.abs(estimatedCursor(track, 1030).x - 10 / 216) < 0.002)
  assert.ok(Math.abs(estimatedCursor(track, 1075).x + 10 / 216) < 0.002)
  assert.ok(Math.abs(estimatedCursor(track, 1030).y) < 0.001)
  let last = estimatedCursor(track, 1000).x
  for (let t = 1000.5; t < 1089; t += 0.5) {
    const { x } = estimatedCursor(track, t)
    assert.ok(Math.abs(x - last) < 0.009, `${t}: ${x - last}`)
    last = x
  }
})

test('a rotor turns with a pilot, runs on for a moment after a jump and stops in three seconds', () => {
  const replay = createMockReplay()
  const match = buildMatch(replay)
  const world = new ReplayWorld(replay, match)
  const pilot = replay.playerTracks.find((t) => t.id === 0)!
  const i = pilot.ticks.findIndex((_, k) => k > 600 && pilot.life[k] !== 0 && pilot.seat[k] === 0)
  const [root, tick] = [pilot.root[i], pilot.ticks[i]]
  const track = world.vehicleAt(root, tick)!.track
  assert.deepEqual(world.rotor(track, tick), { speed: 1, running: true })
  // Out of it from here on, once standing and once flying
  for (let k = i; k < pilot.ticks.length; k++) if (pilot.root[k] === root) pilot.seat[k] = 255
  for (const flying of [false, true]) {
    for (let k = 0; k < track.ticks.length; k++) track.pos.set([flying ? k : 0, 100, 0], k * 3)
    const left = new ReplayWorld(replay, match)
    const stops = tick - 1 + (flying ? 150 : 0)
    assert.equal(left.rotor(track, stops).running, true)
    assert.equal(left.rotor(track, stops + 2).running, false)
    assert.ok(Math.abs(left.rotor(track, stops + 45).speed - 0.5) < 0.02)
    assert.deepEqual(left.rotor(track, stops + 95), { speed: 0, running: false })
  }
  // Shot down, and a new one soon after
  track.health[track.ticks.indexOf(tick + 1)] = 0
  assert.deepEqual(new ReplayWorld(replay, match).rotor(track, tick + 20), { speed: 0, running: false })
})

test('a drag does not jump when the pointer is locked', () => {
  const g = globalThis as unknown as Record<string, unknown>
  const dom = { requestPointerLock: () => void (doc.pointerLockElement = dom) }
  const doc = { pointerLockElement: null as unknown, addEventListener() {}, removeEventListener() {}, exitPointerLock: () => void (doc.pointerLockElement = null) }
  g.document = doc
  g.screen = { availWidth: 2000, availHeight: 1000 }
  try {
    const drag = new Drag(dom as unknown as HTMLElement, true)
    const move = (timeStamp: number, clientX: number, movementX = 0) => drag.step({ timeStamp, clientX, clientY: 500, screenX: clientX, screenY: 500, movementX, movementY: 0, pointerType: 'mouse' } as PointerEvent).x
    drag.start({ timeStamp: 0, clientX: 1600, clientY: 500 } as PointerEvent)
    assert.equal(move(16, 1620), 20)
    assert.equal(doc.pointerLockElement, null)
    assert.equal(move(32, 1710), 90)
    assert.equal(doc.pointerLockElement, dom)
    // The move that was under way, measured from the middle of the window, then the real ones
    assert.equal(move(48, 1710, 720), 90)
    assert.equal(move(64, 1710, 85), 85)
    assert.equal(move(80, 1710, -4), -4)
    // Long after it a flick is a flick
    assert.equal(move(600, 1710, 300), 300)
    drag.end()
    assert.equal(doc.pointerLockElement, null)
  } finally {
    delete g.document
    delete g.screen
  }
})
