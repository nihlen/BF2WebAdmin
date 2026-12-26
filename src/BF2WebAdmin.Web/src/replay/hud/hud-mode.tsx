import { cn } from '@/lib/utils'

/** What is over the picture: everything, only the game's own HUD in a player's view, or nothing */
export type HudMode = 'full' | 'game' | 'none'

export const hudModes: { mode: HudMode; label: string }[] = [
  { mode: 'full', label: 'Full HUD' },
  { mode: 'game', label: 'Game HUD' },
  { mode: 'none', label: 'No HUD' },
]

/** Says for a moment which one H has chosen. A new key shows it again */
export function HudModeNote({ mode }: { mode: HudMode }) {
  return (
    <div className="replay-note absolute inset-x-0 top-[22%] z-10 flex justify-center" role="status" aria-label={hudModes.find((m) => m.mode === mode)!.label}>
      <div className="flex gap-1 rounded-md bg-[var(--plate)] p-1 text-[14px] font-medium" aria-hidden>
        {hudModes.map((m) => <span key={m.mode} className={cn('rounded-[4px] px-3 py-1.5', m.mode === mode ? 'bg-white text-[#0b0e13]' : 'text-white/45')}>{m.label}</span>)}
      </div>
    </div>
  )
}
