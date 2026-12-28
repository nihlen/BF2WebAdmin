import { Quaternion, Vector3 } from 'three'
import { rotToQuaternion } from '../viewer/coords.ts'
import { indexAt, presentAt, samplePosition } from './track.ts'
import { type MissileTrace, type PlayerTrack, type ProjectileTrack, type Replay, type ReplayEvent, type ReplayPlayer, type ReplayRound, type ReplaySummary, TICK_RATE, type VehicleTrack } from './types.ts'

// What the player shows of a replay beyond its tracks: the two crews (followed by their players when the teams swap),
// the rounds with the score, the kills, every TV missile and rocket with what became of it, and the dead time between
// rounds. Computed once from the Replay; no three.js scene in here.

export type CrewIndex = 0 | 1
export type EventOf<K extends ReplayEvent['k']> = Extract<ReplayEvent, { k: K }>

export const isTv = (template: string) => /tv$/i.test(template)
export const isRocket = (template: string) => /hydra|s8|rocket/i.test(template)
export const isHeli = (template: string) => /^(ahe|the|she)_/i.test(template)
export const isAttackHeli = (template: string) => /^ahe_(ah1z|z10|havoc)$/i.test(template)

/** The gunner's TV launcher reloads its one missile in 6.65 s (measured on the server) */
export const TV_RELOAD_TICKS = Math.round(6.65 * TICK_RATE)

/** ids: the player ids they had, each for a while: the game gives a leaver's id to the next who joins */
export type CrewMember = { key: string; name: string; hash: string; country: string | null; bot: boolean; ids: { id: number; from: number; to: number }[]; seat: number }

export type Crew = { index: CrewIndex; name: string; members: CrewMember[] }

export type RoundInfo = {
  index: number
  number: number
  start: number
  end: number
  /** Without a result: the recording ended first, or the round was dropped */
  open: boolean
  /** The team each crew plays this round */
  teams: [number, number]
  /** The crew that won, -1 a draw, null no result */
  winner: CrewIndex | -1 | null
  /** Rounds won before this one */
  before: [number, number]
  after: [number, number]
  source: ReplayRound
}

export type Kill = {
  t: number
  /** The kill events of the same shot: usually the pilot and the gunner */
  events: EventOf<'kill'>[]
  attacker: number
  /** playerKey of the attacker, null none */
  attackerKey: string | null
  /** The victims are on the other team */
  enemy: boolean
  /** It counts for the attacker: an enemy, during a round */
  counts: boolean
  victims: number[]
  crew: CrewIndex | null
  victimCrew: CrewIndex | null
  weapon: string
  round: number
  /** The launch that made it, an index into Match.launches, -1 none found */
  launch: number
}

export type LaunchOutcome = 'kill' | 'hit' | 'object' | 'terrain' | 'miss' | 'unknown'

export type Launch = {
  index: number
  kind: 'tv' | 'rocket'
  start: number
  /** The last tick of its flight */
  end: number
  owner: number
  /** The last tick its gunner's camera was on it: they can leave it, never get back on it. -1: never, as a bot's */
  left: number
  crew: CrewIndex | null
  round: number
  track: ProjectileTrack | null
  trace: MissileTrace | null
  outcome: LaunchOutcome
  /** The vehicle it hit, 0 none */
  hitRoot: number
  /** The tick the impact is shown at, -1 none */
  impact: number
  lagMs: number
  /** The trace's targets with an enemy in them at the launch */
  targets: number[]
  /** Closest to the enemy: metres to where the server tested it (blue) and to where it was (red), at a tick. From the
   *  helicopter's centre until hull.ts has measured it from the hull, then with the hull's nearest point in the world */
  closest: { tick: number; root: number; target: number; tested: number; current: number; hull: boolean; point: [number, number, number] | null } | null
}

export type Match = {
  crews: [Crew, Crew]
  rounds: RoundInfo[]
  kills: Kill[]
  launches: Launch[]
  /** The number of the first round when the recording started later in the match: the score counts from there, 0 from the start */
  scoreFrom: number
  marks: { t: number; label: string }[]
  dead: { from: number; to: number }[]
  /** The largest span of ticks with a helicopter in it: what the player opens at */
  firstAction: number
}

