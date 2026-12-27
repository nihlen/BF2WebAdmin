import { X } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import type { CameraMode } from '../cameras'
import { CURRENT_COLOR, HIT_COLOR, PARTS_COLOR, SWEEP_COLOR, TESTED_COLOR } from '../colors'
import { formatTicks, hitOn, hitText, launchText, mapTitle, metres, teamVar, weaponName } from '../format-text'
import { LONGEST } from '../launch-path'
import { hasPlayers, hitTarget, type Launch, launchKeyTick, playerName, shortName } from '../match'
import type { ReplayScene } from '../scene'
import { type Settings, updateSettings, useSettings } from '../settings'
import { computeStats } from '../stats'
import { TICK_RATE } from '../types'
import { cameras } from './controls'
import { useHudState, useScene } from './context'
import { insetMoved, resetInset } from './team-inset'
import { resultText, useCrewColors, useRoundsOver, wonBy } from './rounds'

export function PanelFrame({ title, onClose, className, children }: { title: string; onClose: () => void; className?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className={cn('replay-in pointer-events-auto flex min-h-0 flex-col overflow-hidden rounded-md bg-[rgb(9_11_15/.93)] ring-1 ring-white/10', className)}>
      <header className="flex items-center justify-between py-1.5 pr-1.5 pl-3">
        <h2 className="text-[14px] font-semibold">{title}</h2>
        <button type="button" className="replay-btn !h-7 !min-w-7" aria-label={`Close ${title}`} onClick={onClose}>
          <X />
        </button>
      </header>
      {children}
    </section>
  )
}

const crewColor = (launch: Launch, scene: ReplayScene) => teamVar(launch.crew === null ? 0 : (scene.match.rounds[launch.round]?.teams ?? [2, 1])[launch.crew])

type MissileFilter = 'all' | 'hits' | 'rare'
const missileFilters: { name: MissileFilter; label: string; title: string; has: (l: Launch) => boolean }[] = [
  { name: 'all', label: 'All', title: 'Every TV missile', has: () => true },
  { name: 'hits', label: 'Hits', title: 'Those that hit an enemy helicopter', has: hitTarget },
  { name: 'rare', label: 'Rare hits', title: 'On a rotor, a missile under the wing, the crew, or a hull that was not rewound', has: (l) => hitOn(l)?.rare ?? false },
]

