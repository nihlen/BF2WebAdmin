/** Team 2 is the US side (blue), team 1 the opposing force (red) on every map: colour by team id (lib/teams.ts) */
export const teamColor = (team: number) => (team === 2 ? '#4c9dff' : team === 1 ? '#ff5a52' : '#c9ced6')

/** The hit/miss analysis, as in the live viewer: red where the target was, blue where the server tested it */
export const CURRENT_COLOR = '#ff3b3b'
export const TESTED_COLOR = '#3b82ff'
export const PARTS_COLOR = '#f97316'
export const SWEEP_COLOR = '#facc15'
export const HIT_COLOR = '#22c55e'
export const PATH_COLOR = '#f5e9c8'
export const IMPACT_COLOR = '#d4d4d4'