/** The hit points a damage event took: a missile's 6000 damage takes what was left */
export function damageTaken(e: EventOf<'damage'>, replay: Replay) {
  if (e.amount <= e.max) return Math.min(e.amount, e.max)
  let left = e.max
  for (const x of replay.events) {
    if (x === e) break
    if (x.k === 'damage' && x.root === e.root && x.t > e.t - 60 * 60 * TICK_RATE && x.hp > 0) left = x.hp
    if (x.k === 'destroyed' && x.root === e.root) left = e.max
  }
  return Math.min(e.amount, left)
}

/** A player over the whole match: a bot has no key hash of its own */
export const playerKey = (p: { hash: string; name: string; bot?: boolean }) => (p.hash && !p.bot ? p.hash : `name:${p.name}`)

export function playerById(replay: Replay, id: number, tick: number): ReplayPlayer | undefined {
  let best: ReplayPlayer | undefined
  const away = (p: ReplayPlayer) => Math.max(p.from - tick, tick - p.to)
  for (const p of replay.players) {
    if (p.id !== id) continue
    if (away(p) <= 0) return p
    if (!best || away(p) < away(best)) best = p
  }
  return best
}

/** The id a crew's player has at tick, -1 when they are not on the server */
export const memberId = (member: CrewMember, tick: number) => member.ids.find((x) => tick >= x.from && tick <= x.to)?.id ?? -1

/** The team a player is on at tick (or was last on before it), 0 unknown */
export function teamAt(replay: Replay, id: number, tick: number) {
  let team = 0
  let last = -Infinity
  for (const t of replay.playerTracks) {
    if (t.id !== id) continue
    const i = indexAt(t.ticks, tick)
    if (i < 0 || t.ticks[i] <= last) continue
    last = t.ticks[i]
    team = t.team[i]
  }
  return team
}

/** The crew a player belongs to, whoever has the id at tick */
export function crewIndexOf(replay: Replay, crews: readonly Crew[], id: number, tick: number): CrewIndex | null {
  const player = id < 0 ? undefined : playerById(replay, id, tick)
  if (!player) return null
  const key = playerKey(player)
  return crews.find((c) => c.members.some((m) => m.key === key))?.index ?? null
}

/** Whether two players are on different teams at tick. Without teams in the recording: in different crews */
export function areEnemies(replay: Replay, crews: readonly Crew[], a: number, b: number, tick: number) {
  if (a < 0 || b < 0 || a === b) return false
  const teams = [teamAt(replay, a, tick), teamAt(replay, b, tick)]
  if (teams.every((t) => t === 1 || t === 2)) return teams[0] !== teams[1]
  const [one, two] = [a, b].map((id) => crewIndexOf(replay, crews, id, tick))
  return one !== null && two !== null && one !== two
}

/** The round a kill, a shot or a flight at tick counts for. Between the rounds nothing does; without rounds everything (-1) */
export function countedRound(match: Pick<Match, 'rounds'>, tick: number) {
  return match.rounds.length ? (match.rounds.findLast((r) => tick >= r.start && tick <= r.end + 3 * TICK_RATE)?.index ?? null) : -1
}

export const playerName = (replay: Replay, id: number, tick: number) => (id < 0 ? '' : (playerById(replay, id, tick)?.name ?? `#${id}`))

/** A clan tag is written before the name with a space ("=PRE= name"): the name alone fits the panels */
export const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/)
  return parts.length > 1 ? parts.slice(1).join(' ') : name
}

export function vehicleTrackAt(replay: Replay, id: number, tick: number): VehicleTrack | null {
  for (const v of replay.vehicles) if (v.id === id && presentAt(v.ticks, tick) >= 0) return v
  return null
}

function playerSample(tracks: PlayerTrack[], id: number, tick: number) {
  for (const t of tracks) {
    if (t.id !== id) continue
    const i = presentAt(t.ticks, tick)
    if (i >= 0) return { track: t, i }
  }
  return null
}

