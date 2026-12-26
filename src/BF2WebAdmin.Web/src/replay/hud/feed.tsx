import { teamVar, weaponName } from '../format-text'
import { playerName, shortName } from '../match'
import { useSettings } from '../settings'
import { useHudState, useScene } from './context'
import { WeaponIcon } from './icons'

/** The last kills, a line per shot: the crew falls together */
export function KillFeed() {
  const { match, replay } = useScene()
  const kills = useHudState((s) => s.kills)
  return (
    <ul className="flex flex-col items-end gap-1" aria-label="Kill feed">
      {kills.map((index) => {
        const kill = match.kills[index]
        const teams = match.rounds[kill.round]?.teams ?? [2, 1]
        const own = kill.attacker < 0 || kill.victims.includes(kill.attacker)
        const { vp, ap } = kill.events[0]
        const distance = !own && vp.length === 3 && ap.length === 3 ? Math.hypot(vp[0] - ap[0], vp[1] - ap[1], vp[2] - ap[2]) : 0
        const victims = [...new Set(kill.victims)].map((v) => shortName(playerName(replay, v, kill.t))).join(' + ')
        return (
          <li key={index} className="replay-in flex h-8 items-center gap-2 rounded-sm bg-[var(--plate)] px-2.5 text-[13px] font-semibold" title={weaponName(kill.weapon)}>
            {!own && <span style={{ color: teamVar(kill.crew === null ? 0 : teams[kill.crew]) }}>{shortName(playerName(replay, kill.attacker, kill.t))}</span>}
            <WeaponIcon weapon={own ? '' : kill.weapon} />
            <span style={{ color: teamVar(kill.victimCrew === null ? 0 : teams[kill.victimCrew]) }}>{victims}</span>
            {distance > 1 && <span className="font-normal text-[var(--dim)]">{Math.round(distance)} m</span>}
          </li>
        )
      })}
    </ul>
  )
}

export function Chat() {
  const chat = useHudState((s) => s.chat)
  if (!chat.length) return null
  return (
    <ul className="max-w-[300px] space-y-0.5 text-[13px] leading-snug" aria-label="Chat">
      {chat.map((c) => (
        <li key={c.id} className="replay-in w-fit max-w-full rounded-sm bg-[var(--plate)] px-2 py-0.5 break-words">
          <span className="font-semibold" style={{ color: teamVar(c.team) }}>
            {shortName(c.name)}
          </span>{' '}
          <span className="text-white/85">{c.text}</span>
        </li>
      ))}
    </ul>
  )
}

/** Who the picture is about, and how they fly; compact: only who, beside the game's own instruments */
export function Observed({ compact }: { compact?: boolean }) {
  const o = useHudState((s) => s.observed)
  const team = useHudState((s) => (s.observed && s.observed.crew !== null ? s.crews?.[s.observed.crew].team : 0) ?? 0)
  const range = useHudState((s) => s.range)
  const showRange = useSettings().range
  if (!o) return null
  return (
    <div className="flex items-stretch overflow-hidden rounded-md bg-[var(--plate)] text-[13px]">
      <span className="w-1" style={{ background: teamVar(team) }} />
      <span className="flex flex-col justify-center px-3 py-1.5">
        <span className="max-w-40 truncate text-[15px] leading-tight font-semibold">{shortName(o.name)}</span>
        <span className="text-[11.5px] leading-tight whitespace-nowrap text-[var(--dim)]">
          {o.view}
          {o.ping > 0 && `, ping ${o.ping}, lag ${o.lag} ms`}
        </span>
      </span>
      {!compact && (
        <>
          <Reading value={o.speed} unit="km/h" />
          <Reading value={o.altitude} unit="m high" />
          <Reading value={o.heading} unit={`° ${compass(o.heading)}`} />
        </>
      )}
      {!compact && range && showRange && <Reading value={range.distance} unit={range.seconds === null ? 'm, out of reach' : `m, TV ${range.seconds.toFixed(1)} s`} wide />}
    </div>
  )
}

const compass = (heading: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(heading / 45) % 8]

function Reading({ value, unit, wide }: { value: number; unit: string; wide?: boolean }) {
  return (
    <span className={`replay-tall flex flex-col items-center justify-center border-l border-white/8 px-2 py-1 ${wide ? 'w-[92px] max-sm:hidden' : 'w-[62px]'}`}>
      <span className="text-[16px] leading-tight font-semibold">{value}</span>
      <span className="text-[11px] leading-tight whitespace-nowrap text-[var(--dim)]">{unit}</span>
    </span>
  )
}

/** The TV sight. The game draws it for 4:3 and stretches it on a wide screen */
export function TvSight() {
  const tv = useHudState((s) => s.tv)
  if (!tv) return null
  return (
    <svg className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet" aria-hidden>
      <g fill="none" stroke="white" strokeWidth="0.28" opacity="0.85" transform="translate(50 50) scale(1.3333 1) translate(-50 -50)">
        <path d="M50 38v8M50 54v8M38 50h8M54 50h8" />
        <rect x="44" y="44" width="12" height="12" />
        <path d="M25 30v-5h5M75 30v-5h-5M25 70v5h5M75 70v5h-5" />
      </g>
    </svg>
  )
}
