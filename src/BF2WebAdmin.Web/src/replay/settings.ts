import { useSyncExternalStore } from 'react'

// The viewer's own preferences, kept in this browser.

export type Settings = {
  quality: 'low' | 'high'
  /** As the game's, which ends the view (610 m on Dalian 2v2), or thin: the whole map */
  fog: 'game' | 'thin'
  fov: number
  sensitivity: number
  /** On the helicopters: names and health, silhouettes through the terrain, trails, aim lines, hitboxes */
  plates: boolean
  xray: boolean
  trails: boolean
  /** The TV missiles' paths in their crew's colour */
  missileTrails: boolean
  aimLines: boolean
  hitboxes: boolean
  /** Tracers, smoke, missile exhausts and explosions */
  effects: boolean
  minimap: boolean
  /** What players say with the radio menu, spotting too: at the helicopters and the menu in their own picture */
  radio: boolean
  chat: boolean
  killFeed: boolean
  crewPanels: boolean
  /** The distance between the crews and the TV missile's flight time over it */
  range: boolean
  /** Black and white TV pictures */
  tvFilter: boolean
  /** The game's own HUD in the pilot's, the gunner's and the TV picture */
  gameHud: boolean
  /** The controls go when the mouse rests while it plays */
  autoHide: boolean
  skipDead: boolean
  /** The timeline and the round list tell who won what is still to come */
  spoilers: boolean
  autoSlow: boolean
}

const defaults: Settings = {
  quality: 'high',
  fog: 'game',
  fov: 63,
  sensitivity: 1,
  plates: true,
  xray: true,
  trails: true,
  missileTrails: true,
  aimLines: false,
  hitboxes: false,
  effects: true,
  minimap: true,
  radio: true,
  chat: true,
  killFeed: true,
  crewPanels: true,
  range: true,
  tvFilter: true,
  gameHud: true,
  autoHide: true,
  skipDead: true,
  spoilers: true,
  autoSlow: false,
}

const key = 'replay.settings'

function load(): Settings {
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Settings>) }
  } catch {
    return defaults
  }
}

/** Only the game's own picture: nothing drawn on it or in it that the game has not */
export const withoutOverlays = (settings: Settings): Settings => ({ ...settings, plates: false, xray: false, trails: false, missileTrails: false, aimLines: false, hitboxes: false })

let current = load()
const listeners = new Set<() => void>()

export const getSettings = () => current

export function updateSettings(change: Partial<Settings>) {
  current = { ...current, ...change }
  try {
    localStorage.setItem(key, JSON.stringify(current))
  } catch {
    // Storage can be blocked: the settings then last for this page
  }
  for (const listener of listeners) listener()
}

export function subscribeSettings(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useSettings = () => useSyncExternalStore(subscribeSettings, getSettings)