function buildCrews(replay: Replay): [Crew, Crew] {
  const crews: [Crew, Crew] = [{ index: 0, name: '', members: [] }, { index: 1, name: '', members: [] }]
  const add = (crew: Crew, key: string, name: string, seat: number) => {
    const known = crew.members.find((m) => m.key === key)
    if (known) {
      if (known.seat < 0) known.seat = seat
      return
    }
    const player = replay.players.find((p) => playerKey(p) === key)
    crew.members.push({
      key,
      name,
      hash: player?.hash ?? '',
      country: player?.country ?? null,
      bot: player?.bot ?? false,
      ids: replay.players.filter((p) => playerKey(p) === key).map(({ id, from, to }) => ({ id, from, to })),
      seat,
    })
  }

  const keyOf = (p: { id: number; name: string; hash: string }) => {
    return roundPlayerKey(replay.players, p)
  }
  for (const round of replay.rounds) {
    // The crews of the first round are on team 2 (left, blue) and team 1; later rounds follow their players
    const sides: [typeof round.players, typeof round.players] = [round.players.filter((p) => p.team === 2), round.players.filter((p) => p.team === 1)]
    const overlap = (side: 0 | 1, crew: CrewIndex) => sides[side].filter((p) => crews[crew].members.some((m) => m.key === keyOf(p))).length
    const swapped = overlap(0, 1) + overlap(1, 0) > overlap(0, 0) + overlap(1, 1)
    sides.forEach((players, side) => {
      const crew = crews[(swapped ? 1 - side : side) as CrewIndex]
      for (const p of [...players].sort((a, b) => a.seat - b.seat)) add(crew, keyOf(p), p.name, p.seat)
    })
  }
  if (!crews[0].members.length && !crews[1].members.length) {
    // No rounds: whoever flew, by the team they were on most
    for (const player of replay.players) {
      const count = [0, 0, 0]
      let seat = -1
      for (const t of replay.playerTracks) {
        if (t.id !== player.id) continue
        for (let i = 0; i < t.ticks.length; i += 15) {
          if (t.ticks[i] < player.from || t.ticks[i] > player.to || !(t.flags[i] & 1)) continue
          count[t.team[i]]++
          if (seat < 0 && t.seat[i] < 2) seat = t.seat[i]
        }
      }
      if (count[1] + count[2] > 0) add(crews[count[2] >= count[1] ? 0 : 1], playerKey(player), player.name, seat)
    }
  }
  for (const crew of crews) {
    crew.members.sort((a, b) => (a.seat < 0 ? 9 : a.seat) - (b.seat < 0 ? 9 : b.seat))
  }
  const names = crewNames(
    crews.map((c) => c.members.slice(0, 2).map((m) => m.name)),
    [replay.head.team2 || 'Blue', replay.head.team1 || 'Red'],
  )
  crews.forEach((c, i) => (c.name = names[i]))
  return crews
}

/** When an open round was over: the first tick with nobody of one crew alive in it, or its last possible one */
function openRoundEnd(replay: Replay, round: ReplayRound, last: number) {
  const sides = [1, 2].map((team) => round.players.filter((p) => p.team === team).map((p) => p.id))
  if (sides.some((ids) => !ids.length)) return last
  const alive = (id: number, tick: number) => {
    const at = playerSample(replay.playerTracks, id, tick)
    return at !== null && at.track.life[at.i] === 1
  }
  // Not before both crews were there: the round can start a moment before they spawn
  let begun = false
  for (let tick = Math.max(round.startTick, replay.startTick); tick < last; tick += 3) {
    const standing = sides.map((ids) => ids.some((id) => alive(id, tick)))
    if (standing[0] && standing[1]) begun = true
    else if (begun) return tick
  }
  return last
}

