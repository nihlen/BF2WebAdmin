import { formatTicks, teamVar, weaponName } from '../format-text'
import { hasPlayers } from '../match'
import { cn } from '@/lib/utils'
import { useHudState, useScene } from './context'
import { MANY_ROUNDS, useCrewColors, wonBy } from './rounds'

/**
 * The crews (without one that has nobody), the score (with rounds only), the round and its clock (they open the list of rounds),
 * and a pip per round, or of many only for the last ones played
 */
export function Scoreboard({ listed, onRounds }: { listed: boolean; onRounds: () => void }) {
  const { match } = useScene()
  const crews = useHudState((s) => s.crews?.map((c) => ({ name: c.name, team: c.team, score: match.rounds.length ? c.score : null, alive: c.alive })))
  const { round, clock, live, replaying, stream } = useHudState((s) => ({ round: s.round, clock: Math.floor(s.roundClock / 30), live: s.live, replaying: s.replaying, stream: s.stream !== null }))
  // Of a recording that still runs, the rounds up to the live point
  const begun = useHudState((s) => match.rounds.filter((r) => r.start <= s.end).length)
  const colors = useCrewColors()
  if (!crews) return null
  const info = match.rounds[round]
  const many = match.rounds.length > MANY_ROUNDS

  return (
    <div className="flex flex-col items-center">
      <div className="flex items-stretch overflow-hidden rounded-b-md">
        {hasPlayers(match.crews[0]) && <Side crew={crews[0]} index={0} />}
        <button
          type="button"
          className="pointer-events-auto flex w-[104px] flex-col items-center justify-center bg-[#eef1f6] px-2 py-1 text-[#0c0f14] enabled:hover:bg-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1c6fd6] max-sm:w-[72px]"
          disabled={begun < 2}
          aria-expanded={listed}
          title={begun < 2 ? undefined : 'All rounds'}
          onClick={onRounds}
        >
          <span className="text-[22px] leading-none font-semibold tracking-tight max-sm:text-[17px]">{match.rounds.length ? formatTicks(Math.max(clock, 0) * 30) : 'Live'}</span>
          <span className="mt-0.5 text-[11px] leading-none font-medium text-[#4a5261]">
            {replaying ? 'Replay' : info ? (live ? <>Round {info.number}{!stream && match.rounds.at(-1)!.number === match.rounds.length && <span className="max-sm:hidden"> of {match.rounds.length}</span>}</> : 'Round over') : match.rounds.length ? 'Warm-up' : 'No rounds'}
          </span>
        </button>
        {hasPlayers(match.crews[1]) && <Side crew={crews[1]} index={1} />}
      </div>
      {match.scoreFrom > 0 && <span className="mt-1 text-[11.5px] text-white/80 [text-shadow:0_1px_3px_#000]">Score since round {match.scoreFrom}</span>}
      {begun > 1 && (
        // As wide as the names above, however many rounds
        <ol className="mt-1.5 flex w-0 min-w-full justify-center gap-1 px-2 max-sm:gap-0.5" aria-label={many ? 'The last rounds' : 'Rounds'}>
          {match.rounds.slice(many ? Math.max(round + (live ? 0 : 1) - 10, 0) : 0, many ? round + (live ? 0 : 1) : begun).map((r) => {
            const done = r.index < round || (r.index === round && !live)
            const crew = wonBy(r)
            return (
              <li
                key={r.index}
                className={cn('h-1.5 w-5 min-w-0 rounded-[1px] bg-white/25', r.index === round && live && 'bg-white')}
                style={done && crew !== null ? { background: colors[crew] } : undefined}
                title={`Round ${r.number}`}
              />
            )
          })}
        </ol>
      )}
    </div>
  )
}

function Side({ crew, index }: { crew: { name: string; team: number; score: number | null; alive: boolean }; index: 0 | 1 }) {
  return (
    <div className={cn('flex w-[230px] items-stretch bg-[var(--plate)] max-lg:w-[170px] max-sm:w-[112px]', index === 1 && 'flex-row-reverse')}>
      <span className="w-1.5 shrink-0" style={{ background: teamVar(crew.team) }} />
      <span className={cn('flex min-w-0 flex-1 items-center px-3 text-[17px] font-semibold tracking-tight max-sm:px-2 max-sm:text-sm', index === 1 && 'justify-end', !crew.alive && 'text-white/45')}>
        <span className="truncate">{crew.name}</span>
      </span>
      {crew.score !== null && (
        <span className="flex w-12 shrink-0 items-center justify-center text-[28px] leading-none font-semibold max-sm:w-8 max-sm:text-xl" style={{ color: teamVar(crew.team) }}>
          {crew.score}
        </span>
      )}
    </div>
  )
}

/** The round just won, under the scoreboard for a few seconds */
export function RoundBanner() {
  const { match } = useScene()
  const { banner, crews } = useHudState((s) => ({ banner: s.banner, crews: s.crews?.map((c) => c.name) }))
  if (!banner || !crews) return null
  const round = match.rounds[banner.round]
  const won = banner.winner === 0 || banner.winner === 1 ? banner.winner : null
  return (
    <div key={banner.round} className="replay-rise mt-2 flex items-center overflow-hidden rounded-md bg-[var(--plate)]" role="status">
      <span className="self-stretch px-3 py-2 text-[15px] font-semibold text-[#0b0e13]" style={{ background: won === null ? 'var(--dim)' : teamVar(round.teams[won]) }}>
        {won === null ? 'Draw' : `${crews[won]} wins round ${round.number}`}
      </span>
      <span className="px-3 text-[13px] text-white/80">
        {round.after[0]} : {round.after[1]}
        {banner.weapon && <span className="ml-2 text-white/55 max-sm:hidden">{weaponName(banner.weapon)}</span>}
      </span>
    </div>
  )
}
