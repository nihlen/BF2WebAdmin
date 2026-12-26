import { Matrix4, Vector3 } from 'three'
import { rotToQuaternion, vecToWorld } from '../viewer/coords.ts'
import type { Replay } from './types.ts'

// The map builder's objects in a recording (docs/replays.md, "The map builder's objects"): what stood on the map when it
// began, and what was added and removed since.

export interface BuiltObject {
  template: string
  /** BF2 [x, height, z] in metres */
  position: number[]
  /** [yaw, pitch, roll] in degrees */
  rotation: number[]
  /** The ticks it stood there: from `from` until just before `to` */
  from: number
  to: number
}

/** Every object that ever stood on the map; one that was moved is there once per place */
export function builtObjects(replay: Pick<Replay, 'events'>): BuiltObject[] {
  const all: BuiltObject[] = []
  const standing = new Map<number, BuiltObject>()
  for (const e of replay.events) {
    if (e.k !== 'build') continue
    for (const id of [...e.removed, ...e.added.map((o) => o.id)]) {
      const gone = standing.get(id)
      if (gone) gone.to = e.t
      standing.delete(id)
    }
    for (const o of e.added) {
      const object = { template: o.template.toLowerCase(), position: o.p, rotation: o.r, from: e.t, to: Infinity }
      standing.set(o.id, object)
      all.push(object)
    }
  }
  return all.filter((o) => o.to > o.from)
}

export const standsAt = (o: BuiltObject, tick: number) => tick >= o.from && tick < o.to

const ONE = new Vector3(1, 1, 1)

/** Where it stands in the scene. A template's model has its own frame mirrored like the world's: BF2 (x, h, z) is (x, h, -z) */
export const builtMatrix = (o: BuiltObject, out = new Matrix4()) => out.compose(vecToWorld(o.position), rotToQuaternion(o.rotation), ONE)