export function buildMatch(replay: Replay): Match {
  const crews = buildCrews(replay)
  const crewOf = (id: number, tick: number) => crewIndexOf(replay, crews, id, tick)
  const enemies = (a: number, b: number, tick: number) => areEnemies(replay, crews, a, b, tick)

  // Rounds
  const score: [number, number] = [0, 0]
  const sorted = [...replay.rounds].sort((a, b) => a.startTick - b.startTick)
  const rounds = sorted.map((source, index): RoundInfo => {
    const next = Math.min(sorted[index + 1]?.startTick ?? replay.endTick, replay.endTick)
    const first = source.players.map((p) => ({ team: p.team, crew: crewOf(p.id, source.startTick) })).find((p) => p.crew !== null && (p.team === 1 || p.team === 2))
    const team0 = first ? (first.crew === 0 ? first.team : 3 - first.team) : 2
    const teams: [number, number] = [team0, 3 - team0]
    const winner = source.winner === -1 ? -1 : source.winner === 1 || source.winner === 2 ? ((source.winner === teams[0] ? 0 : 1) as CrewIndex) : null
    const before: [number, number] = [score[0], score[1]]
    if (winner === 0 || winner === 1) score[winner]++
    return {
      index,
      number: source.number || index + 1,
      start: source.startTick,
      end: source.endTick === null ? openRoundEnd(replay, source, next) : Math.min(source.endTick, next),
      open: winner === null,
      teams,
      winner,
      before,
      after: [score[0], score[1]],
      source,
    }
  })
  const roundAt = (tick: number) => {
    // A result can come a moment after the kill that made it, and a missile can land after the end
    const r = rounds.find((x) => tick >= x.start - TICK_RATE && tick <= x.end + 4 * TICK_RATE)
    return r ? r.index : -1
  }

  // Launches: a TV missile's or rocket's flight, with the server's trace of a TV missile
  const traces = new Set(replay.missiles)
  const launches: Launch[] = []
  const impacts = replay.events.filter((e): e is EventOf<'impact'> => e.k === 'impact')
  const makeLaunch = (track: ProjectileTrack | null, trace: MissileTrace | null) => {
    const template = track?.template ?? trace?.template ?? ''
    const start = track ? track.ticks[0] : trace!.firstTick
    let end = track ? track.ticks[track.ticks.length - 1] : trace!.firstTick + trace!.length - 1
    const owner = track?.owner ?? trace!.shooter
    const crew = crewOf(owner, start)
    const launch: Launch = {
      index: -1,
      kind: isTv(template) ? 'tv' : 'rocket',
      start,
      end,
      owner,
      left: track && isTv(template) ? lastRidden(replay, track) : -1,
      crew,
      round: roundAt(start),
      track,
      trace,
      outcome: 'unknown',
      hitRoot: 0,
      impact: -1,
      lagMs: 0,
      targets: trace ? enemyTargets(replay, trace, enemies) : [],
      closest: null,
    }
    const impact = impacts.find((e) => e.id === (track?.id ?? trace!.id) && e.t >= start && e.t <= end + 15)
    if (impact) {
      // Not a hit: the end of its flight, nothing to look at
      if (impact.hit) launch.impact = Math.max(impact.t, start)
      launch.outcome = impact.hit ? 'hit' : 'miss'
      launch.hitRoot = impact.root
    }
    if (trace) {
      const lags = [...trace.lag].sort((a, b) => a - b)
      launch.lagMs = lags[lags.length >> 1] ?? 0
      const collision = trace.collisions[0]
      if (collision) {
        // Tick k's sweep ends where the sample of tick k + 1 has the missile (viewer/scene.ts, missileSample)
        launch.impact = Math.min(collision.tick + 1, trace.firstTick + trace.length - 1)
        const onTarget = collision.kind === 'object' && isHeli(collision.rootTemplate) && ridersOf(replay, collision.root, trace.firstTick).some((id) => enemies(owner, id, trace.firstTick))
        launch.hitRoot = collision.kind === 'object' ? collision.root : 0
        launch.outcome = collision.kind === 'terrain' ? 'terrain' : onTarget ? 'hit' : 'object'
      } else if (trace.outcome === 'terrain') launch.outcome = 'terrain'
      else if (trace.outcome === 'miss' && launch.outcome === 'unknown') launch.outcome = 'miss'
      if (launch.impact >= 0) end = launch.end = Math.max(start, Math.min(end, launch.impact))
      launch.closest = closestApproach(replay, trace, launch.targets, launch.end)
    } else if (launch.impact < 0) launch.outcome = 'miss'
    launches.push(launch)
  }
  for (const track of replay.projectiles) {
    if (!track.ticks.length) continue
    const first = track.ticks[0]
    const last = track.ticks[track.ticks.length - 1]
    let trace: MissileTrace | null = null
    for (const m of traces) if (m.id === track.id && m.firstTick <= last && m.firstTick + m.length >= first - 2) trace = m
    if (trace) traces.delete(trace)
    makeLaunch(track, trace)
  }
  for (const trace of traces) if (trace.length > 0) makeLaunch(null, trace)
  launches.sort((a, b) => a.start - b.start)
  launches.forEach((l, i) => (l.index = i))

  // Kills: the events of one shot together
  const kills: Kill[] = []
  for (const e of replay.events) {
    if (e.k !== 'kill') continue
    // Two crews that die in one collision are two kills
    const victimCrew = crewOf(e.victim, e.t)
    const enemy = enemies(e.attacker, e.victim, e.t)
    const last = kills.findLast((k) => e.t - k.t <= TICK_RATE && k.attacker === e.attacker && k.weapon === e.weapon && k.victimCrew === victimCrew && k.enemy === enemy)
    if (last) {
      last.events.push(e)
      last.victims.push(e.victim)
      continue
    }
    const attacker = e.attacker < 0 ? undefined : playerById(replay, e.attacker, e.t)
    kills.push({
      t: e.t, events: [e], attacker: e.attacker, attackerKey: attacker ? playerKey(attacker) : null, enemy, counts: enemy && countedRound({ rounds }, e.t) !== null,
      victims: [e.victim], crew: crewOf(e.attacker, e.t), victimCrew, weapon: e.weapon, round: roundAt(e.t), launch: -1,
    })
  }
  for (const kill of kills) {
    let best = -1
    for (const l of launches) {
      if (l.owner !== kill.attacker || (l.kind === 'tv') !== isTv(kill.weapon) || l.start > kill.t) continue
      if (l.kind === 'rocket' && !isRocket(kill.weapon)) continue
      const at = l.impact >= 0 ? l.impact : l.end
      if (Math.abs(at - kill.t) > 1.5 * TICK_RATE) continue
      if (best < 0 || Math.abs(at - kill.t) < Math.abs((launches[best].impact >= 0 ? launches[best].impact : launches[best].end) - kill.t)) best = l.index
    }
    kill.launch = best
    if (best >= 0 && kill.enemy) launches[best].outcome = 'kill'
  }

  const marks = replay.events.flatMap((e) => (e.k === 'mark' ? [{ t: e.t, label: e.label || 'Bookmark' }] : []))

  // Dead time: from a while after each round to just before the next
  const dead: { from: number; to: number }[] = []
  const lead = 3 * TICK_RATE
  const tail = 6 * TICK_RATE
  let from = replay.startTick
  for (const r of rounds) {
    if (r.start - lead - from > 2 * TICK_RATE) dead.push({ from, to: r.start - lead })
    from = Math.max(from, r.end + tail)
  }
  if (rounds.length && replay.endTick - from > 2 * TICK_RATE) dead.push({ from, to: replay.endTick })

  return { crews, rounds, kills, launches, scoreFrom: scoreStart(replay.rounds), marks, dead, firstAction: rounds[0] ? Math.max(rounds[0].start - lead, replay.startTick) : firstFlight(replay) }
}

