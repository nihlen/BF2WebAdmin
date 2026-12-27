// A decoded match replay (.bf2r). docs/replays.md describes the file; format.ts reads it into these types, and the
// recorder (BF2WebAdmin.Server/Replays) writes the JSON parts from records of the same shape.
//
// Positions are BF2 metres [x, y up, z]; rotations are [yaw, pitch, roll] in degrees (viewer/coords.ts converts them).
// All ticks are absolute server ticks, 30 a second; subtract Replay.startTick for replay time.

export const TICK_RATE = 30

export interface ReplayHead {
  id: string
  serverId: string
  serverName: string
  map: string
  mode: string
  /** ISO time of the first tick */
  startedAt: string
  startTick: number
  /** 'match' (recorded automatically) or 'manual' */
  trigger: 'match' | 'manual'
  matchId: string | null
  team1: string
  team2: string
  /** How many of the file's units make a metre, a degree, full health, 1 m/s and a metre to a TV crosshair's point; the
   *  decoded tracks are in those already */
  scale?: { position: number; rotation: number; health: number; velocity: number; distance: number }
}

export interface ReplayPlayer {
  /** The player id in the tracks and events. An id can be given to a later player: see from/to */
  id: number
  name: string
  hash: string
  country: string | null
  bot: boolean
  /** Ticks this player had the id */
  from: number
  to: number
}

export interface ReplayRoundPlayer {
  id: number
  name: string
  hash: string
  team: number
  /** 0 pilot, 1 gunner, -1 unknown */
  seat: number
  vehicle: string
}

export interface ReplayRound {
  id: string
  number: number
  startTick: number
  /** null: the recording stopped, or the round was dropped, before it ended */
  endTick: number | null
  /** 1 or 2, -1 draw, 0 no result. Teams can swap sides during a match: crews are followed by their players */
  winner: number
  players: ReplayRoundPlayer[]
}

export interface ReplayFoot {
  endTick: number
  players: ReplayPlayer[]
  rounds: ReplayRound[]
}

/** Events in tick order. Player ids are -1 for none */
export type ReplayEvent =
  | { t: number; k: 'roundStart'; round: ReplayRound }
  | { t: number; k: 'roundEnd'; round: ReplayRound }
  | { t: number; k: 'join' | 'leave'; player: ReplayPlayer }
  | { t: number; k: 'kill'; victim: number; attacker: number; weapon: string; kind: number; vp: number[]; ap: number[]; vehicle: string }
  | { t: number; k: 'death'; player: number; p: number[] }
  | { t: number; k: 'spawn'; player: number; p: number[] }
  | { t: number; k: 'chat'; player: number; name: string; channel: string; text: string }
  /** The click on "Spotted" with a target or a place on the ground under the crosshair (game coordinates); root: what it was, 0 the
   *  ground. A radio event of the same player comes with it */
  | { t: number; k: 'spot'; player: number; root: number; x: number; z: number }
  /** What a player said with the radio menu: radio.ts has the messages */
  | { t: number; k: 'radio'; player: number; say: string }
  /** Hit points are absolute; amount is the damage taken. root is the victim's vehicle */
  | { t: number; k: 'damage'; victim: number; root: number; attacker: number; weapon: string; projectile: string; amount: number; hp: number; max: number }
  /** A tracked projectile's flight ended; hit: it damaged something. root: what it damaged first, 0 none */
  | { t: number; k: 'impact'; id: number; template: string; owner: number; hit: boolean; root: number; p: number[] }
  | { t: number; k: 'destroyed'; root: number; template: string; attacker: number; p: number[] }
  | { t: number; k: 'score'; player: number; score: number; kills: number; deaths: number }
  /** The map builder's objects: all of them when the recording begins, then what changes. One that is moved is in both, with
   *  its id; p is [x, height, z], r [yaw, pitch, roll] */
  | { t: number; k: 'build'; removed: number[]; added: { id: number; template: string; p: number[]; r: number[] }[] }
  /** A bookmark set with .demo mark or in the web UI while recording */
  | { t: number; k: 'mark'; label: string }

/** Consecutive samples of one thing: sample i is at ticks[i], ascending. A gap of more than 4 ticks is an absence */
export interface Track {
  ticks: Int32Array
}

export interface VehicleTrack extends Track {
  /** The root networkable id: ReplayEvent.root and PlayerTrack.root refer to it. Reused by the game after a respawn */
  id: number
  template: string
  /** 3 per sample */
  pos: Float32Array
  rot: Float32Array
  /** 0..1 */
  health: Float32Array
  team: Uint8Array
}

