import { type ProjectileTrack, TICK_RATE } from './types.ts'

/** How far around a moment the turning is averaged, ticks: the server gets a player's steering in bursts, so the missile
 *  turns in one tick and not in the next, also for a hand that moves smoothly. Measured on real players' flights */
const SPREAD = 3
/** A missile is not steered in its first ticks */
const UNSTEERED = 6
/** Degrees a second a missile with a centred cursor sinks */
const SINK = 1.7

/**
 * Where a TV missile's gunner has the cursor in the picture, as an offset from its centre in shares of the picture's
 * height (x right, y down). A recording has no cursor: it is worked out from how hard the missile turns, which the game
 * makes proportional to it up to its 45° a second. Measured in the game: 0.30°/s a pixel at 720 lines
 */
export function cursorOf({ ticks, rot }: Pick<ProjectileTrack, 'ticks' | 'rot'>, tick: number) {
  const at = tick - ticks[0]
  let x = 0
  let y = 0
  let weights = 0
  for (let k = Math.max(Math.floor(at - 3 * SPREAD), 0); k + 1 < ticks.length && k < at + 3 * SPREAD; k++) {
    const weight = Math.exp(-(((ticks[k] + ticks[k + 1]) / 2 - tick) ** 2) / (2 * SPREAD * SPREAD))
    weights += weight
    if (k < UNSTEERED) continue
    const turn = (axis: number) => (((((rot[k * 3 + 3 + axis] - rot[k * 3 + axis] + 540) % 360) + 360) % 360) - 180) * TICK_RATE / (ticks[k + 1] - ticks[k])
    x += weight * turn(0) * Math.cos((rot[k * 3 + 1] * Math.PI) / 180)
    y += weight * (turn(1) - SINK)
  }
  if (weights < 1e-9) return { x: 0, y: 0 }
  const share = (rate: number) => Math.min(Math.max(rate / 216, -0.21), 0.21)
  return { x: share(x / weights), y: share(y / weights) }
}
