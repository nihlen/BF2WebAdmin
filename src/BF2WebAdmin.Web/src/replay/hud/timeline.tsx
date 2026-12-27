import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatTicks, hitOn, hitText, launchText, teamVar, weaponName } from '../format-text'
import { damageTaken, hitTarget, playerName, roundIndexAt, scoreAt, shortName } from '../match'
import { TICK_RATE } from '../types'
import { useSettings } from '../settings'
import { useHudState, useScene } from './context'
import { MANY_ROUNDS, resultText, ScoreLine, useCrewColors, useRoundsOver, wonBy } from './rounds'

type Marker = { t: number; kind: 'kill' | 'tv' | 'hit' | 'damage' | 'mark'; color: string; text: string; launch?: number }

/** With more than this in view the kills and missiles would lie on each other */
const MARKS_SPAN = 10 * 60 * TICK_RATE

/**
 * The whole match, and the playhead to drag. A few rounds are blocks in their winner's colour with their numbers; many are
 * a line of who is ahead and by how much. The kills and missiles are marked when few enough are in view: the wheel zooms.
 */
export function Timeline() {
  const scene = useScene()
  const { match, replay } = scene
  const { startTick } = replay
  /** The recording's end, or the live point, which moves on every second */
  const endTick = useHudState((s) => s.end) || replay.endTick
  const whole = Math.max(endTick - startTick, 1)
  const long = match.rounds.length > MANY_ROUNDS
  /** The part of the match shown: the wheel zooms in on the pointer. null: all of it */
  const [view, setView] = useState<{ from: number; to: number } | null>(null)
  const start = view?.from ?? startTick
  const span = view ? view.to - view.from : whole
  const zoomed = view !== null
  // What is drawn has the recording's own scale in a layer that is wider than the track by what is past the live point:
  // while that moves on, only the layer changes
  const scale = view ? span : Math.max(replay.endTick - startTick, 1)
  const layer = { width: `${(scale / span) * 100}%` }
  const track = useRef<HTMLDivElement>(null)
  const playhead = useRef<HTMLDivElement>(null)
  /** What was played, over the same dimmed */
  const played = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const resume = useRef(false)
  const [hover, setHover] = useState<{ x: number; tick: number; width: number } | null>(null)
  const loop = useHudState((s) => ({ loop: s.loop, from: s.loopStart }))
  const second = useHudState((s) => Math.floor(s.tick / TICK_RATE))

  const markers = useMemo(() => {
    const teamOf = (crew: 0 | 1 | null, round: number) => (crew === null ? 0 : (match.rounds[round]?.teams ?? [2, 1])[crew])
    const out: Marker[] = []
    let lastDamage = -Infinity
    for (const e of replay.events) {
      if (e.k !== 'damage' || e.t - lastDamage < TICK_RATE) continue
      lastDamage = e.t
      const team = scene.world.playerAt(e.attacker, e.t)?.team ?? 0
      out.push({ t: e.t, kind: 'damage', color: teamVar(team), text: `${shortName(playerName(replay, e.victim, e.t))} takes ${Math.round(damageTaken(e, replay))} damage` })
    }
    for (const l of match.launches) {
      if (l.kind !== 'tv') continue
      const hit = hitTarget(l)
      const on = hitOn(l)
      out.push({ t: l.start, kind: hit ? 'hit' : 'tv', color: teamVar(teamOf(l.crew, l.round)), text: `${shortName(playerName(replay, l.owner, l.start))}'s TV missile: ${launchText(l, match, replay).replace(/^./, (c) => c.toLowerCase())}${on ? ` (${hitText(on).toLowerCase()})` : ''}`, launch: l.index })
    }
    for (const k of match.kills) {
      const victims = [...new Set(k.victims)].map((v) => shortName(playerName(replay, v, k.t))).join(' and ')
      out.push({ t: k.t, kind: 'kill', color: teamVar(teamOf(k.crew, k.round)), text: k.attacker >= 0 ? `${shortName(playerName(replay, k.attacker, k.t))} kills ${victims}, ${weaponName(k.weapon)}` : `${victims} down` })
    }
    for (const m of match.marks) out.push({ t: m.t, kind: 'mark', color: 'var(--gold)', text: m.label })
    return out
  }, [scene, match, replay])

  const { spoilers } = useSettings()
  const colors = useCrewColors()
  // One that is still played at the live point has no winner yet
  const over = useRoundsOver()
  const inView = useMemo(() => match.rounds.filter((r) => r.end > start && r.start < start + span), [match, start, span])
  const line = inView.length > MANY_ROUNDS
  const marked = span <= MARKS_SPAN
  const rounds = useMemo(
    () =>
      match.rounds.map((r) => {
        if (line) return null
        const crew = r.index < over ? wonBy(r) : null
        const share = (r.end - r.start) / scale
        return (
          <div key={r.index} className="@container absolute inset-y-0 border-x border-[#0b0e13]" style={{ left: `${(((r.start - start) / scale) * 100).toFixed(3)}%`, width: `${share * 100}%` }}>
            <div className="absolute inset-0 opacity-45" style={{ background: crew === null ? 'var(--dim)' : colors[crew] }} />
            <span className="absolute inset-0 hidden items-center justify-center text-[11px] font-semibold text-white @min-[20px]:flex">{r.number}</span>
          </div>
        )
      }),
    [match, start, scale, over, line, colors],
  )
  const numbers = useMemo(() => {
    if (!line) return null
    const step = inView.length > 400 ? 50 : inView.length > 160 ? 20 : 10
    return inView.map((r, i) => r.number % step === 0 && inView[i - 1]?.number !== r.number && (
      <span key={r.index} className="absolute top-0 -translate-x-1/2 text-[11px] leading-none text-white/50" style={{ left: `${(((r.start - start) / scale) * 100).toFixed(3)}%` }}>
        {r.number}
      </span>
    ))
  }, [inView, start, scale, line])
  const shown = useMemo(() => (marked ? markers : markers.filter((m) => m.kind === 'mark')), [markers, marked])
  const marks = useMemo(() => shown.map((m, i) => <MarkerShape key={i} marker={m} left={`${(((m.t - start) / scale) * 100).toFixed(3)}%`} />), [shown, start, scale])
  const percent = (t: number) => `${(((t - start) / span) * 100).toFixed(3)}%`

  // The playhead moves with the frames, not with React
  useEffect(() => {
    const move = (tick: number) => {
      const share = Math.min(Math.max((tick - start) / span, 0), 1) * 100
      if (playhead.current) playhead.current.style.left = `${share}%`
      if (played.current) played.current.style.clipPath = `inset(0 ${100 - share}% 0 0)`
      if (bar.current) bar.current.style.transform = `scaleX(${share / 100})`
      // Zoomed in, the part shown follows the playhead a page at a time
      if (span >= whole || dragging.current || (tick >= start && tick <= start + span)) return
      const from = Math.min(Math.max(tick - span * 0.1, startTick), endTick - span)
      if (Math.abs(from - start) > 1) setView({ from, to: from + span })
    }
    move(scene.clock.tick)
    scene.onFrame.add(move)
    return () => {
      scene.onFrame.delete(move)
    }
  }, [scene, start, span, whole, startTick, endTick, line])

  useEffect(() => {
    const element = track.current
    if (!element) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = element.getBoundingClientRect()
      const share = Math.min(Math.max((e.clientX - rect.left) / Math.max(rect.width, 1), 0), 1)
      setView((shown) => {
        const v = shown ?? { from: startTick, to: startTick + whole }
        const size = v.to - v.from
        // Sideways, or with shift, it moves along
        const along = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0
        const next = along ? size : Math.min(Math.max(size * Math.exp(Math.sign(e.deltaY) * 0.25), 10 * TICK_RATE), whole)
        const at = along ? v.from + (along / 600) * size : v.from + share * (size - next)
        const from = Math.min(Math.max(at, startTick), startTick + whole - next)
        return next < whole ? { from, to: from + next } : null
      })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [startTick, whole])

  const at = (clientX: number) => {
    const rect = track.current!.getBoundingClientRect()
    const x = Math.min(Math.max(clientX - rect.left, 0), rect.width)
    return { x, width: rect.width, tick: start + (x / Math.max(rect.width, 1)) * span }
  }

  // Without spoilers what is still to come says nothing
  const known = spoilers ? endTick : second * TICK_RATE + TICK_RATE
  const near = hover && shown.filter((m) => m.t <= known && Math.abs(m.t - hover.tick) < (span / hover.width) * 5).sort((a, b) => rank(b) - rank(a) || Math.abs(a.t - hover.tick) - Math.abs(b.t - hover.tick))[0]
  const hoverRound = hover ? match.rounds[roundIndexAt(match, hover.tick)] : undefined
  const hoverOver = hoverRound && hoverRound.index < over ? hoverRound : undefined
  const hoverCrew = hoverOver ? wonBy(hoverOver) : null

  return (
    <div className="relative">
      {hover && (
        <div
          className="pointer-events-none absolute bottom-full z-10 mb-2 -translate-x-1/2 rounded-md bg-[#0b0e13] px-2.5 py-1.5 text-center text-[12.5px] whitespace-nowrap shadow-lg ring-1 ring-white/15"
          style={{ left: Math.min(Math.max(hover.x, 110), hover.width - 110) }}
        >
          <div className="font-semibold">
            {formatTicks(hover.tick - startTick, zoomed)}
            {hoverRound && (
              <span className="ml-2 font-normal text-white/70">
                Round {hoverRound.number}
                {(spoilers || hover.tick <= known) && `, ${scoreAt(match, hover.tick).join(':')}`}
              </span>
            )}
          </div>
          {hoverOver && !near && (
            <div className="mt-0.5 max-w-80 truncate" style={{ color: hoverCrew === null ? undefined : colors[hoverCrew] }}>
              {resultText(hoverOver, match)}
            </div>
          )}
          {near && (
            <div className="mt-0.5 max-w-80 truncate" style={{ color: near.color }}>
              {near.text}
            </div>
          )}
        </div>
      )}
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label="Match time"
        aria-valuemin={0}
        aria-valuemax={Math.round(whole / TICK_RATE)}
        aria-valuenow={second - Math.floor(startTick / TICK_RATE)}
        aria-valuetext={formatTicks(second * TICK_RATE - startTick)}
        className={cn('relative cursor-pointer touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-[#9cc7ff]', long ? 'h-[62px]' : 'h-[46px]')}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragging.current = true
          resume.current = scene.clock.playing
          const p = at(e.clientX)
          const marker = shown.filter((m) => m.kind !== 'damage' && m.t <= known && Math.abs(m.t - p.tick) < (span / p.width) * 4)[0]
          scene.clock.pause()
          // A click on a mark goes to a moment before it
          scene.clock.seek(marker && e.pointerType === 'mouse' ? marker.t - (marker.kind === 'kill' ? 3 : 1) * TICK_RATE : p.tick)
          setHover(p)
        }}
        onPointerMove={(e) => {
          const p = at(e.clientX)
          setHover(p)
          if (dragging.current && (e.movementX || e.movementY)) scene.clock.seek(p.tick)
        }}
        onPointerUp={(e) => {
          if (dragging.current && resume.current) scene.clock.play()
          dragging.current = false
          if (e.pointerType !== 'mouse') setHover(null)
        }}
        onPointerCancel={() => {
          dragging.current = false
          setHover(null)
        }}
        onPointerLeave={() => !dragging.current && setHover(null)}
        onDoubleClick={() => setView(null)}
      >
        {/* The marks' lane above, the rounds below: the score's line takes both */}
        {line && (
          <>
            <div className="absolute inset-x-0 top-0 h-[40px] overflow-hidden" aria-hidden>
              <div className="absolute inset-x-0 top-1/2 h-px bg-white/25" />
              {spoilers && <div className="absolute inset-y-0 left-0 opacity-40" style={layer}><ScoreLine match={match} over={over} start={start} scale={scale} colors={colors} /></div>}
              <div ref={played} className="absolute inset-0">
                <div className="absolute inset-y-0 left-0" style={layer}><ScoreLine match={match} over={over} start={start} scale={scale} colors={colors} /></div>
              </div>
            </div>
            <div className="absolute inset-x-0 bottom-0 h-[11px] overflow-x-clip" aria-hidden>
              <div className="absolute inset-y-0 left-0" style={layer}>{numbers}</div>
            </div>
          </>
        )}
        <div className={cn('absolute inset-x-0 overflow-hidden', line ? 'bottom-[15px] h-[5px] rounded-full bg-white/20' : 'bottom-0 h-[20px] rounded-[3px] bg-white/8')}>
          {/* Keys: the bar's element has a scale of its own, which the rounds' must not take over */}
          {line ? <div key="bar" ref={bar} className="absolute inset-0 origin-left bg-white/85" /> : <div key="rounds" className="absolute inset-y-0 left-0" style={layer}>{rounds}</div>}
          {loop.loop && <div className="absolute inset-y-0 border-x-2 border-[var(--gold)] bg-[var(--gold)]/35" style={{ left: percent(loop.loop.from), width: `${((loop.loop.to - loop.loop.from) / span) * 100}%` }} />}
          {loop.from !== null && <div className="absolute inset-y-0 w-0.5 bg-[var(--gold)]" style={{ left: percent(loop.from) }} />}
        </div>
        <div className={cn('absolute inset-x-0 top-0 overflow-x-clip', long && !line ? 'h-[40px]' : 'h-[24px]')} aria-hidden>
          <div className="absolute inset-y-0 left-0" style={layer}>{marks}</div>
        </div>
        {zoomed && (
          <div className="absolute inset-x-0 -bottom-[5px] h-[2px] bg-white/12" aria-hidden>
            <div className="absolute inset-y-0 bg-white/60" style={{ left: `${((start - startTick) / whole) * 100}%`, width: `${(span / whole) * 100}%` }} />
          </div>
        )}
        {hover && <div className="absolute inset-y-0 w-px bg-white/50" style={{ left: hover.x }} />}
        <div ref={playhead} className={cn('pointer-events-none absolute top-0 z-[1] -ml-px w-0.5 bg-white', line ? 'bottom-[15px]' : 'bottom-0')}>
          <div className={cn('absolute left-1/2 -translate-x-1/2 rounded-full bg-white shadow', line ? 'bottom-[-4px] size-3.5' : 'bottom-[-3px] size-2.5')} />
        </div>
      </div>
    </div>
  )
}

const rank = (m: Marker) => ({ kill: 4, hit: 3, mark: 3, tv: 2, damage: 1 })[m.kind]

function MarkerShape({ marker, left }: { marker: Marker; left: string }) {
  const { kind, color } = marker
  if (kind === 'damage') return <span className="absolute bottom-0.5 h-[3px] w-[3px] -translate-x-1/2 rounded-full opacity-70" style={{ left, background: color }} />
  if (kind === 'tv') return <span className="absolute bottom-0.5 h-[9px] w-[2px] -translate-x-1/2 opacity-60" style={{ left, background: color }} />
  if (kind === 'hit') return <span className="absolute bottom-0.5 h-[15px] w-[2px] -translate-x-1/2" style={{ left, background: color }} />
  if (kind === 'mark') return <span className={cn('absolute top-0 h-[11px] w-[7px] -translate-x-1/2 [clip-path:polygon(0_0,100%_0,100%_100%,50%_65%,0_100%)]')} style={{ left, background: color }} />
  return <span className="absolute top-[3px] size-[9px] -translate-x-1/2 rotate-45 ring-1 ring-black/60" style={{ left, background: color }} />
}