/** The first round's number when the recording has not the match's first rounds, else 0 */
export function scoreStart(rounds: ReplayRound[]) {
  const first = rounds.reduce((n, r) => Math.min(n, r.number || 1), Infinity)
  return Number.isFinite(first) && first > 1 ? first : 0
}

/** It passed the enemy this near without hitting: worth a look at the pass, not at where it ended */
const NEAR_PASS = 20

export const passedNear = (l: Launch) => l.outcome !== 'hit' && l.outcome !== 'kill' && l.closest !== null && l.closest.tested < NEAR_PASS && l.closest.tick > l.start + 5

export const hitTarget = (l: Launch) => l.outcome === 'hit' || l.outcome === 'kill'

const _turn = [new Quaternion(), new Quaternion()]

/** The last tick its gunner turned a missile: one that flies on without them keeps its direction to the end */
export function steeredUntil({ track, start, end }: Launch) {
  if (!track) return end
  const { ticks, rot } = track
  const at = (i: number, out: Quaternion) => rotToQuaternion([rot[i * 3], rot[i * 3 + 1], rot[i * 3 + 2]], out)
  let i = ticks.length - 1
  while (i > 0 && (ticks[i] > end || at(i, _turn[0]).angleTo(at(i - 1, _turn[1])) < 0.001)) i--
  return Math.max(ticks[i], start)
}

/**
 * Until when a missile is worth riding: to its hit, else until just after it passed its target, or until its gunner left
 * it when it came near nobody
 */
export function rideEnd(l: Launch) {
  if (hitTarget(l)) return l.end
  let until = l.end
  if (passedNear(l)) until = l.closest!.tick + 0.6 * TICK_RATE
  else {
    const turned = steeredUntil(l)
    if (l.end - turned > 0.6 * TICK_RATE) until = turned + 0.25 * TICK_RATE
  }
  return Math.round(Math.min(Math.max(until, l.start + 1.2 * TICK_RATE), l.end))
}

