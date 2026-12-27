import { ReplayFormatError } from './format-error.ts'
import type { MissileTrace, ReplayEvent, ReplayFoot, ReplayHead, ReplayPlayer, ReplayRound, ReplayRoundPlayer } from './types.ts'

// The JSON parts of a replay file, checked value by value when they are read: what the player draws later has the types
// that types.ts promises, and a damaged or made-up file says so at once. A text that is missing is empty; an event of a
// kind this player does not know is left out.

type Fields = Record<string, unknown>
export type TraceEvent = { t: number; k: 'trace'; outcome: MissileTrace['outcome']; collisions: MissileTrace['collisions'] }

const damaged = (): never => {
  throw new ReplayFormatError('This replay is damaged')
}
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : damaged())
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : damaged())
const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : damaged())
const text = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : damaged())
const orNull = <T>(v: unknown, read: (v: unknown) => T) => (v === null || v === undefined ? null : read(v))
const flag = (v: unknown): boolean => (v === undefined || v === null ? false : typeof v === 'boolean' ? v : damaged())
/** A position, or none */
const point = (v: unknown): number[] => {
  const p = orNull(v, list)?.map(number) ?? []
  return p.length === 0 || p.length === 3 ? p : damaged()
}

export function readHead(v: unknown): ReplayHead {
  const o = fields(v)
  const scale = orNull(o.scale, fields)
  const unit = (x: unknown) => (number(x) > 0 ? (x as number) : damaged())
  return {
    id: text(o.id), serverId: text(o.serverId), serverName: text(o.serverName), map: text(o.map), mode: text(o.mode), startedAt: text(o.startedAt), startTick: number(o.startTick),
    trigger: o.trigger === 'manual' ? 'manual' : 'match', matchId: orNull(o.matchId, text), team1: text(o.team1), team2: text(o.team2),
    ...(scale && { scale: { position: unit(scale.position), rotation: unit(scale.rotation), health: unit(scale.health), velocity: unit(scale.velocity), distance: unit(scale.distance) } }),
  }
}

function readPlayer(v: unknown): ReplayPlayer {
  const o = fields(v)
  return { id: number(o.id), name: text(o.name), hash: text(o.hash), country: orNull(o.country, text), bot: flag(o.bot), from: number(o.from), to: number(o.to) }
}

function readRound(v: unknown): ReplayRound {
  const o = fields(v)
  return {
    id: text(o.id), number: number(o.number), startTick: number(o.startTick), endTick: orNull(o.endTick, number), winner: number(o.winner),
    players: list(o.players).map((p): ReplayRoundPlayer => {
      const x = fields(p)
      return { id: number(x.id), name: text(x.name), hash: text(x.hash), team: number(x.team), seat: number(x.seat), vehicle: text(x.vehicle) }
    }),
  }
}

export function readFoot(v: unknown): ReplayFoot {
  const o = fields(v)
  return { endTick: number(o.endTick), players: list(o.players).map(readPlayer), rounds: list(o.rounds).map(readRound) }
}

export function readEvents(v: unknown): (ReplayEvent | TraceEvent)[] {
  return list(v).flatMap((x) => readEvent(fields(x)) ?? [])
}

function readEvent(o: Fields): ReplayEvent | TraceEvent | null {
  const t = number(o.t)
  switch (o.k) {
    case 'roundStart':
    case 'roundEnd':
      return { t, k: o.k, round: readRound(o.round) }
    case 'join':
    case 'leave':
      return { t, k: o.k, player: readPlayer(o.player) }
    case 'kill':
      return { t, k: 'kill', victim: number(o.victim), attacker: number(o.attacker), weapon: text(o.weapon), kind: number(o.kind), vp: point(o.vp), ap: point(o.ap), vehicle: text(o.vehicle) }
    case 'death':
    case 'spawn':
      return { t, k: o.k, player: number(o.player), p: point(o.p) }
    case 'chat':
      return { t, k: 'chat', player: number(o.player), name: text(o.name), channel: text(o.channel), text: text(o.text) }
    case 'spot':
      return { t, k: 'spot', player: number(o.player), root: number(o.root), x: number(o.x), z: number(o.z) }
    case 'radio':
      return { t, k: 'radio', player: number(o.player), say: text(o.say) }
    case 'damage':
      return {
        t, k: 'damage', victim: number(o.victim), root: number(o.root), attacker: number(o.attacker), weapon: text(o.weapon), projectile: text(o.projectile), amount: number(o.amount),
        hp: number(o.hp), max: number(o.max),
      }
    case 'impact':
      return { t, k: 'impact', id: number(o.id), template: text(o.template), owner: number(o.owner), hit: flag(o.hit), root: number(o.root), p: point(o.p) }
    case 'destroyed':
      return { t, k: 'destroyed', root: number(o.root), template: text(o.template), attacker: number(o.attacker), p: point(o.p) }
    case 'score':
      return { t, k: 'score', player: number(o.player), score: number(o.score), kills: number(o.kills), deaths: number(o.deaths) }
    case 'build':
      return {
        t, k: 'build', removed: list(o.removed ?? []).map(number),
        added: list(o.added ?? []).map((a) => {
          const x = fields(a)
          return { id: number(x.id), template: text(x.template), p: needed(point(x.p)), r: needed(point(x.r)) }
        }),
      }
    case 'mark':
      return { t, k: 'mark', label: text(o.label) }
    case 'trace':
      return {
        t, k: 'trace', outcome: o.outcome === 'hit' || o.outcome === 'terrain' || o.outcome === 'cut' ? o.outcome : 'miss',
        collisions: list(o.collisions ?? []).map((c) => {
          const x = fields(c)
          return {
            tick: number(x.tick), kind: x.kind === 'terrain' ? 'terrain' : 'object', root: number(x.root), rootTemplate: text(x.rootTemplate), part: text(x.part), player: number(x.player),
            rewound: flag(x.rewound), p: needed(point(x.p)), n: point(x.n),
          }
        }),
      }
    default:
      return null
  }
}

const needed = (p: number[]) => (p.length ? p : damaged())
