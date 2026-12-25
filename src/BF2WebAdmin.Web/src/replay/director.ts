import { type Launch, type Match, memberId } from './match.ts'
import { TICK_RATE } from './types.ts'

// The auto-director: a shot list for the whole match, planned from the events a recording already knows are coming. The
// launches that kill get the gunner's view, then the missile, then the hit from outside; near misses get the missile;
// the time between is filled with views of whoever acts next. A plan (not a decision per frame) keeps every shot long
// enough, cuts at the same place on every viewing, and can be tested.

export type ShotCamera = 'pov' | 'chase' | 'missile' | 'tv' | 'versus' | 'orbit' | 'flyby' | 'impact'

export type Shot = {
  from: number
  to: number
  camera: ShotCamera
  /** The player followed, -1 for a missile's shots */
  player: number
  /** Index into Match.launches, -1 none */
  launch: number
}

const s = (seconds: number) => Math.round(seconds * TICK_RATE)

/** The shortest shot: a shorter piece of filler is given to the shot before it */
export const MIN_SHOT = s(2)
const FILLER = [s(7), s(9), s(6)]

/** How much a launch deserves the camera */
export function launchPriority(l: Launch) {
  if (l.kind !== 'tv') return 0
  if (l.outcome === 'kill') return 100
  if (l.outcome === 'hit') return 80
  const near = l.closest?.tested ?? Infinity
  if (near < 5) return 60
  if (near < 15) return 40
  return 20
}

/** The shots of one launch, in order */
function launchShots(l: Launch, variant: number): Shot[] {
  const end = l.impact >= 0 ? l.impact : l.end
  const flight = end - l.start
  const base = { player: l.owner, launch: l.index }
  const hit = l.outcome === 'kill' || l.outcome === 'hit'
  if (!hit) {
    return [
      { ...base, camera: 'chase', from: l.start - s(1.5), to: l.start + Math.min(s(0.4), flight) },
      { ...base, camera: variant % 2 ? 'tv' : 'missile', from: l.start + Math.min(s(0.4), flight), to: end + s(1) },
    ]
  }
  // The victim from outside, from just before the hit
  const cut = Math.max(end - s(0.7), l.start + Math.round(flight * 0.55))
  return [
    { ...base, camera: 'pov', from: l.start - s(2.5), to: l.start },
    { ...base, camera: variant % 2 ? 'missile' : 'tv', from: l.start, to: cut },
    { ...base, camera: 'impact', from: cut, to: end + s(l.outcome === 'kill' ? 4 : 2) },
  ]
}

export function planShots(match: Match, start: number, end: number): Shot[] {
  const taken: Shot[][] = []
  const overlaps = (shots: Shot[]) => taken.some((t) => shots[0].from < t[t.length - 1].to && shots[shots.length - 1].to > t[0].from)
  const byPriority = match.launches.filter((l) => l.kind === 'tv' && (l.round >= 0 || !match.rounds.length)).sort((a, b) => launchPriority(b) - launchPriority(a) || a.start - b.start)
  byPriority.forEach((l) => {
    let shots = launchShots(l, l.index)
    if (overlaps(shots)) {
      // Keep what is free of it: the flight alone, without the lead-in
      shots = shots.slice(1)
      if (!shots.length || overlaps(shots)) return
    }
    taken.push(shots)
  })
  const planned = taken.flat().map((x) => ({ ...x, from: Math.max(x.from, start), to: Math.min(x.to, end) })).filter((x) => x.to > x.from).sort((a, b) => a.from - b.from)

  const out: Shot[] = []
  /** The first of a crew's players on the server then */
  const playerOf = (crew: number, tick: number) => match.crews[crew].members.map((m) => memberId(m, tick)).find((id) => id >= 0)
  let turn = 0
  /** Whose view fills a gap: the shooter of the next launch, else the crews in turn */
  const nextPlayer = (tick: number) => {
    const next = match.launches.find((l) => l.kind === 'tv' && l.start > tick && l.start < tick + s(15) && l.crew !== null)
    const crew = next?.crew ?? turn % 2
    return playerOf(crew, tick) ?? playerOf(1 - crew, tick) ?? -1
  }
  const fill = (from: number, to: number) => {
    let at = from
    const length = to - from
    if (length <= 0) return
    if (length < MIN_SHOT && out.length) {
      out[out.length - 1].to = to
      return
    }
    while (at < to) {
      const roundStart = match.rounds.some((r) => at >= r.start - s(4) && at <= r.start + s(1))
      const camera: ShotCamera = roundStart ? 'orbit' : (['versus', 'chase', 'flyby', 'chase'] as const)[turn % 4]
      let until = Math.min(at + (roundStart ? s(5) : FILLER[turn % FILLER.length]), to)
      if (to - until < MIN_SHOT) until = to
      out.push({ from: at, to: until, camera, player: nextPlayer(at), launch: -1 })
      turn++
      at = until
    }
  }
  let at = start
  for (const shot of planned) {
    fill(at, shot.from)
    out.push({ ...shot, from: Math.max(shot.from, at) })
    at = Math.max(at, shot.to)
  }
  fill(at, end)
  return out.filter((x) => x.to > x.from)
}

/** The shot at tick */
export function shotAt(shots: Shot[], tick: number): Shot | null {
  let low = 0
  let high = shots.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (tick < shots[mid].from) high = mid - 1
    else if (tick >= shots[mid].to) low = mid + 1
    else return shots[mid]
  }
  return shots.at(-1) ?? null
}