/** The camera of a gunner on their missile is this far from the helicopter, metres: in the launcher it is beside the seat */
const OFF_SEAT = 6
/** This long after a launch a gunner's recorded camera is settled: on the missile, or a bot's back in the launcher */
export const LAUNCH_TICKS = 8
/** And in the first of them a bot's swings out as far as a player's, on its way back to the launcher */
const SWING_TICKS = 3

/** A flight can be over before the camera is settled: one that hits at 20 m takes 5 ticks */
function lastRidden(replay: Replay, { owner, ticks }: ProjectileTrack) {
  const [first, last] = [ticks[0], ticks[ticks.length - 1]]
  for (const aim of replay.aims) {
    if (aim.player !== owner) continue
    for (let i = indexAt(aim.ticks, last); i >= 0 && aim.ticks[i] >= first + SWING_TICKS; i--) {
      if (aim.relative[i] === 1 && aim.flags[i] & 1 && Math.hypot(aim.camPos[i * 3], aim.camPos[i * 3 + 1], aim.camPos[i * 3 + 2]) > OFF_SEAT) return aim.ticks[i]
    }
  }
  return -1
}

/** The tick a launch is about: its hit, or its closest approach, or where it ended */
export function launchKeyTick(l: Launch) {
  if (l.impact >= 0 && !passedNear(l)) return l.impact
  return Math.round(l.closest?.tick ?? l.end)
}

/** The ids of the players in a vehicle at tick */
export function ridersOf(replay: Replay, root: number, tick: number) {
  return replay.playerTracks.flatMap((p) => {
    const i = presentAt(p.ticks, tick)
    return i >= 0 && p.flags[i] & 1 && p.root[i] === root ? [p.id] : []
  })
}

function firstFlight(replay: Replay) {
  let first = Infinity
  for (const v of replay.vehicles) if (isAttackHeli(v.template) && v.ticks.length > TICK_RATE) first = Math.min(first, v.ticks[0])
  return Number.isFinite(first) ? first : replay.startTick
}

