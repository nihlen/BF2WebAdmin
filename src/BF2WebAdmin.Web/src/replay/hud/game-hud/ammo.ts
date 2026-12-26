import { isRocket, isTv } from '../../match.ts'
import { connected } from '../../track.ts'
import { type Replay, TICK_RATE, type VehicleTrack } from '../../types.ts'
import type { Weapon } from './assets.ts'

// The recording has no ammunition: it is counted from the shots, since the helicopter came or was made whole again.

export type AmmoKind = 'pilot' | 'gun' | 'tv'
export type AmmoState = {
  /** In the loaded magazine; none while it reloads */
  rounds: number
  /** The magazines left behind it, null: endless */
  magazines: number | null
  /** 0 just started to 1 loaded, null when it does not reload */
  reload: number | null
}

/** From the first tick on, `rounds` are left in the magazine and `magazines` with it; until `loaded` it reloads */
type Step = { tick: number; rounds: number; magazines: number; loaded: number }

const kindOf = (projectile: string): AmmoKind => (isTv(projectile) ? 'tv' : isRocket(projectile) ? 'pilot' : 'gun')

export class AmmoCounter {
  private readonly shots = new Map<string, { tick: number; rounds: number }[]>()
  private readonly refills = new Map<number, number[]>()
  private readonly steps = new Map<string, Step[]>()

  constructor(replay: Replay, roundStarts: number[]) {
    const { ticks, root, projectile, rounds } = replay.shots
    for (let i = 0; i < ticks.length; i++) {
      const key = `${root[i]} ${kindOf(replay.strings[projectile[i]] ?? '')}`
      let list = this.shots.get(key)
      if (!list) this.shots.set(key, (list = []))
      list.push({ tick: ticks[i], rounds: Math.max(rounds[i], 1) })
    }
    for (const track of replay.vehicles) this.refills.set(track.id, [...(this.refills.get(track.id) ?? roundStarts), ...refillsOf(track)])
    for (const list of this.refills.values()) list.sort((a, b) => a - b)
  }

  at(root: number, kind: AmmoKind, weapon: Weapon, tick: number): AmmoState {
    const key = `${root} ${kind}`
    let steps = this.steps.get(key)
    if (!steps) this.steps.set(key, (steps = this.count(root, this.shots.get(key) ?? [], weapon)))
    const step = steps.findLast((s) => s.tick <= tick)
    const magazines = weapon.magazines ? (step?.magazines ?? weapon.magazines) - 1 : null
    if (!step) return { rounds: weapon.rounds, magazines, reload: null }
    if (tick < step.loaded) return { rounds: 0, magazines, reload: 1 - (step.loaded - tick) / (weapon.reload * TICK_RATE) }
    if (step.rounds > 0) return { rounds: step.rounds, magazines, reload: null }
    // The last magazine is empty
    if (magazines === 0) return { rounds: 0, magazines, reload: null }
    return { rounds: weapon.rounds, magazines: magazines === null ? null : magazines - 1, reload: null }
  }

  private count(root: number, shots: { tick: number; rounds: number }[], weapon: Weapon) {
    const refills = this.refills.get(root) ?? []
    const steps: Step[] = []
    const full = { rounds: weapon.rounds, magazines: Math.max(weapon.magazines, 1), loaded: 0 }
    let state = { ...full }
    let next = 0
    for (const shot of shots) {
      for (; next < refills.length && refills[next] <= shot.tick; next++) {
        state = { ...full }
        steps.push({ tick: refills[next], ...state })
      }
      // A shot after an empty magazine came from the next one, and after the last one somebody brought more
      if (state.rounds <= 0) state = { ...full, magazines: !weapon.magazines ? 1 : state.magazines > 1 ? state.magazines - 1 : full.magazines }
      state.rounds = Math.max(state.rounds - shot.rounds, 0)
      state.loaded = state.rounds > 0 || (weapon.magazines && state.magazines <= 1) ? 0 : shot.tick + weapon.reload * TICK_RATE
      steps.push({ tick: shot.tick, ...state })
    }
    for (; next < refills.length; next++) steps.push({ tick: refills[next], ...full })
    return steps
  }
}

/** When a vehicle was new: it appeared, was put somewhere else, or was made whole at once */
function refillsOf({ ticks, pos, health }: VehicleTrack) {
  const out = ticks.length ? [ticks[0]] : []
  for (let i = 1; i < ticks.length; i++) if (!connected(ticks, pos, i - 1) || health[i] - health[i - 1] > 0.3) out.push(ticks[i])
  return out
}
