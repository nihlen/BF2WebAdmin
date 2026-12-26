import { connected } from './track.ts'
import type { AimTrack, ProjectileTrack, Replay } from './types.ts'

// What the recording holds that nobody saw in the game, put right once when a replay is opened. No three.js in here.

/** Metres a tick: a missile that moves less has exploded (the slowest flies at 1.5 m a tick) */
const STILL = 0.02
/** A camera that stays this close to one place in its helicopter, in metres, is a seat's: the recording's steps are 5 mm */
const SEAT = 0.03

/**
 * The tick a missile or rocket exploded: the server keeps it where it did for another half a second, and only then says
 * its flight ended. Returns the index of the first of the samples that stand still, or the last one
 */
export function explodedAt({ ticks, pos }: ProjectileTrack) {
  let i = ticks.length - 1
  while (i > 0 && Math.hypot(pos[i * 3] - pos[i * 3 - 3], pos[i * 3 + 1] - pos[i * 3 - 2], pos[i * 3 + 2] - pos[i * 3 - 1]) < STILL) i--
  return i
}

/** The flights without the time their missile only stands still, and their impact events at the tick it exploded */
export function settleFlights(replay: Replay): Replay {
  const moved = new Map<Replay['events'][number], number>()
  const projectiles = replay.projectiles.map((track) => {
    const last = track.ticks.length - 1
    const end = explodedAt(track)
    // One that never moved, or a sample or two at the end of the recording, says nothing
    if (end < 1 || last - end < 2) return track
    const impact = replay.events.find((e) => e.k === 'impact' && e.id === track.id && e.t >= track.ticks[end] && e.t <= track.ticks[last] + 15)
    if (impact) moved.set(impact, track.ticks[end])
    return { ...track, ticks: track.ticks.subarray(0, end + 1), pos: track.pos.subarray(0, end * 3 + 3), rot: track.rot.subarray(0, end * 3 + 3) }
  })
  if (!moved.size && projectiles.every((p, i) => p === replay.projectiles[i])) return replay
  const events = replay.events.map((e) => (moved.has(e) ? { ...e, t: moved.get(e)! } : e)).sort((a, b) => a.t - b.t)
  return { ...replay, projectiles, events }
}

/**
 * A seat's camera is fixed to its helicopter, and the recording rounds where it is to 5 mm: from tick to tick it jumps
 * by a step, which shakes everything near it (the cockpit, the other's helmet). Each stretch it stays put gets its mean
 */
export function steadyCamera(track: AimTrack): AimTrack {
  const { ticks, relative, camPos } = track
  const out = Float32Array.from(camPos)
  const mean = [0, 0, 0]
  let start = 0
  const close = (end: number) => {
    for (let i = start; i < end; i++) out.set(mean, i * 3)
  }
  for (let i = 0; i <= ticks.length; i++) {
    const n = i - start
    const stays = i < ticks.length && n > 0 && relative[i] && relative[start] && [0, 1, 2].every((c) => Math.abs(camPos[i * 3 + c] - camPos[start * 3 + c]) < SEAT)
    if (!stays) {
      if (n > 1 && relative[start]) close(i)
      start = i
      mean.fill(0)
    }
    if (i < ticks.length) for (let c = 0; c < 3; c++) mean[c] += (camPos[i * 3 + c] - mean[c]) / (i - start + 1)
  }
  return { ...track, camPos: out }
}

export function settleReplay(replay: Replay): Replay {
  const settled = settleFlights(replay)
  return { ...settled, aims: settled.aims.map(steadyCamera) }
}

/** The last sample of a vehicle's track that is still its wreck, from the sample it was destroyed at on: then it is taken
 *  away, or back at its pad, whole */
export function wreckEnd({ ticks, pos, health }: { ticks: Int32Array; pos: Float32Array; health: Float32Array }, from: number) {
  let i = from
  while (i + 1 < ticks.length && connected(ticks, pos, i) && (health[i + 1] <= 0 || health[i] > 0)) i++
  return i
}
