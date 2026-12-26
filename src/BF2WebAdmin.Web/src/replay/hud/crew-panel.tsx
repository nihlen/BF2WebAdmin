import { heliName, teamVar } from '../format-text'
import { hasPlayers, shortName } from '../match'
import { cn } from '@/lib/utils'
import { useHudState, useScene } from './context'
import { HeliIcon, WeaponIcon } from './icons'

/** One crew's helicopter (nothing for a crew without players): health, the TV missile's reload, and the pilot and gunner to pick by clicking or 1-4 */
export function CrewPanel({ index }: { index: 0 | 1 }) {
  const scene = useScene()
  const crew = useHudState((s) => s.crews?.[index] ?? null)
  const observed = useHudState((s) => s.observed?.id ?? -1)
  if (!crew || !hasPlayers(scene.match.crews[index])) return null
  const right = index === 1
  const color = teamVar(crew.team)
  const health = Math.round(crew.health * 100)

  return (
    <section
      aria-label={`${crew.name}'s helicopter`}
      className={cn('pointer-events-auto w-[272px] overflow-hidden rounded-md bg-[var(--plate)] transition-opacity max-lg:w-[212px]', !crew.alive && 'opacity-60')}
    >
      <div className={cn('flex items-center gap-2 px-2.5 pt-2 pb-1.5', right && 'flex-row-reverse')}>
        <HeliIcon className="size-5 shrink-0" />
        <span className="text-[13px] font-semibold">{heliName(crew.template)}</span>
        {crew.damage && <span key={crew.damage.amount} className="replay-hit rounded-sm px-1 text-[12px] font-semibold text-[#ff8f89]">−{crew.damage.amount}</span>}
        <span className={cn('text-[20px] leading-none font-semibold', right ? 'mr-auto' : 'ml-auto', health < 30 && crew.alive && 'text-[#ff8f89]')}>{crew.alive ? health : 'Down'}</span>
      </div>
      <div className="h-[5px] bg-white/12" role="meter" aria-label="Health" aria-valuenow={health} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn('h-full transition-[width] duration-200', right && 'ml-auto')} style={{ width: `${crew.alive ? health : 0}%`, background: color }} />
      </div>
      <div className="py-1">
        {crew.players.map((p, seat) => (
          <button
            key={`${p.id} ${p.name}`}
            type="button"
            disabled={p.id < 0}
            onClick={() => scene.setPlayer(p.id)}
            title={p.id < 0 ? `${p.name} left` : seat < 2 ? `Watch ${p.name} (${index * 2 + seat + 1})` : `Watch ${p.name}`}
            className={cn(
              'flex h-[26px] w-full items-center gap-2 px-2.5 text-left text-[13px] hover:bg-white/8 focus-visible:bg-white/12 focus-visible:outline-none',
              right && 'flex-row-reverse text-right',
              observed === p.id && 'bg-white/14',
            )}
          >
            <kbd className="w-4 shrink-0 rounded-[3px] bg-white/12 text-center font-sans text-[11px] leading-4 text-white/75 max-lg:hidden">{seat < 2 ? index * 2 + seat + 1 : ''}</kbd>
            <span className={cn('min-w-0 truncate font-medium', !p.alive && 'text-white/45 line-through')}>{shortName(p.name)}</span>
            <span className="shrink-0 text-[11.5px] text-[var(--dim)]">{p.seat === 0 ? 'Pilot' : p.seat === 1 ? 'Gunner' : ''}</span>
            <span className={cn('shrink-0 text-[11.5px] text-[var(--dim)]', right ? 'mr-auto' : 'ml-auto')}>{p.id < 0 ? 'Left' : p.ping === null ? 'Bot' : `${p.ping} ms`}</span>
            <span className={cn('w-5 shrink-0 font-semibold', right ? 'text-left' : 'text-right')} title={`${p.kills} kills`}>{p.kills}</span>
          </button>
        ))}
      </div>
      <div className={cn('flex items-center gap-2 border-t border-white/8 px-2.5 py-1.5', right && 'flex-row-reverse')}>
        <span className={cn('flex', right && '-scale-x-100')} style={{ color: crew.tv >= 1 ? color : 'rgb(255 255 255 / .4)' }}>
          <WeaponIcon weapon="tv" className="h-3 w-6" />
        </span>
        <div className="h-1 flex-1 bg-white/12">
          <div className={cn('h-full', right && 'ml-auto')} style={{ width: `${crew.tv * 100}%`, background: crew.tv >= 1 ? color : 'rgb(255 255 255 / .5)' }} />
        </div>
        <span className={cn('w-[62px] text-[11.5px]', right ? 'text-left' : 'text-right', crew.tvFlying ? 'text-[var(--gold)]' : 'text-[var(--dim)]')}>
          {!crew.alive ? '' : crew.tvFlying ? 'In flight' : crew.tv >= 1 ? 'Loaded' : `${((1 - crew.tv) * 6.65).toFixed(1)} s`}
        </span>
      </div>
    </section>
  )
}
