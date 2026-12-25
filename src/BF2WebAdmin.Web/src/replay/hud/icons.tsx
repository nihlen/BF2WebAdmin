import { weaponKind } from '../format-text'

/** A kill feed's weapon: a missile with its fins, a rocket pair, a cannon's rounds */
export function WeaponIcon({ weapon, className = 'h-3.5 w-7' }: { weapon: string; className?: string }) {
  const kind = weaponKind(weapon)
  return (
    <svg viewBox="0 0 28 14" fill="currentColor" className={className} aria-hidden>
      {kind === 'tv' ? (
        <path d="M27 7c-1.6-1.6-3.2-2.2-5.4-2.2H18L16.3 2h-2l1 2.8H7L4.2 1.5H2L3.6 5v4L2 12.500h2.200L7 9.200h8.300l-1 2.800h2L18 9.200h3.600C23.800 9.200 25.400 8.600 27 7z" />
      ) : kind === 'rocket' ? (
        <path d="M26 4 23 2.500H8L6 1H4l1 3-1 3h2l2-1.500h15zM24 10.500 21 9H6L4 7.500H2l1 3-1 3h2L6 12h15z" />
      ) : kind === 'gun' ? (
        <path d="M2 6h6v2H2zM10 6h5v2h-5zM17 5h6c1.500 0 2.500 1 3 2-.500 1-1.500 2-3 2h-6z" />
      ) : (
        <path d="M14 1.500a5 5 0 0 0-5 5c0 1.800.9 3.200 2.200 4v2h5.600v-2c1.300-.8 2.200-2.200 2.200-4a5 5 0 0 0-5-5zm-2 6.300a1.300 1.300 0 1 1 0-2.600 1.300 1.300 0 0 1 0 2.600zm4 0a1.300 1.300 0 1 1 0-2.600 1.300 1.300 0 0 1 0 2.600z" />
      )}
    </svg>
  )
}

/** The attack helicopters from above, for the crew panels */
export function HeliIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" className={className} aria-hidden>
      <path d="M16 3c1.500 0 2.200 2 2.200 4.500V11l5.300 1v1.800l-5.300.7-.7 5 .2 6.500 2.300 1v1.500h-8V27l2.300-1 .2-6.500-.7-5-5.300-.700V12l5.300-1V7.500C13.800 5 14.500 3 16 3z" />
      <path d="M4.500 4.500 27.500 20M27.500 4.500 4.500 20" stroke="currentColor" strokeWidth="1.300" opacity=".55" />
    </svg>
  )
}
