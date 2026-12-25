import { HULL_RANGE } from './hull.ts'
import { isHeli, type Launch, type Match, passedNear, playerName, shortName } from './match.ts'
import { type Replay, TICK_RATE } from './types.ts'

/** Text without the game's colour and font codes (\u00a7C1001, \u00a73) */
export const plainText = (text: string) => text.replace(/\u00a7(C\d{4}|\d)/gi, '').trim()

/** Ticks as m:ss, or m:ss.t */
export function formatTicks(ticks: number, tenths = false) {
  const sign = ticks < 0 ? '-' : ''
  const seconds = Math.abs(ticks) / TICK_RATE
  const whole = tenths ? Math.floor(seconds * 10) / 10 : Math.floor(seconds)
  const m = Math.floor(whole / 60)
  const s = whole - m * 60
  return `${sign}${m}:${tenths ? s.toFixed(1).padStart(4, '0') : String(s).padStart(2, '0')}`
}

export function weaponKind(weapon: string): 'tv' | 'rocket' | 'gun' | 'other' {
  if (/tv$/i.test(weapon)) return 'tv'
  if (/hydra|s8|rocket/i.test(weapon)) return 'rocket'
  if (/gun|mm|cannon/i.test(weapon)) return 'gun'
  return 'other'
}

const weaponNames = { tv: 'TV missile', rocket: 'Rockets', gun: 'Cannon', other: '' }
export const weaponName = (weapon: string) => weaponNames[weaponKind(weapon)] || (weapon ? weapon.replaceAll('_', ' ') : 'Crash')

export const heliName = (template: string) => (/havoc/i.test(template) ? 'Mi-28' : /z10/i.test(template) ? 'Z-10' : /ah1z/i.test(template) ? 'AH-1Z' : template.replaceAll('_', ' '))

/** A map's name as people write it: dalian_2_v_2 is Dalian 2v2 */
export const mapTitle = (map: string) =>
  map
    .replace(/_(\d)_v_(\d)$/i, ' $1v$2')
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase())

/** A distance: to the centimetre under a metre, where that decides about a hit */
export const metres = (x: number) => (x === 0 ? '0 m' : `${x.toFixed(x < 1 ? 2 : 1)} m`)

/** What a missile did, in a few words */
export function launchText(launch: Launch, match: Match, replay: Replay): string {
  const collision = launch.trace?.collisions[0]
  const { closest } = launch
  // Nearer than the recording's rounding, and the server says it did not hit
  if (closest?.hull && closest.tested < 0.02 && passedNear(launch)) return 'Brushed the hull without a hit'
  if (closest && passedNear(launch)) return `Passed ${metres(closest.tested)} from ${closest.hull ? 'the hull' : 'its centre'}`
  switch (launch.outcome) {
    case 'kill': {
      const kill = match.kills.find((k) => k.launch === launch.index)
      return `Killed ${kill ? kill.victims.map((v) => shortName(playerName(replay, v, kill.t))).join(' and ') : 'the target'}`
    }
    case 'hit':
      return collision && collision.part.toLowerCase() !== collision.rootTemplate.toLowerCase() ? `Hit ${collision.part.replaceAll('_', ' ')}` : 'Hit'
    case 'object':
      if (!collision) return 'Hit an object'
      return isHeli(collision.rootTemplate) ? 'Hit a helicopter without an enemy in it' : `Hit ${collision.rootTemplate.replaceAll('_', ' ')}`
    case 'terrain':
      return 'Hit the ground or water'
    default:
      // Closest at the muzzle: it never got nearer
      if (!closest || closest.tick <= launch.start + 5) return 'Missed'
      if (closest.hull) return `Missed by ${metres(closest.tested)}`
      // From the centre: far away the hull's size does not matter
      return closest.tested > HULL_RANGE ? `Missed by about ${Math.round(closest.tested)} m` : `Missed its centre by ${metres(closest.tested)}`
  }
}

export const formatBytes = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(Math.round(bytes / 1000), 1)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

export const teamVar = (team: number) => (team === 2 ? 'var(--us)' : team === 1 ? 'var(--ch)' : 'var(--dim)')