/** The least distance between the missile's segment and a target's segment over one tick, both moving evenly */
function segmentApproach(a0: ArrayLike<number>, i0: number, a1: ArrayLike<number>, i1: number, b0: ArrayLike<number>, j0: number, b1: ArrayLike<number>, j1: number) {
  const r = [0, 1, 2].map((c) => a0[i0 * 3 + c] - b0[j0 * 3 + c])
  const d = [0, 1, 2].map((c) => a1[i1 * 3 + c] - b1[j1 * 3 + c] - r[c])
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
  const u = dd > 0 ? Math.min(Math.max(-(r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / dd, 0), 1) : 0
  return { u, distance: Math.hypot(r[0] + d[0] * u, r[1] + d[1] * u, r[2] + d[2] * u) }
}

/** Only what the enemy flies: not the shooter's own, which the missile leaves at a metre, nor a parked one */
function enemyTargets(replay: Replay, trace: MissileTrace, enemies: (a: number, b: number, tick: number) => boolean) {
  return trace.targets.flatMap((target, index) => (isHeli(target.template) && ridersOf(replay, target.root, trace.firstTick).some((id) => enemies(trace.shooter, id, trace.firstTick)) ? [index] : []))
}

function closestApproach(replay: Replay, trace: MissileTrace, targets: number[], end: number): Launch['closest'] {
  let best: Launch['closest'] = null
  targets.forEach((index) => {
    const target = trace.targets[index]
    const vehicle = vehicleTrackAt(replay, target.root, trace.firstTick)
    for (let k = 1; k < trace.length && trace.firstTick + k <= end; k++) {
      const tested = segmentApproach(trace.pos, k - 1, trace.pos, k, target.testedPos, k - 1, target.testedPos, k - 1)
      if (best && tested.distance >= best.tested) continue
      const tick = trace.firstTick + k - 1 + tested.u
      let current = tested.distance
      const v = vehicle ? presentAt(vehicle.ticks, trace.firstTick + k) : -1
      if (vehicle && v >= 0) {
        // Between its samples when that tick's is missing
        samplePosition(vehicle.ticks, vehicle.pos, v, trace.firstTick + k, _red)
        const red = [_red.x, _red.y, -_red.z]
        current = segmentApproach(trace.pos, k - 1, trace.pos, k, red, 0, red, 0).distance
      }
      best = { tick, root: target.root, target: index, tested: tested.distance, current, hull: false, point: null }
    }
  })
  return best
}

const _red = new Vector3()

/** Where a round is in the match by its number, -1 nowhere. One that was dropped has the number of the one played for it */
export function roundByNumber(match: Pick<Match, 'rounds'>, number: number) {
  const played = match.rounds.findLastIndex((r) => r.number === number && !r.open)
  return played >= 0 ? played : match.rounds.findLastIndex((r) => r.number === number)
}

/** The round shown at tick: the one running, or the last one that ended (the first before any) */
export function roundIndexAt(match: Match, tick: number) {
  let index = -1
  for (const r of match.rounds) {
    if (tick < r.start) break
    index = r.index
  }
  return index
}

/** Rounds won by each crew at tick */
export function scoreAt(match: Match, tick: number): [number, number] {
  let score: [number, number] = [0, 0]
  for (const r of match.rounds) {
    if (r.end > tick) break
    if (!r.open) score = r.after
  }
  return score
}

/** A player's current vehicle track and state */
export function playerStateAt(replay: Replay, id: number, tick: number) {
  return playerSample(replay.playerTracks, id, tick)
}

/** A round's player over the whole match (the bots have no key hash of their own: the replay's players say who is one) */
const roundPlayerKey = (players: ReplayPlayer[], p: { id: number; name: string; hash: string }) => playerKey(players.find((x) => x.id === p.id && (x.name === p.name || (!!x.hash && x.hash === p.hash))) ?? p)

/** A replay in the list: its two crews with their score, from the summary's rounds. Without rounds nobody knows who
 *  played whom: the crews are empty */
export function summaryCrews(summary: Pick<ReplaySummary, 'rounds' | 'players'>) {
  const keyOf = (p: ReplayRound['players'][number]) => roundPlayerKey(summary.players, p)
  const crews = ([2, 1] as const).map((team) => {
    const first = summary.rounds.find((r) => r.players.some((p) => p.team === team))
    const members = (first?.players ?? []).filter((p) => p.team === team).sort((a, b) => a.seat - b.seat)
    return { team, players: members.map((p) => p.name), keys: members.map(keyOf), score: 0, won: false, name: '' }
  })
  for (const round of summary.rounds) {
    if (round.winner !== 1 && round.winner !== 2) continue
    const winners = round.players.filter((p) => p.team === round.winner).map(keyOf)
    const count = crews.map((c) => winners.filter((n) => c.keys.includes(n)).length)
    crews[count[0] > count[1] || (count[0] === count[1] && round.winner === 2) ? 0 : 1].score++
  }
  const names = crewNames(crews.map((c) => c.players), ['US', 'CH'])
  crews.forEach((c, i) => {
    c.won = c.score > crews[1 - i].score
    c.name = names[i]
  })
  return crews
}

/** Whether a crew has anybody: a recording by hand can be of one player alone */
export const hasPlayers = (crew: Crew) => crew.members.length > 0

/** The names of the crews that played, for titles */
export const crewTitles = (match: Pick<Match, 'crews'>) => match.crews.filter(hasPlayers).map((c) => c.name)

/** Both crews' names. Two of one clan: with their pilot's name, which stays with them when the teams swap */
export function crewNames(players: string[][], fallbacks: [string, string]) {
  const names = players.map((p, i) => crewName(p, fallbacks[i]))
  if (names[0] !== names[1]) return names
  return names.map((name, i) => (players[i].length ? `${name} ${shortName(players[i][0])}` : `${name} ${['US', 'CH'][i]}`))
}

/** A crew's name: the clan tag its players share, else the players' own names */
export function crewName(players: string[], fallback: string) {
  if (!players.length) return fallback
  const tags = players.map((p) => p.trim().split(/\s+/)).map((parts) => (parts.length > 1 ? parts[0] : ''))
  // Every bot has the same tag: it names nobody
  if (/^\W*bot\W*$/i.test(tags[0])) return fallback
  if (tags[0] && tags.every((t) => t === tags[0])) return tags[0].replace(/^[^\w]+|[^\w]+$/g, '') || tags[0]
  return players.map(shortName).join(' & ')
}
