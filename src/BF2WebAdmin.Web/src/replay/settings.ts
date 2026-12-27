import { useSyncExternalStore } from 'react'
import type { InsetPlace } from './inset'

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
  /** The way a TV missile fired now would go, from the launcher of the picked player's helicopter */
  launchPath: boolean
  /** Metres */
  launchPathLength: number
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
  /** The panels at the bottom (the crews, who the picture is about) and the minimap go with them */
  hidePanels: boolean
  hideMinimap: boolean
  /** The gunner's picture in the Team's view: where it is, and a line around it */
  inset: InsetPlace
  insetBorder: boolean
  skipDead: boolean
  /** The timeline and the round list tell who won what is still to come */
  spoilers: boolean
  autoSlow: boolean
  /** Stand still while another tab is in front. Without it the replay is as far on as if it had played */
  pauseHidden: boolean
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
  launchPath: false,
  launchPathLength: 40,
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
  hidePanels: true,
  hideMinimap: true,
  inset: { x: 1, y: 1, width: 0.3 },
  insetBorder: true,
  skipDead: true,
  spoilers: true,
  autoSlow: false,
  pauseHidden: true,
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
export const withoutOverlays = (settings: Settings): Settings => ({ ...settings, plates: false, xray: false, trails: false, missileTrails: false, launchPath: false, aimLines: false, hitboxes: false })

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
