import { memo } from 'react'
import { cn } from '@/lib/utils'
import { formatTicks, teamVar } from '../format-text'
import type { CrewIndex, Match, RoundInfo } from '../match'
import { useSettings } from '../settings'
import { useHudState, useScene } from './context'

/** With more rounds than this side by side their numbers and marks are too much: the timeline draws the score instead */
export const MANY_ROUNDS = 30

/** A crew has one colour in everything about the rounds: that of the team it is on now, as the names above have it */
export function useCrewColors(): [string, string] {
  return useHudState((s) => [teamVar(s.crews?.[0].team ?? 2), teamVar(s.crews?.[1].team ?? 1)])
}

export const wonBy = (r: RoundInfo): CrewIndex | null => (r.winner === 0 || r.winner === 1 ? r.winner : null)

/** The rounds that are over, of the recording or, without spoilers, of what was played */
export function useRoundsOver() {
  const { match } = useScene()
  const { spoilers } = useSettings()
  return useHudState((s) => {
    const until = spoilers ? s.end : s.tick
    return match.rounds.filter((r) => !r.open && r.end <= until).length
  })
}

/** A round's result in words: who won and how fast */
export const resultText = (r: RoundInfo, match: Match) => {
  const crew = wonBy(r)
  return crew === null ? (r.winner === -1 ? 'Draw' : 'No result') : `${match.crews[crew].name} won in ${formatTicks(r.end - r.start)}`
}

const LINE_HEIGHT = 40

/** Who is ahead and by how much: over the middle the left crew, under it the right one. start and scale in ticks */
export const ScoreLine = memo(function ScoreLine({ match, over, start, scale, colors, className }: { match: Match; over: number; start: number; scale: number; colors: [string, string]; className?: string }) {
  const middle = LINE_HEIGHT / 2
  const leads = match.rounds.map((r) => r.after[0] - r.after[1])
  // Of all rounds, also those not shown: the line does not jump when one is over. A lead of a few rounds stays a low one
  const most = Math.max(...leads.map(Math.abs), 6)
  const y = (lead: number) => middle - (lead / most) * (middle - 1.5)
  let path = `M0 ${middle}`
  let end = 0
  for (const r of match.rounds.slice(0, over)) {
    end = r.end - start
    path += `H${end}V${y(leads[r.index]).toFixed(2)}`
  }
  const rest = match.rounds[over]
  // It stays until the next round is over
  end = rest ? rest.end - start : scale
  path += `H${end}`
  const area = `${path}V${middle}H0Z`
  return (
    <svg className={cn('absolute inset-0 size-full', className)} viewBox={`0 0 ${scale} ${LINE_HEIGHT}`} preserveAspectRatio="none" aria-hidden>
      {[0, 1].map((crew) => (
        <svg key={crew} x={0} y={crew * middle} width={scale} height={middle} viewBox={`0 ${crew * middle} ${scale} ${middle}`} preserveAspectRatio="none">
          <path d={area} fill={colors[crew]} opacity={0.55} />
          <path d={path} fill="none" stroke={colors[crew]} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        </svg>
      ))}
    </svg>
  )
})