/** Every TV missile with what became of it; a click opens its analysis */
export function MissilePanel({ onClose }: { onClose: () => void }) {
  const scene = useScene()
  const { match, replay } = scene
  const selected = useHudState((s) => s.launch)
  const second = useHudState((s) => Math.floor(s.tick / 15))
  // Of a recording that still runs, those up to the live point
  const until = useHudState((s) => (s.stream ? s.end : Infinity))
  const tv = useMemo(() => match.launches.filter((l) => l.kind === 'tv' && l.end <= until), [match, until])
  // Kept while the player is open: a picked missile and other panels close this one
  const [filter, setFilter] = useState<MissileFilter>(lastFilter)
  const counts = useMemo(() => missileFilters.map((f) => tv.filter(f.has).length), [tv])
  const groups = useMemo(() => {
    const { has } = missileFilters.find((f) => f.name === filter)!
    // In the order they were fired: what was fired between two rounds is listed between them
    const list: [number, Launch[]][] = []
    for (const l of tv.filter(has)) {
      const last = list.at(-1)
      if (last?.[0] === l.round) last[1].push(l)
      else list.push([l.round, [l]])
    }
    return list
  }, [tv, filter])

  return (
    <PanelFrame title="TV missiles" onClose={() => (selected !== null && window.innerWidth < 640 ? scene.selectLaunch(null) : onClose())} className="w-[300px] max-sm:w-full">
      {selected === null && (
        <p className="px-3 pb-2 text-[12.5px] text-[var(--dim)]">
          {tv.length === 0 ? 'No TV missile was fired in this recording.' : 'Pick one to see where the server tested it.'}
        </p>
      )}
      {tv.length > 0 && (
        <div className={cn('mx-2 mb-2 flex gap-1', selected !== null && 'max-sm:hidden')} role="radiogroup" aria-label="Which missiles">
          {missileFilters.map(({ name, label, title }, i) => (
            <button key={name} type="button" role="radio" aria-checked={filter === name} title={title} className="replay-btn !h-7 flex-1 bg-white/10 !text-[12px]" onClick={() => setFilter((lastFilter = name))}>
              {label} <span className="opacity-60">{counts[i]}</span>
            </button>
          ))}
        </div>
      )}
      {selected !== null && match.launches[selected] && <LaunchCard launch={match.launches[selected]} />}
      {/* On a phone the picked missile takes the list's place: closing it brings the list back */}
      <div className={cn('replay-scroll min-h-0 flex-1 overflow-y-auto pb-1.5', selected !== null && 'max-sm:hidden')}>
        {groups.map(([round, launches]) => (
          <div key={launches[0].index}>
            <h3 className="sticky top-0 bg-[rgb(9_11_15/.96)] px-3 py-1 text-[12px] font-semibold text-white/60">{round < 0 ? 'Between rounds' : `Round ${match.rounds[round].number}`}</h3>
            {launches.map((l) => {
              const on = hitOn(l)
              const now = second * 15 >= l.start && second * 15 <= l.end
              return (
                <button
                  key={l.index}
                  type="button"
                  aria-pressed={selected === l.index}
                  onClick={() => (selected === l.index ? scene.selectLaunch(null) : scene.openLaunch(l.index))}
                  className={cn('flex w-full items-baseline gap-2 px-3 py-1 text-left text-[13px] hover:bg-white/8 focus-visible:bg-white/12 focus-visible:outline-none', selected === l.index && 'bg-white/16')}
                >
                  <span className="w-9 shrink-0 text-white/55">{formatTicks(l.start - replay.startTick)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium" style={{ color: crewColor(l, scene) }}>{shortName(playerName(replay, l.owner, l.start))}</span>
                    {now && <span className="ml-1.5 inline-block size-1.5 rounded-full bg-[var(--gold)] align-middle" />}
                    <span className={cn('block truncate text-[12px]', hitTarget(l) ? 'text-[#5ddb8b]' : 'text-white/60')}>{launchText(l, match, replay)}</span>
                    {on && <span className={cn('block truncate text-[12px]', on.rare ? 'font-medium text-[var(--gold)]' : 'text-white/60')} title={testedTitle(on.rewound, l.lagMs)}>{hitText(on)}</span>}
                  </span>
                  {l.lagMs > 0 && <span className="shrink-0 text-[12px] text-white/50">{l.lagMs} ms</span>}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </PanelFrame>
  )
}

let lastFilter: MissileFilter = 'all'

const testedTitle = (rewound: boolean, lagMs: number) => (rewound ? `Rewound: tested where it was ${lagMs} ms before` : 'Direct: tested where it was at the hit')

/** The selected missile: the numbers of its hit or miss, and the ways to look at it */
function LaunchCard({ launch }: { launch: Launch }) {
  const scene = useScene()
  const { playing, tick, camera } = useHudState((s) => ({ playing: s.playing, tick: s.tick, camera: s.camera }))
  const key = launchKeyTick(launch)
  const collision = launch.trace?.collisions[0]
  const on = hitOn(launch)
  const { closest } = launch
  const flight = (Math.max(launch.impact, launch.end) - launch.start) / TICK_RATE
  const button = 'replay-btn !h-7 flex-1 bg-white/10 !text-[12px]'
  const view = (mode: CameraMode, label: string, title: string) => (
    <button type="button" role="radio" aria-checked={camera === mode} className={button} title={title} onClick={() => scene.setCamera(mode, launch.owner)}>
      {label}
    </button>
  )
  return (
    <div className="mx-2 mb-2 rounded bg-white/7 p-2 text-[12.5px]">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 [&_dd]:text-right [&_dd]:font-medium [&_dt]:text-white/60">
        <dt>Flight</dt>
        <dd>{flight.toFixed(1)} s</dd>
        <dt>Lag compensation</dt>
        <dd>{launch.trace ? `${launch.lagMs} ms` : 'Not recorded'}</dd>
        {closest && (
          <>
            <dt className="flex items-center gap-1.5"><Dot color={TESTED_COLOR} />{closest.hull ? 'Closest to the tested hull' : 'Closest to the tested centre'}</dt>
            <dd>{metres(closest.tested)}</dd>
            <dt className="flex items-center gap-1.5"><Dot color={CURRENT_COLOR} />And to where it really was</dt>
            <dd>{metres(closest.current)}</dd>
          </>
        )}
        {collision && (
          <>
            <dt className="flex items-center gap-1.5"><Dot color={HIT_COLOR} />Hit</dt>
            <dd className="min-w-0 break-words" title={collision.part}>
              {collision.kind === 'terrain' ? 'Ground or water' : (on?.part ?? collision.part.replaceAll('_', ' '))}
            </dd>
            {on && (
              <>
                <dt>Tested</dt>
                <dd title={testedTitle(on.rewound, launch.lagMs)}>{on.rewound ? `Rewound ${launch.lagMs} ms` : 'Direct, where it was'}</dd>
              </>
            )}
          </>
        )}
        <dt>Tick</dt>
        <dd>
          {tick - launch.start} of {key - launch.start}
        </dd>
      </dl>
      <div className="mt-2 flex gap-1" role="radiogroup" aria-label="View of the missile">
        {view('missile', 'Behind', 'From behind the missile')}
        {view('tv', 'TV', "The missile's own camera")}
        {view('impact', 'Side', 'Across its path, where it hit or passed')}
      </div>
      <div className="mt-1 flex gap-1">
        <button type="button" className={button} title="The whole flight again, in this view" onClick={() => scene.openLaunch(launch.index, camera === 'tv' || camera === 'impact' ? camera : 'missile')}>
          Play again
        </button>
        <button type="button" className={button} disabled={!playing && tick === key} title="Stand still where it hit or passed (Z)" onClick={() => scene.inspectLaunch()}>
          {hitTarget(launch) ? 'Go to the hit' : 'Go to its closest'}
        </button>
      </div>
      <details className="mt-2 text-[12px]">
        <summary className="cursor-pointer text-white/60 hover:text-white">What the colours mean</summary>
        <AnalysisLegend />
      </details>
    </div>
  )
}

const Dot = ({ color }: { color: string }) => <span className="size-2 shrink-0 rounded-[2px]" style={{ background: color }} />

/** What the analysis' colours mean */
function AnalysisLegend() {
  const rows: [string, string][] = [
    [CURRENT_COLOR, 'Where the helicopter was'],
    [TESTED_COLOR, 'Where the server tested its hull'],
    [PARTS_COLOR, 'Rotors and parts, not rewound'],
    [SWEEP_COLOR, 'The missile and its step this tick'],
    [HIT_COLOR, 'What it hit'],
  ]
  return (
    <ul className="mt-1 space-y-0.5" aria-label="Colours of the analysis">
      {rows.map(([color, text]) => (
        <li key={text} className="flex items-center gap-2 text-white/80">
          <Dot color={color} />
          {text}
        </li>
      ))}
    </ul>
  )
}

/** Every round to click, in its winner's colour */
export function RoundsPanel({ onClose }: { onClose: () => void }) {
  const scene = useScene()
  const { match, replay } = scene
  const colors = useCrewColors()
  const over = useRoundsOver()
  const round = useHudState((s) => s.round)
  const begun = useHudState((s) => match.rounds.filter((r) => r.start <= s.end).length)
  return (
    <PanelFrame title="Rounds" onClose={onClose} className="max-h-full max-w-full">
      <ol className="replay-scroll grid min-h-0 grid-cols-10 gap-1 overflow-y-auto px-3 pb-3 max-sm:grid-cols-7" aria-label="Rounds">
        {match.rounds.slice(0, begun).map((r) => {
          const crew = r.index < over ? wonBy(r) : null
          return (
            <li key={r.index} className="flex">
              <button
                type="button"
                aria-current={r.index === round}
                title={`Round ${r.number}, ${formatTicks(r.start - replay.startTick)}${r.index < over ? `: ${resultText(r, match)}, ${r.after[0]}:${r.after[1]}` : ''}`}
                onClick={() => scene.seekRoundIndex(r.index)}
                className={cn('relative h-6 w-9 overflow-hidden rounded-[3px] bg-white/12 text-[12px] font-semibold hover:ring-2 hover:ring-white/70 focus-visible:outline-2 focus-visible:outline-[#9cc7ff]', r.index === round && 'bg-white text-[#0b0e13]')}
              >
                {crew !== null && r.index !== round && <span className="absolute inset-0 opacity-45" style={{ background: colors[crew] }} />}
                <span className="relative">{r.number}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </PanelFrame>
  )
}

export function StatsPanel({ onClose }: { onClose: () => void }) {
  const scene = useScene()
  const { replay } = scene
  const whole = scene.match
  // While the recording runs, the rounds that are over at the live point
  const over = useHudState((s) => (s.stream ? whole.rounds.filter((r) => r.end <= s.end).length : whole.rounds.length))
  const match = useMemo(() => (over < whole.rounds.length ? { ...whole, rounds: whole.rounds.slice(0, over) } : whole), [whole, over])
  const stats = useMemo(() => computeStats(replay, match, scene.seaLevel), [replay, match, scene])
  const score = match.rounds.at(-1)?.after ?? [0, 0]
  const share = (hits: number, shots: number) => (shots ? `${hits}/${shots}` : '0')
  const cell = 'px-2 py-1.5 text-right'
  const table = 'w-full whitespace-nowrap text-[13px] [&_tbody_tr]:border-t [&_tbody_tr]:border-white/8 [&_th]:px-2 [&_th]:py-1 [&_th]:text-right [&_th]:text-[12px] [&_th]:font-medium [&_th]:text-white/55'

  return (
    <PanelFrame title={[mapTitle(replay.head.map), match.crews.filter(hasPlayers).map((c) => (match.rounds.length ? `${c.name} ${score[c.index]}` : c.name)).join(', ')].filter(Boolean).join(': ')} onClose={onClose} className="max-h-full w-[880px] max-w-full">
      <div className="replay-scroll min-h-0 overflow-auto px-3 pb-3">
        {match.scoreFrom > 0 && <p className="px-2 pb-1.5 text-[12.5px] text-white/60">Recorded from round {match.scoreFrom} on: the rounds before are not in the score.</p>}
        <table className={table}>
          <thead>
            <tr>
              <th className="!text-left">Player</th>
              <th>Kills</th>
              <th>Deaths</th>
              <th title="TV missiles that hit, of those fired">TV hits</th>
              <th title="Rockets that did damage, of those fired">Rockets</th>
              <th>Gun rounds</th>
              <th>Damage</th>
              <th>Taken</th>
              <th title="Average speed in the air">Speed</th>
              <th title="Average height over the sea">Height</th>
              <th>Ping</th>
            </tr>
          </thead>
          <tbody>
            {stats.players.map((p) => (
              <tr key={p.key} className={cn(p.crew === 1 && stats.players.find((x) => x.crew === 1) === p && '!border-white/25')}>
                <td className="px-2 py-1.5">
                  <span className="mr-2 inline-block h-3.5 w-1 rounded-[1px] align-[-2px]" style={{ background: teamVar(match.rounds[0]?.teams[p.crew] ?? 2 - p.crew) }} />
                  <span className="font-semibold">{shortName(p.name)}</span>
                  <span className="ml-2 text-[12px] text-white/50">{p.seat === 0 ? 'Pilot' : p.seat === 1 ? 'Gunner' : ''}</span>
                </td>
                <td className={cn(cell, 'font-semibold')}>{p.kills}</td>
                <td className={cell}>{p.deaths}</td>
                <td className={cell}>{share(p.tvHits, p.tvShots)}</td>
                <td className={cell}>{share(p.rocketHits, p.rocketShots)}</td>
                <td className={cell}>{p.gunRounds}</td>
                <td className={cell}>{Math.round(p.damageDealt)}</td>
                <td className={cell}>{Math.round(p.damageTaken)}</td>
                <td className={cell}>{Math.round(p.avgSpeed)} km/h</td>
                <td className={cell}>{Math.round(p.avgAltitude)} m</td>
                <td className={cell}>{Math.round(p.avgPing)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {stats.rounds.length > 0 && (
          <table className={cn(table, 'mt-4')}>
            <thead>
              <tr>
                <th className="!text-left">Round</th>
                <th className="!text-left">Winner</th>
                <th className="!text-left">Decided by</th>
                <th>Length</th>
                <th>TV missiles</th>
                <th>Damage</th>
                <th>Score</th>
              </tr>
            </thead>
            <tbody>
              {stats.rounds.map((r) => {
                const info = match.rounds[r.index]
                const won = r.winner === 0 || r.winner === 1 ? r.winner : null
                return (
                  <tr key={r.index} className="cursor-pointer hover:bg-white/6" onClick={() => scene.seekRoundIndex(r.index)}>
                    <td className="px-2 py-1.5">
                      <button type="button" className="font-semibold underline-offset-2 hover:underline focus-visible:outline-2" title="Go to this round">
                        {r.number}
                      </button>
                    </td>
                    <td className="px-2 py-1.5 font-medium" style={{ color: won === null ? undefined : teamVar(info.teams[won]) }}>{won === null ? (r.winner === -1 ? 'Draw' : 'No result') : match.crews[won].name}</td>
                    <td className="px-2 py-1.5 text-white/75">{r.weapon ? weaponName(r.weapon) : ''}</td>
                    <td className={cell}>{formatTicks(r.seconds * TICK_RATE)}</td>
                    <td className={cell}>{r.tvShots[0]} : {r.tvShots[1]}</td>
                    <td className={cell}>{Math.round(r.damage[0])} : {Math.round(r.damage[1])}</td>
                    <td className={cn(cell, 'font-semibold')}>{info.after[0]} : {info.after[1]}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </PanelFrame>
  )
}

type BooleanSetting = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]
const toggles: { title: string; items: [BooleanSetting, string][] }[] = [
  { title: 'On the helicopters', items: [['plates', 'Names and health'], ['xray', 'Silhouettes through terrain (X)'], ['trails', 'Flight trails'], ['missileTrails', 'TV missile paths'], ['launchPath', 'Line from your TV launcher'], ['aimLines', 'Aim lines'], ['hitboxes', 'Hitboxes'], ['effects', 'Tracers, smoke and explosions']] },
  { title: 'On the screen', items: [['crewPanels', 'Crew panels'], ['minimap', 'Minimap'], ['killFeed', 'Kill feed'], ['chat', 'Chat'], ['radio', 'Radio messages and spotting'], ['range', 'Distance and TV flight time'], ['gameHud', 'Battlefield 2 HUD in first person'], ['tvFilter', 'Black and white TV picture'], ['autoHide', 'Hide the controls while it plays'], ['hidePanels', 'and the crew and player panels'], ['hideMinimap', 'and the minimap']] },
  { title: "Team's view", items: [['insetBorder', "Border around the gunner's picture"]] },
  { title: 'Playback', items: [['skipDead', 'Skip the time between rounds'], ['spoilers', 'Results ahead on the timeline'], ['autoSlow', 'Slow motion on kills'], ['pauseHidden', 'Pause in a background tab']] },
]

/** Only while the controls hide */
const withControls: BooleanSetting[] = ['hidePanels', 'hideMinimap']

export function ViewPanel({ onClose, chat }: { onClose: () => void; chat: boolean }) {
  const settings = useSettings()
  const range = (id: 'fov' | 'sensitivity' | 'launchPathLength', label: string, min: number, max: number, step: number, text: string) => (
    <label className="flex items-center gap-3 px-3 py-1 text-[13px]">
      <span className="w-24 shrink-0 text-white/80">{label}</span>
      <input type="range" className="min-w-0 flex-1 accent-white" min={min} max={max} step={step} value={settings[id]} onChange={(e) => updateSettings({ [id]: Number(e.target.value) })} />
      <span className="w-10 shrink-0 text-right">{text}</span>
    </label>
  )
  return (
    <PanelFrame title="View" onClose={onClose} className="w-[300px] max-sm:w-full">
      <div className="replay-scroll min-h-0 overflow-y-auto pb-2">
        {toggles.map((group) => (
          <fieldset key={group.title} className="min-w-0 pb-1.5">
            <legend className="px-3 pt-1.5 pb-0.5 text-[12px] font-semibold text-white/55">{group.title}</legend>
            {group.items.filter(([name]) => chat || name !== 'chat').map(([name, label]) => (
              <Fragment key={name}>
                <label className={cn('flex cursor-pointer items-center gap-2.5 px-3 py-[3px] text-[13px] hover:bg-white/6 has-disabled:pointer-events-none has-disabled:opacity-40', withControls.includes(name) && 'pl-9')}>
                  <input type="checkbox" className="size-3.5 accent-white" disabled={withControls.includes(name) && !settings.autoHide} checked={settings[name]} onChange={(e) => updateSettings({ [name]: e.target.checked })} />
                  {label}
                </label>
                {name === 'launchPath' && settings.launchPath && <div className="pl-6">{range('launchPathLength', 'Line length', 10, LONGEST, 5, `${settings.launchPathLength} m`)}</div>}
              </Fragment>
            ))}
            {group.items[0][0] === 'insetBorder' && insetMoved(settings) && (
              <button type="button" className="replay-btn mx-3 mt-1 bg-white/10" onClick={resetInset}>Move the picture back to its corner</button>
            )}
          </fieldset>
        ))}
        {range('fov', 'Outside view', 30, 80, 1, `${settings.fov}°`)}
        {range('sensitivity', 'Mouse speed', 0.3, 3, 0.1, settings.sensitivity.toFixed(1))}
        <label className="flex items-center gap-3 px-3 py-1 text-[13px]">
          <span className="w-24 text-white/80">Fog</span>
          <select className="replay-btn !h-7 flex-1 bg-white/10 [&>option]:bg-[#141821]" value={settings.fog} onChange={(e) => updateSettings({ fog: e.target.value as Settings['fog'] })}>
            <option value="game">As in the game</option>
            <option value="thin">Thin, to see the whole map</option>
          </select>
        </label>
        <label className="flex items-center gap-3 px-3 py-1 text-[13px]">
          <span className="w-24 text-white/80">Quality</span>
          <select className="replay-btn !h-7 flex-1 bg-white/10 [&>option]:bg-[#141821]" value={settings.quality} onChange={(e) => updateSettings({ quality: e.target.value as Settings['quality'] })}>
            <option value="high">High</option>
            <option value="low">Low, for slow machines</option>
          </select>
        </label>
      </div>
    </PanelFrame>
  )
}

const keys: { title: string; rows: [string, string][] }[] = [
  {
    title: 'Playback',
    rows: [['Space', 'Play or pause'], [', .', 'One tick back or forward'], ['← →', '5 seconds back or forward'], ['↑ ↓', 'Faster or slower'], ['End', 'To the live point, while the match runs'], ['0', 'Normal speed'], ['[ ]', 'Previous or next round'], ['P N', 'Previous or next kill'], ['R', 'Replay the last kill, slowly'], ['L', 'Set A, then B, then clear the loop'], ['Wheel', 'Zoom the timeline, double-click for all of it']],
  },
  { title: 'Cameras', rows: [['1 – 4', 'Pick a player'], ...cameras.map((c): [string, string] => [c.key, c.label]), ['Drag, wheel', 'Turn and zoom around the subject']] },
  {
    title: 'Free camera',
    rows: [['W A S D', 'Fly where you look'], ['Q E', 'Down or up'], ['Shift, Alt', 'Faster, slower'], ['Wheel, − +', 'Flight speed'], ['Drag', 'Look around']],
  },
  { title: 'Screen', rows: [['M', 'TV missiles'], ['H', 'Everything, only the game\'s HUD, or no HUD'], ['Tab, J', 'Scoreboard and statistics; hold Tab for a look'], ['X', 'Silhouettes through terrain'], ['Z', "The selected missile's hit"], ['Enter', 'Full screen, or double click the picture'], ['Esc', 'Close, or clear the missile'], ['?', 'These keys']] },
]

export function HelpPanel({ onClose }: { onClose: () => void }) {
  return (
    <PanelFrame title="Keys" onClose={onClose} className="max-h-full w-[820px] max-w-full">
      <div className="replay-scroll grid min-h-0 gap-x-8 gap-y-4 overflow-y-auto px-3 pb-4 sm:grid-cols-2">
        {keys.map((group) => (
          <div key={group.title}>
            <h3 className="mb-1 text-[12px] font-semibold text-white/55">{group.title}</h3>
            <dl className="space-y-[3px] text-[13px]">
              {group.rows.map(([key, text]) => (
                <div key={text} className="flex items-baseline gap-3">
                  <dt className="w-24 shrink-0 font-semibold">{key}</dt>
                  <dd className="text-white/80">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </PanelFrame>
  )
}
