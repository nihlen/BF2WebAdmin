import { TICK_RATE } from './types.ts'

// What a link to a moment holds: ?tick=<ticks from the start>&player=<id>&cam=<camera>&shot=<missile>&paused=1. The tick
// is exact: a hit is one tick, and a tick later its boxes are gone. Older links have ?t=<seconds>. ?round=<number> is a
// round's start, for links from outside the player.

export type UrlState = { tick: number | null; round: number | null; player: number; camera: string | null; shot: number | null; paused: boolean }

const number = (query: URLSearchParams, name: string) => {
  const text = query.get(name)
  const value = text ? Number(text) : NaN
  return Number.isFinite(value) ? value : null
}

export function readUrlState(search: string): UrlState {
  const query = new URLSearchParams(search)
  const seconds = number(query, 't')
  const shot = number(query, 'shot')
  return {
    tick: number(query, 'tick') ?? (seconds === null ? null : seconds * TICK_RATE),
    round: number(query, 'round'),
    player: number(query, 'player') ?? -1,
    camera: query.get('cam'),
    shot,
    // A missile is looked at standing still
    paused: query.get('paused') === '1' || shot !== null,
  }
}

export function writeUrlState(state: { tick: number; player: number; camera: string; shot: number | null; paused: boolean }) {
  const query = new URLSearchParams({ tick: `${Math.round(state.tick * 100) / 100}` })
  if (state.player >= 0) query.set('player', `${state.player}`)
  query.set('cam', state.camera)
  if (state.shot !== null) query.set('shot', `${state.shot}`)
  if (state.paused) query.set('paused', '1')
  return `${query}`
}
