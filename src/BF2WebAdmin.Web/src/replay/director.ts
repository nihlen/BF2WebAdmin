import { hitTarget, type Launch, type Match, memberId, passedNear, rideEnd } from './match.ts'
import { TICK_RATE } from './types.ts'

// The auto-director: a shot list for the whole match, planned from the events a recording already knows are coming. The
// launches that kill get the gunner's view, then the missile through its hit; a miss is left when it has passed, for the
// one who got away; the time between is filled with views of whoever acts next. A plan (not a decision per frame) keeps every shot long
// enough, cuts at the same place on every viewing, and can be tested.

export type ShotCamera = 'pov' | 'chase' | 'missile' | 'tv' | 'versus' | 'orbit' | 'flyby'

export type Shot = {
  from: number
  to: number
  camera: ShotCamera
  /** The player followed, -1 for a missile's shots */
  player: number
  /** Index into Match.launches, -1 none */
  launch: number
  /** Moves over from the shot before instead of a cut */
  glide?: boolean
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

/** The shots of one launch: what leads up to it, its flight, and what comes of it */
function launchShots(l: Launch, variant: number, pilotOf: (root: number, tick: number) => number) {
  const { start, end } = l
  const base = { player: l.owner, launch: l.index }
  if (hitTarget(l)) {
    // On the missile all the way: from its nose the picture goes white with the hit, and backs out of it along its path
    const until = end + s(l.outcome === 'kill' ? 3.5 : 2)
    const out = end + 2
    const flight: Shot[] = variant % 2
      ? [{ ...base, camera: 'missile', from: start, to: until }]
      : [{ ...base, camera: 'tv', from: start, to: out }, { ...base, camera: 'missile', from: out, to: until, glide: true }]
    return { before: { ...base, camera: 'pov', from: start - s(2.5), to: start } as Shot, flight, after: null }
  }
  const from = start + Math.min(s(0.4), end - start)
  // One that comes near nobody only flies: a look at it is enough
  let to = passedNear(l) ? rideEnd(l) : Math.min(rideEnd(l), start + s(2.4))
  // It explodes before anything else could be shown
  if (end - to < s(0.6)) to = end + s(0.25)
  to = Math.max(to, from + s(1.2))
  const dodger = passedNear(l) ? pilotOf(l.closest!.root, l.closest!.tick) : -1
  return {
    before: { ...base, camera: 'chase', from: start - s(1.5), to: from } as Shot,
    flight: [{ ...base, camera: variant % 2 ? 'tv' : 'missile', from, to }] as Shot[],
    after: dodger < 0 ? null : ({ player: dodger, launch: -1, camera: 'chase', from: to, to: to + s(2.5) } as Shot),
  }
}

type PlanOptions = {
  /** The pilot of a vehicle at a tick, -1 none */
  pilotOf?: (root: number, tick: number) => number
  /** Who the player opens on, at Match.firstAction */
  opensOn?: number
}

export function planShots(match: Match, start: number, end: number, { pilotOf = () => -1, opensOn = -1 }: PlanOptions = {}): Shot[] {
  const taken: Shot[][] = []
  const overlaps = (shots: Shot[]) => taken.some((t) => shots[0].from < t[t.length - 1].to && shots[shots.length - 1].to > t[0].from)
  const byPriority = match.launches.filter((l) => l.kind === 'tv' && (l.round >= 0 || !match.rounds.length)).sort((a, b) => launchPriority(b) - launchPriority(a) || a.start - b.start)
  for (const l of byPriority) {
    const { before, flight, after } = launchShots(l, l.index, pilotOf)
    // Next to a better one, without what leads up to it or what comes after
    const free = [[before, ...flight, after], [before, ...flight], [...flight, after], flight].map((shots) => shots.filter((x) => x !== null)).find((shots) => !overlaps(shots))
    if (free) taken.push(free)
  }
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
      const opens = opensOn >= 0 && at < match.firstAction + s(3) && until > match.firstAction
      out.push({ from: at, to: until, camera, player: opens ? opensOn : nextPlayer(at), launch: -1 })
      turn++
      at = until
    }
  }
  let at = start
  for (const shot of planned) {
    // Too short a gap for a shot of its own: the next one starts earlier, or the one before stays on a missile that is gone
    const early = shot.from > at && shot.from - at < MIN_SHOT && (shot.camera === 'pov' || shot.camera === 'chase')
    if (!early) fill(at, shot.from)
    out.push({ ...shot, from: early ? at : Math.max(shot.from, at) })
    at = Math.max(at, shot.to)
  }
  fill(at, end)
  return out.filter((x) => x.to > x.from)
}

/**
 * The shots of a recording that has grown: those planned before stay, up to a while before its old end `end` and at least
 * the one shown at tick, so that nothing cuts because of what came
 */
export function continueShots(before: Shot[], after: Shot[], tick: number, end: number): Shot[] {
  const kept = before.filter((x) => x.from <= Math.max(tick, end - s(12)))
  const last = kept.at(-1)
  if (!last) return after
  const rest = after.filter((x) => x.to > last.to).map((x) => ({ ...x, from: Math.max(x.from, last.to) }))
  // What is left of the first is too short for a shot of its own
  if (rest.length > 1 && rest[0].to - rest[0].from < MIN_SHOT) {
    rest[1] = { ...rest[1], from: rest[0].from }
    rest.shift()
  }
  return [...kept, ...rest]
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
