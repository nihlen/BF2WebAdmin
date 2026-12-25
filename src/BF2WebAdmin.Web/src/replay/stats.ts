import { areEnemies, countedRound, type CrewIndex, damageTaken, isRocket, isTv, type Match, playerById, playerKey } from './match.ts'
import { connected } from './track.ts'
import { type Replay, TICK_RATE } from './types.ts'

// The match's numbers per player and round, all computed from the replay. Averages count the time in the air only.

export type PlayerStats = {
  key: string
  name: string
  country: string | null
  crew: CrewIndex
  seat: number
  kills: number
  deaths: number
  tvShots: number
  tvHits: number
  rocketShots: number
  rocketHits: number
  gunRounds: number
  damageDealt: number
  damageTaken: number
  /** km/h */
  avgSpeed: number
  topSpeed: number
  /** Metres above the sea */
  avgAltitude: number
  flightSeconds: number
  avgPing: number
}

export type RoundStats = {
  index: number
  number: number
  seconds: number
  winner: CrewIndex | -1 | null
  tvShots: [number, number]
  damage: [number, number]
  /** What ended it: the weapon of the last kill */
  weapon: string
}

export type MatchStats = { players: PlayerStats[]; rounds: RoundStats[] }

export function computeStats(replay: Replay, match: Match, seaLevel = 141.4): MatchStats {
  const byKey = new Map<string, PlayerStats>()
  for (const crew of match.crews) {
    for (const m of crew.members) {
      byKey.set(m.key, {
        key: m.key, name: m.name, country: m.country, crew: crew.index, seat: m.seat,
        kills: 0, deaths: 0, tvShots: 0, tvHits: 0, rocketShots: 0, rocketHits: 0, gunRounds: 0,
        damageDealt: 0, damageTaken: 0, avgSpeed: 0, topSpeed: 0, avgAltitude: 0, flightSeconds: 0, avgPing: 0,
      })
    }
  }
  const statsOf = (id: number, tick: number) => {
    const player = id < 0 ? undefined : playerById(replay, id, tick)
    return player ? byKey.get(playerKey(player)) : undefined
  }
  // Warm-up shots and kills between the rounds do not count, unless there are no rounds at all
  const inRound = (tick: number) => countedRound(match, tick) !== null
  const enemies = (a: number, b: number, tick: number) => areEnemies(replay, match.crews, a, b, tick)
  const rounds = match.rounds.map((r): RoundStats => ({
    index: r.index, number: r.number, seconds: (r.end - r.start) / TICK_RATE, winner: r.winner, tvShots: [0, 0], damage: [0, 0], weapon: '',
  }))
  const roundAt = (tick: number) => rounds[countedRound(match, tick) ?? -1] as RoundStats | undefined

  for (const e of replay.events) {
    if (!('t' in e) || !inRound(e.t)) continue
    if (e.k === 'kill') {
      const victim = statsOf(e.victim, e.t)
      const attacker = statsOf(e.attacker, e.t)
      if (victim) victim.deaths++
      if (attacker && enemies(e.attacker, e.victim, e.t)) {
        attacker.kills++
        const round = roundAt(e.t)
        if (round) round.weapon = e.weapon
      }
    } else if (e.k === 'damage') {
      const victim = statsOf(e.victim, e.t)
      const attacker = statsOf(e.attacker, e.t)
      const amount = damageTaken(e, replay)
      if (victim) victim.damageTaken += amount
      const enemy = attacker !== undefined && enemies(e.attacker, e.victim, e.t)
      if (attacker && enemy) {
        attacker.damageDealt += amount
        const round = roundAt(e.t)
        if (round) round.damage[attacker.crew] += amount
      }
      if (attacker && enemy && isRocket(e.projectile || e.weapon)) attacker.rocketHits++
    }
  }
  for (const l of match.launches) {
    if (l.kind !== 'tv' || !inRound(l.start)) continue
    const s = statsOf(l.owner, l.start)
    if (!s) continue
    s.tvShots++
    if (l.outcome === 'hit' || l.outcome === 'kill') s.tvHits++
    const round = roundAt(l.start)
    if (round) round.tvShots[s.crew]++
  }
  const { shots, strings } = replay
  for (let i = 0; i < shots.ticks.length; i++) {
    if (!inRound(shots.ticks[i])) continue
    const s = statsOf(shots.shooter[i], shots.ticks[i])
    if (!s) continue
    const projectile = strings[shots.projectile[i]] ?? ''
    const weapon = strings[shots.weapon[i]] ?? ''
    if (isTv(projectile) || isTv(weapon)) continue
    if (isRocket(projectile) || isRocket(weapon)) s.rocketShots += shots.rounds[i]
    else s.gunRounds += shots.rounds[i]
  }

  // Flight: each seated sample with its vehicle's movement
  const sums = new Map<PlayerStats, { speed: number; altitude: number; ping: number; n: number }>()
  for (const track of replay.playerTracks) {
    let v = -1
    let vi = 0
    for (let i = 0; i < track.ticks.length; i += 3) {
      const tick = track.ticks[i]
      if (!(track.flags[i] & 1) || track.life[i] !== 1 || track.seat[i] > 1 || !inRound(tick)) continue
      const s = statsOf(track.id, tick)
      if (!s) continue
      const root = track.root[i]
      if (v < 0 || replay.vehicles[v].id !== root || tick > replay.vehicles[v].ticks[replay.vehicles[v].ticks.length - 1]) {
        v = replay.vehicles.findIndex((x) => x.id === root && x.ticks[0] <= tick && x.ticks[x.ticks.length - 1] >= tick)
        vi = 0
        if (v < 0) continue
      }
      const { ticks, pos } = replay.vehicles[v]
      while (vi < ticks.length - 1 && ticks[vi + 1] <= tick) vi++
      if (!connected(ticks, pos, vi)) continue
      const step = Math.hypot(pos[vi * 3 + 3] - pos[vi * 3], pos[vi * 3 + 4] - pos[vi * 3 + 1], pos[vi * 3 + 5] - pos[vi * 3 + 2])
      const speed = (step / (ticks[vi + 1] - ticks[vi])) * TICK_RATE * 3.6
      const sum = sums.get(s) ?? { speed: 0, altitude: 0, ping: 0, n: 0 }
      sum.speed += speed
      sum.altitude += pos[vi * 3 + 1] - seaLevel
      sum.ping += track.ping[i]
      sum.n++
      if (speed < 600) s.topSpeed = Math.max(s.topSpeed, speed)
      sums.set(s, sum)
    }
  }
  for (const [s, sum] of sums) {
    s.avgSpeed = sum.speed / sum.n
    s.avgAltitude = sum.altitude / sum.n
    s.avgPing = sum.ping / sum.n
    s.flightSeconds = (sum.n * 3) / TICK_RATE
  }
  return { players: [...byKey.values()], rounds }
}
