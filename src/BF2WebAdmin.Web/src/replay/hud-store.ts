import { useRef, useSyncExternalStore } from 'react'
import type { CameraMode } from './cameras'
import type { CrewIndex } from './match'

// What the HUD shows, published by the scene about 12 times a second. The scene never sets React state: components
// select what they draw, and render only when that changed.

export type HudPlayer = { id: number; name: string; country: string | null; seat: number; alive: boolean; ping: number | null; kills: number }

export type HudCrew = {
  name: string
  team: number
  score: number
  alive: boolean
  health: number
  template: string
  players: HudPlayer[]
  /** The TV missile's reload, 0 just fired to 1 loaded; flying: it is in the air */
  tv: number
  tvFlying: boolean
  tvShots: number
  /** The last damage taken, for a moment */
  damage: { amount: number; age: number } | null
  speed: number
  altitude: number
}

export type HudObserved = { id: number; name: string; crew: CrewIndex | null; speed: number; altitude: number; view: string; ping: number; lag: number; seated: boolean } | null

export type HudState = {
  ready: boolean
  tick: number
  playing: boolean
  speed: number
  effectiveSpeed: number
  replaying: boolean
  loop: { from: number; to: number } | null
  loopStart: number | null
  round: number
  /** Ticks into the round; before the first one, ticks until it */
  roundClock: number
  live: boolean
  crews: [HudCrew, HudCrew] | null
  /** Indices into Match.kills, newest last */
  kills: number[]
  chat: { id: number; name: string; text: string; team: number }[]
  /** The round just won, for the banner */
  banner: { round: number; winner: CrewIndex | -1 | null; weapon: string } | null
  camera: CameraMode
  /** The camera the auto-director shows */
  shot: CameraMode
  cameraLabel: string
  observed: HudObserved
  /** Whose picture is the second one of the Team's view, and what it shows */
  inset: { name: string; view: string } | null
  /** Metres between the crews and seconds a TV missile needs for them, null out of its reach */
  range: { distance: number; seconds: number | null } | null
  launch: number | null
  /** Counts how often the recording has grown while it is watched */
  version: number
  /** The last tick to go to: the recording's, or the live point to the second */
  end: number
  /** The recording still runs: whether the picture is at the live point, and the seconds behind it. waiting: the next piece is late */
  stream: { following: boolean; behind: number; waiting: boolean } | null
  fps: number
}

export const initialHud: HudState = {
  ready: false, tick: 0, playing: false, speed: 1, effectiveSpeed: 1, replaying: false, loop: null, loopStart: null, round: -1, roundClock: 0, live: false, crews: null, kills: [], chat: [],
  banner: null, camera: 'follow', shot: 'chase', cameraLabel: '', observed: null, inset: null, range: null, launch: null, version: 0, end: 0, stream: null, fps: 0,
}

export class HudStore {
  private state = initialHud
  private readonly listeners = new Set<() => void>()

  get = () => this.state

  set(state: HudState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** A part of the HUD's state; the component renders when it changed, by value */
export function useHud<T>(store: HudStore, select: (state: HudState) => T): T {
  const last = useRef<{ value: T } | null>(null)
  return useSyncExternalStore(store.subscribe, () => {
    const value = select(store.get())
    if (last.current && same(last.current.value, value)) return last.current.value
    last.current = { value }
    return value
  })
}