export interface PlayerTrack extends Track {
  id: number
  team: Uint8Array
  /** 0 dead, 1 alive, 2 man down */
  life: Uint8Array
  /** bit 0 seated in a vehicle, 1 commander, 2 squad leader */
  flags: Uint8Array
  /** The vehicle's id when seated, else the soldier's, 0 none */
  root: Int32Array
  /** 0 pilot, 1 gunner in an attack helicopter; 255 on foot or dead */
  seat: Uint8Array
  /** Camera view mode: 1 inside, 2 nose, 3 chase, 4 front chase, 5 fly-by, 6 trace, 7 extern trace, 0 none, 255 dead */
  view: Uint8Array
  /** Lag compensation, ms */
  lag: Uint16Array
  ping: Uint16Array
  /** Only meaningful on foot: a seated player is where their vehicle is */
  pos: Float32Array
  rot: Float32Array
}

/** A living player's camera and active weapon. In a vehicle both are in its frame (x right, y up, z forward), so they
 *  stay smooth when composed with the vehicle's interpolated pose; relative tells which */
export interface AimTrack extends Track {
  player: number
  /** 1: relative to the player's root at that tick, 0: world */
  relative: Uint8Array
  /** bit 0 the camera is set, bit 1 the weapon is set */
  flags: Uint8Array
  camPos: Float32Array
  camRot: Float32Array
  weaponPos: Float32Array
  weaponRot: Float32Array
}

/** One flight of one TV missile or rocket (ids are reused, a flight is not) */
export interface ProjectileTrack extends Track {
  id: number
  template: string
  owner: number
  pos: Float32Array
  rot: Float32Array
}

/** Where a gunner aimed their TV missiles, a sample per message of their game: it sends them while they hold fire, and a
 *  tick can have several. The tick is the server's when it came; what the gunner saw then was older by their lag */
export interface TvAimTrack extends Track {
  player: number
  /** The gunner's camera, world */
  eye: Float32Array
  /** From there to the point under the crosshair, world, unit length */
  dir: Float32Array
  /** How far away that point was, metres */
  distance: Float32Array
}

/** Every launch the server made, bullets included: one entry per shooter, weapon and tick */
export interface ShotTrack {
  ticks: Int32Array
  shooter: Int16Array
  root: Int32Array
  /** Indices into Replay.strings */
  weapon: Uint16Array
  projectile: Uint16Array
  rounds: Uint8Array
  /** World, metres */
  origin: Float32Array
  /** World, metres a second */
  velocity: Float32Array
}

/** What the server tested a TV missile against, tick by tick: a target where it was ("red") and where lag
 *  compensation rewound it to ("blue"). Entry k is what the missile's step from tick firstTick + k to the next one is tested
 *  against, so on screen it belongs to the missile and the red pose (the target's VehicleTrack) at firstTick + k + 1:
 *  with no lag the two are then the same. viewer/scene.ts's missile replay times it this way too */
export interface MissileTrace {
  /** The projectile's networkable id; its ProjectileTrack overlaps firstTick */
  id: number
  template: string
  shooter: number
  firstTick: number
  /** Number of consecutive ticks */
  length: number
  pos: Float32Array
  /** The shooter's lag compensation, ms */
  lag: Uint16Array
  targets: { root: number; template: string; testedPos: Float32Array; testedRot: Float32Array }[]
  /** 'cut': the trace ended early */
  outcome: 'hit' | 'terrain' | 'miss' | 'cut'
  collisions: {
    tick: number
    /** What it hit: 'object' or 'terrain' */
    kind: 'object' | 'terrain'
    root: number
    rootTemplate: string
    part: string
    player: number
    rewound: boolean
    p: number[]
    n: number[]
  }[]
}

export interface Replay {
  head: ReplayHead
  /** null when the recording is still running or was cut off; players and rounds then come from the events */
  foot: ReplayFoot | null
  startTick: number
  endTick: number
  players: ReplayPlayer[]
  rounds: ReplayRound[]
  events: ReplayEvent[]
  strings: string[]
  vehicles: VehicleTrack[]
  playerTracks: PlayerTrack[]
  aims: AimTrack[]
  projectiles: ProjectileTrack[]
  tvAims: TvAimTrack[]
  shots: ShotTrack
  missiles: MissileTrace[]
}

/** One replay in the list: GET /api/replays */
export interface ReplaySummary {
  id: string
  serverId: string
  serverName: string
  map: string
  mode: string
  startedAt: string
  /** null while it records */
  endedAt: string | null
  durationSeconds: number
  sizeBytes: number
  trigger: 'match' | 'manual'
  matchId: string | null
  players: ReplayPlayer[]
  rounds: ReplayRound[]
}
