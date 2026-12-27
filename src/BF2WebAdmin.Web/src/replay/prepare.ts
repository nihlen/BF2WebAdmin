import { buildMatch, type Match } from './match.ts'
import { settleReplay } from './settle.ts'
import type { Replay } from './types.ts'

/** A replay as the scene takes it: put right (settle.ts) and with everything worked out from it (match.ts) */
export type Prepared = { replay: Replay; match: Match }

export function prepare(recorded: Replay): Prepared {
  const replay = settleReplay(recorded)
  return { replay, match: buildMatch(replay) }
}
