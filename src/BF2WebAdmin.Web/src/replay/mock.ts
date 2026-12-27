import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import { rotToQuaternion, vecToWorld } from '../viewer/coords.ts'
import type { AimTrack, MissileTrace, PlayerTrack, ProjectileTrack, Replay, ReplayEvent, ReplayPlayer, ReplayRound, ReplaySummary, VehicleTrack } from './types.ts'

// A made-up 2v2 match for development without a server or a recording: four bots circle and shoot at each other over
// dalian_2_v_2 for five rounds. Only the dev server loads it (api.ts, import.meta.env.DEV).

const SEA = 141.4
const PLAYERS = [
  { name: 'WA Falcon', team: 2, seat: 0, country: 'SE' },
  { name: 'WA Viper', team: 2, seat: 1, country: 'DK' },
  { name: 'PRE Dragon', team: 1, seat: 0, country: 'NL' },
  { name: 'PRE Mantis', team: 1, seat: 1, country: 'DE' },
]
const TEMPLATES = ['ahe_ah1z', 'ahe_z10']
const GUNS = ['AHE_AH1Z_Gun', 'ahe_z10_Gun']
const LAUNCHERS = ['AHE_AH1Z_CoGunner_HellfireLauncherTV', 'ahe_z10_HJ8Launcher_TV']
const ROCKETS = ['AHE_AH1Z_HydraLauncher', 'ahe_z10_S8Launcher']

function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

class Column {
  readonly values: number[] = []
  push(...v: number[]) {
    this.values.push(...v)
  }
  f32 = () => Float32Array.from(this.values)
  i32 = () => Int32Array.from(this.values)
  u8 = () => Uint8Array.from(this.values)
  u16 = () => Uint16Array.from(this.values)
}

const _e = new Euler(0, 0, 0, 'YXZ')
/** The inverse of rotToQuaternion: [yaw, pitch, roll] in degrees */
function quaternionToRot(q: Quaternion) {
  _e.setFromQuaternion(q, 'YXZ')
  return [-MathUtils.radToDeg(_e.y), -MathUtils.radToDeg(_e.x), MathUtils.radToDeg(_e.z)]
}
const lookRotation = (direction: Vector3) => new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(new Vector3(), direction, new Vector3(0, 1, 0)))
const toBf2 = (v: Vector3) => [v.x, v.y, -v.z]

export const MOCK_ID = 'mock'

export function createMockReplay(roundCount = 5, seed = 7): Replay {
  const rnd = random(seed)
  const start = 100_000
  const strings = [...GUNS, ...LAUNCHERS, ...ROCKETS, 'heli_20mm', 'agm114_hellfire_tv', 'hydra_70mm']
  const events: ReplayEvent[] = []
  const rounds: ReplayRound[] = []
  const vehicles: VehicleTrack[] = []
  const projectiles: ProjectileTrack[] = []
  const missiles: MissileTrace[] = []
  const shots = { ticks: new Column(), shooter: new Column(), root: new Column(), weapon: new Column(), projectile: new Column(), rounds: new Column(), origin: new Column(), velocity: new Column() }
  const states = PLAYERS.map(() => ({ ticks: new Column(), life: new Column(), flags: new Column(), root: new Column(), seat: new Column(), view: new Column(), lag: new Column(), ping: new Column(), pos: new Column(), rot: new Column(), team: new Column() }))
  const aims = PLAYERS.map(() => ({ ticks: new Column(), relative: new Column(), flags: new Column(), camPos: new Column(), camRot: new Column(), weaponPos: new Column(), weaponRot: new Column() }))
  const kills = [0, 0, 0, 0]
  const deaths = [0, 0, 0, 0]

  let tick = start
  let nextProjectile = 5000
  const pings = [32, 48, 61, 27]

  for (let r = 0; r < roundCount; r++) {
    const warm = 9 * 30
    const roundStart = tick + warm
    const length = Math.round((38 + rnd() * 35) * 30)
    const roundEnd = roundStart + length
    const respawn = roundEnd + 5 * 30
    const winner = r % 5 === 3 ? 2 : rnd() < 0.55 ? 2 : 1
    const winnerSide = winner === 2 ? 0 : 1
    const loserSide = 1 - winnerSide
    const roots = [1000 + r * 10, 1005 + r * 10]
    const phase = rnd() * 6.28
    const turn = rnd() < 0.5 ? 1 : -1
    const wobble = [rnd() * 6, rnd() * 6]
    const count = respawn - tick

    // The flight paths first: two helicopters circling each other
    const paths = [0, 1].map((side) =>
      Array.from({ length: count + 40 }, (_, i) => {
        const t = (i - warm) / 30
        const base = new Vector3(side === 0 ? -430 : 430, SEA + 22, side === 0 ? 60 : -40)
        const a = phase + side * Math.PI + turn * 0.17 * t + 0.25 * Math.sin(t * 0.31 + wobble[side])
        const radius = 165 + 55 * Math.sin(t * 0.23 + wobble[side]) + 18 * Math.sin(t * 0.71 + side)
        const orbit = new Vector3(Math.cos(a) * radius, SEA + 62 + 26 * Math.sin(t * 0.37 + wobble[side]) + 8 * Math.sin(t * 0.9), Math.sin(a) * radius)
        const u = Math.min(Math.max((t + 5) / 13, 0), 1)
        return base.lerp(orbit, u * u * (3 - 2 * u))
      }),
    )
    const rotations = [0, 1].map((side) =>
      paths[side].map((p, i) => {
        const n = paths[side]
        const ahead = n[Math.min(i + 12, n.length - 1)]
        const behind = n[Math.max(i - 12, 0)]
        const v = ahead.clone().sub(behind).divideScalar(0.8)
        const acceleration = ahead.clone().add(behind).addScaledVector(p, -2).divideScalar(0.16)
        const enemy = paths[1 - side][Math.min(i, n.length - 1)].clone().sub(p)
        const t = (i - warm) / 30
        const attack = MathUtils.smoothstep(Math.sin(t * 0.5 + side * 2), -0.2, 0.6) * MathUtils.smoothstep(t, 2, 8)
        const heading = v.clone().setY(0).normalize().lerp(enemy.setY(0).normalize(), attack * 0.85 + 0.05).normalize()
        const yaw = MathUtils.radToDeg(Math.atan2(heading.x, -heading.z))
        const right = new Vector3(-heading.z, 0, heading.x)
        const pitch = MathUtils.clamp(v.dot(heading) * 0.35 + acceleration.dot(heading) * 1.2, -18, 24)
        const roll = MathUtils.clamp(-(acceleration.dot(right) * 2.6 + v.dot(right) * 0.4), -40, 40)
        return [yaw, pitch, roll]
      }),
    )
    const quaternions = rotations.map((side) => side.map((x) => rotToQuaternion(x)))

    const round: ReplayRound = {
      id: `mock-${r}`, number: r + 1, startTick: roundStart, endTick: roundEnd, winner,
      players: PLAYERS.map((p, id) => ({ id, name: p.name, hash: `hash${id}`, team: p.team, seat: p.seat, vehicle: TEMPLATES[p.team === 2 ? 0 : 1] })),
    }
    rounds.push(round)
    events.push({ t: roundStart, k: 'roundStart', round: { ...round, endTick: null, winner: 0 } })
    PLAYERS.forEach((_, player) => events.push({ t: tick + 5, k: 'spawn', player, p: toBf2(paths[player >> 1][0]) }))
    if (r === 0) events.push({ t: roundStart - 60, k: 'chat', player: 0, name: PLAYERS[0].name, channel: 'Global', text: 'glhf' }, { t: roundStart - 20, k: 'chat', player: 3, name: PLAYERS[3].name, channel: 'Global', text: 'gl' })

    // The radio menu: each spots the enemy once, and their mate answers
    PLAYERS.forEach((p, player) => {
      const t = roundStart + 60 + player * 40
      const [x, , z] = toBf2(paths[1 - (player >> 1)][t - tick] ?? new Vector3())
      events.push({ t, k: 'spot', player, root: roots[1 - (player >> 1)], x, z }, { t: t + 1, k: 'radio', player, say: 'spotted' }, { t: t + 35, k: 'radio', player: player ^ 1, say: p.seat ? 'roger' : 'thanks' })
    })

    const health = [1, 1]
    const tracks = [0, 1].map(() => ({ ticks: new Column(), pos: new Column(), rot: new Column(), health: new Column(), team: new Column() }))
    const pending: { t: number; victimSide: number; amount: number; attacker: number; weapon: string; projectile: string }[] = []
    const inFlight: { side: number; from: number; to: number; pos: Vector3[]; rot: Quaternion[] }[] = []

    // TV missiles: misses, then the winner's hit at the round's end
    const launchTv = (side: number, at: number, hit: boolean) => {
      const i0 = at - tick
      const target = paths[1 - side]
      const lag = pings[side * 2 + 1] + 40
      const lagTicks = lag / (1000 / 30)
      let position = paths[side][i0].clone().add(new Vector3(0.9, -0.6, -3).applyQuaternion(quaternions[side][i0]))
      const enemyAt = (i: number) => target[Math.min(Math.max(Math.round(i), 0), target.length - 1)]
      let direction = new Vector3(0, 0, -1).applyQuaternion(quaternions[side][i0]).lerp(enemyAt(i0).clone().sub(position).normalize(), 0.75).normalize()
      const error = hit ? new Vector3() : new Vector3(rnd() - 0.5, rnd() - 0.4, rnd() - 0.5).normalize().multiplyScalar(4 + rnd() * 14)
      const pos: Vector3[] = []
      const rot: Quaternion[] = []
      const tested: number[] = []
      const testedRot: number[] = []
      let collision: MissileTrace['collisions'][number] | null = null
      const most = hit ? 200 : 165
      for (let k = 0; k < most && i0 + k < target.length; k++) {
        const rewound = enemyAt(i0 + k - lagTicks)
        // What the step from this tick to the next is tested against: the target a tick later, rewound (types.ts, MissileTrace)
        const entry = (step: number) => {
          tested.push(...toBf2(enemyAt(i0 + step + 1 - lagTicks)))
          testedRot.push(...rotations[1 - side][Math.min(Math.max(Math.round(i0 + step + 1 - lagTicks), 0), target.length - 1)])
        }
        const age = k / 30
        const speed = Math.min(28 + age * 62, 98)
        const aim = rewound.clone().add(error).sub(position).normalize()
        const distance = position.distanceTo(rewound)
        if (hit || distance > 30) {
          const angle = direction.angleTo(aim)
          if (angle > 1e-4) direction.lerp(aim, Math.min(((hit ? 2.4 : 1.6) / 30) / angle, 1)).normalize()
        }
        pos.push(position.clone())
        rot.push(lookRotation(direction))
        entry(k)
        if (hit && distance < 3.2) {
          collision = {
            tick: at + k - 1, kind: 'object', root: roots[1 - side], rootTemplate: TEMPLATES[1 - side], part: TEMPLATES[1 - side], player: -1, rewound: true,
            p: toBf2(position), n: [0, 1, 0],
          }
          break
        }
        position = position.clone().addScaledVector(direction, speed / 30)
        if (position.y < SEA) {
          collision = { tick: at + k, kind: 'terrain', root: 0, rootTemplate: '', part: '', player: -1, rewound: false, p: toBf2(position), n: [0, 1, 0] }
          pos.push(position.clone())
          rot.push(lookRotation(direction))
          entry(k + 1)
          break
        }
      }
      const id = nextProjectile++
      const shooter = side * 2 + 1
      const last = at + pos.length - 1
      projectiles.push({
        id, template: 'agm114_hellfire_tv', owner: shooter, ticks: Int32Array.from(pos, (_, k) => at + k),
        pos: Float32Array.from(pos.flatMap(toBf2)), rot: Float32Array.from(rot.flatMap(quaternionToRot)),
      })
      missiles.push({
        id, template: 'agm114_hellfire_tv', shooter, firstTick: at, length: pos.length, pos: Float32Array.from(pos.flatMap(toBf2)),
        lag: Uint16Array.from(pos, () => lag), targets: [{ root: roots[1 - side], template: TEMPLATES[1 - side], testedPos: Float32Array.from(tested), testedRot: Float32Array.from(testedRot) }],
        outcome: hit ? 'hit' : collision ? 'terrain' : 'miss', collisions: collision ? [collision] : [],
      })
      events.push({ t: last, k: 'impact', id, template: 'agm114_hellfire_tv', owner: shooter, hit, root: hit ? roots[1 - side] : 0, p: toBf2(pos.at(-1)!) })
      fire(at, shooter, roots[side], 2 + side, 7, 1, pos[0], direction.clone().multiplyScalar(30))
      inFlight.push({ side, from: at, to: last, pos, rot })
      return last
    }
    const fire = (at: number, shooter: number, root: number, weapon: number, projectile: number, n: number, origin: Vector3, velocity: Vector3) => {
      shots.ticks.push(at)
      shots.shooter.push(shooter)
      shots.root.push(root)
      shots.weapon.push(weapon)
      shots.projectile.push(projectile)
      shots.rounds.push(n)
      shots.origin.push(...toBf2(origin))
      shots.velocity.push(...toBf2(velocity))
    }

    let killTick = roundEnd - 30
    {
      // The last launch: about 3.5 s before the end
      killTick = launchTv(winnerSide, roundEnd - 105, true)
    }
    for (let at = roundStart + 9 * 30 + Math.round(rnd() * 60), side = Math.round(rnd()); at < roundEnd - 260; at += Math.round((4.4 + rnd() * 4) * 30), side = 1 - side) launchTv(side, at, false)

    // Guns and rockets
    for (const side of [0, 1]) {
      for (let at = roundStart + 200 + Math.round(rnd() * 90); at < killTick - 60; at += Math.round((3 + rnd() * 6) * 30)) {
        const burst = 14 + Math.round(rnd() * 20)
        for (let k = 0; k < burst; k += 2) {
          const i = at + k - tick
          const from = paths[side][i].clone().add(new Vector3(0, -1.5, -5).applyQuaternion(quaternions[side][i]))
          const lead = paths[1 - side][Math.min(i + 6, paths[0].length - 1)].clone().add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(9))
          fire(at + k, side * 2 + 1, roots[side], side, 6, 1, from, lead.sub(from).normalize().multiplyScalar(850))
        }
        if (rnd() < 0.45) pending.push({ t: at + 12, victimSide: 1 - side, amount: 22 + Math.round(rnd() * 60), attacker: side * 2 + 1, weapon: GUNS[side], projectile: 'heli_20mm' })
      }
      for (let at = roundStart + 330 + Math.round(rnd() * 200); at < killTick - 120; at += Math.round((9 + rnd() * 8) * 30)) {
        for (let k = 0; k < 4; k++) {
          const i = at + k * 6 - tick
          const q = quaternions[side][i]
          const from = paths[side][i].clone().add(new Vector3(k % 2 ? 1.8 : -1.8, -0.8, -1).applyQuaternion(q))
          const velocity = paths[1 - side][Math.min(i + 20, paths[0].length - 1)].clone().add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(22)).sub(from).normalize().multiplyScalar(190)
          fire(at + k * 6, side * 2, roots[side], 4 + side, 8, 1, from, velocity)
          const flight: Vector3[] = []
          const p = from.clone()
          for (let f = 0; f < 75 && p.y > SEA; f++) {
            flight.push(p.clone())
            p.addScaledVector(velocity, 1 / 30)
            velocity.y -= 1.5 / 30
          }
          const id = nextProjectile++
          projectiles.push({
            id, template: 'hydra_70mm', owner: side * 2, ticks: Int32Array.from(flight, (_, f) => at + k * 6 + f), pos: Float32Array.from(flight.flatMap(toBf2)),
            rot: Float32Array.from(flight.flatMap(() => quaternionToRot(lookRotation(velocity)))),
          })
        }
      }
    }
    pending.sort((a, b) => a.t - b.t)
    const hits = [0, 0]
    for (const d of pending) {
      hits[d.victimSide] = Math.min(hits[d.victimSide] + d.amount, 780)
      events.push({ t: d.t, k: 'damage', victim: d.victimSide * 2, root: roots[d.victimSide], attacker: d.attacker, weapon: d.weapon, projectile: d.projectile, amount: d.amount, hp: 1000 - hits[d.victimSide], max: 1000 })
    }
    hits.fill(0)
    events.push({ t: killTick, k: 'damage', victim: loserSide * 2, root: roots[loserSide], attacker: winnerSide * 2 + 1, weapon: LAUNCHERS[winnerSide], projectile: 'agm114_hellfire_tv', amount: 900, hp: 0, max: 1000 })
    for (const seat of [0, 1]) {
      const victim = loserSide * 2 + seat
      const attacker = winnerSide * 2 + 1
      events.push({
        t: killTick + 1, k: 'kill', victim, attacker, weapon: LAUNCHERS[winnerSide], kind: 0, vp: toBf2(paths[loserSide][killTick - tick]), ap: toBf2(paths[winnerSide][killTick - tick]), vehicle: TEMPLATES[winnerSide],
      })
      events.push({ t: killTick + 1, k: 'death', player: victim, p: toBf2(paths[loserSide][killTick - tick]) })
      kills[attacker]++
      deaths[victim]++
      events.push({ t: killTick + 1, k: 'score', player: attacker, score: kills[attacker] * 2, kills: kills[attacker], deaths: deaths[attacker] })
    }
    events.push({ t: killTick + 1, k: 'destroyed', root: roots[loserSide], template: TEMPLATES[loserSide], attacker: winnerSide * 2 + 1, p: toBf2(paths[loserSide][killTick - tick]) })
    events.push({ t: roundEnd, k: 'roundEnd', round })
    if (r === 1) events.push({ t: roundEnd - 200, k: 'mark', label: 'Great dodge' })
    if (r === 2) events.push({ t: roundEnd + 40, k: 'chat', player: loserSide * 2 + 1, name: PLAYERS[loserSide * 2 + 1].name, channel: 'Global', text: 'nice shot, did not see that one coming' })

    for (let i = 0; i < count; i++) {
      const t = tick + i
      for (const side of [0, 1]) {
        const dead = side === loserSide && t > killTick
        for (const d of pending) if (d.t === t && d.victimSide === side) health[side] = Math.max(health[side] - d.amount / 1000, 0.2)
        const track = tracks[side]
        const fallen = dead ? (t - killTick) / 30 : 0
        const q = quaternions[side][i]
        const p = dead ? paths[side][killTick - tick].clone().add(new Vector3(10 * fallen, -4.9 * fallen * fallen, 0)) : paths[side][i]
        if (!dead || (fallen < 1.6 && p.y > SEA)) {
          track.ticks.push(t)
          track.pos.push(...toBf2(p))
          track.rot.push(rotations[side][i][0] + fallen * 140, rotations[side][i][1] + fallen * 12, rotations[side][i][2])
          track.health.push(dead ? 0 : health[side])
          track.team.push(side === 0 ? 2 : 1)
        }
        for (const seat of [0, 1]) {
          const id = side * 2 + seat
          const s = states[id]
          s.ticks.push(t)
          s.team.push(side === 0 ? 2 : 1)
          s.life.push(dead ? 0 : 1)
          s.flags.push(dead ? 0 : 1)
          s.root.push(dead ? 0 : roots[side])
          s.seat.push(dead ? 255 : seat)
          s.view.push(dead ? 255 : seat === 0 && r % 2 ? 3 : 1)
          s.lag.push(pings[id] + 40)
          s.ping.push(pings[id] + Math.round(4 * Math.sin(t / 200)))
          s.pos.push(...toBf2(p))
          s.rot.push(...rotations[side][i])
          if (dead) continue
          const a = aims[id]
          a.ticks.push(t)
          a.flags.push(3)
          const toEnemy = paths[1 - side][i].clone().sub(p).normalize()
          const flight = seat === 1 ? inFlight.find((m) => m.side === side && t >= m.from + 2 && t <= m.to) : undefined
          const relativeLook = quaternionToRot(q.clone().invert().multiply(lookRotation(toEnemy)))
          a.weaponPos.push(0, -1.4, 4.2)
          a.weaponRot.push(relativeLook[0], relativeLook[1], 0)
          if (flight) {
            // On the missile, in the helicopter's frame like everything of a seated player
            a.relative.push(1)
            const k = t - flight.from
            const eye = flight.pos[k].clone().add(new Vector3(0, 0, -1).applyQuaternion(flight.rot[k]))
            const toHeli = q.clone().invert()
            a.camPos.push(...toBf2(eye.sub(p).applyQuaternion(toHeli)))
            a.camRot.push(...quaternionToRot(toHeli.multiply(flight.rot[k])))
          } else {
            a.relative.push(1)
            if (seat === 0) {
              a.camPos.push(0, 1.05, 2.9)
              a.camRot.push(0, 0, 0)
            } else {
              const loaded = inFlight.some((m) => m.side === side && t > m.from - 90 && t <= m.from + 2)
              a.camPos.push(loaded ? 1.1 : 0, loaded ? -0.3 : 0.35, 4.6)
              a.camRot.push(relativeLook[0], relativeLook[1], 0)
            }
          }
        }
      }
    }
    tracks.forEach((t, side) => vehicles.push({ id: roots[side], template: TEMPLATES[side], ticks: t.ticks.i32(), pos: t.pos.f32(), rot: t.rot.f32(), health: t.health.f32(), team: t.team.u8() }))
    tick = respawn
  }

  const end = tick - 1
  const order = Array.from(shots.ticks.values.keys()).sort((a, b) => shots.ticks.values[a] - shots.ticks.values[b])
  const pick = (c: Column, n = 1) => order.flatMap((i) => c.values.slice(i * n, i * n + n))
  const players: ReplayPlayer[] = PLAYERS.map((p, id) => ({ id, name: p.name, hash: `hash${id}`, country: p.country, bot: false, from: start, to: end }))
  events.sort((a, b) => a.t - b.t)
  projectiles.sort((a, b) => a.ticks[0] - b.ticks[0])
  missiles.sort((a, b) => a.firstTick - b.firstTick)
  return {
    head: {
      id: MOCK_ID, serverId: '127.0.0.1:16567', serverName: 'Mock 2v2 server', map: 'dalian_2_v_2', mode: 'gpm_cq', startedAt: '2026-12-25T04:00:00Z', startTick: start,
      trigger: 'match', matchId: 'mock-match', team1: 'PRE', team2: 'WA',
    },
    foot: { endTick: end, players, rounds },
    startTick: start, endTick: end, players, rounds, events, strings, vehicles,
    playerTracks: states.map((s, id): PlayerTrack => ({
      id, ticks: s.ticks.i32(), team: s.team.u8(), life: s.life.u8(), flags: s.flags.u8(), root: s.root.i32(), seat: s.seat.u8(), view: s.view.u8(), lag: s.lag.u16(), ping: s.ping.u16(), pos: s.pos.f32(), rot: s.rot.f32(),
    })),
    aims: aims.map((a, player): AimTrack => ({
      player, ticks: a.ticks.i32(), relative: a.relative.u8(), flags: a.flags.u8(), camPos: a.camPos.f32(), camRot: a.camRot.f32(), weaponPos: a.weaponPos.f32(), weaponRot: a.weaponRot.f32(),
    })),
    projectiles,
    tvAims: [],
    shots: {
      ticks: Int32Array.from(pick(shots.ticks)), shooter: Int16Array.from(pick(shots.shooter)), root: Int32Array.from(pick(shots.root)), weapon: Uint16Array.from(pick(shots.weapon)),
      projectile: Uint16Array.from(pick(shots.projectile)), rounds: Uint8Array.from(pick(shots.rounds)), origin: Float32Array.from(pick(shots.origin, 3)), velocity: Float32Array.from(pick(shots.velocity, 3)),
    },
    missiles,
  }
}

export function mockSummaries(): ReplaySummary[] {
  const replay = createMockReplay()
  const base = { serverId: replay.head.serverId, serverName: replay.head.serverName, map: replay.head.map, mode: replay.head.mode, trigger: replay.head.trigger, matchId: replay.head.matchId, players: replay.players }
  return [
    { ...base, id: 'mock-live', startedAt: new Date(Date.now() - 4 * 60_000).toISOString(), endedAt: null, durationSeconds: 240, sizeBytes: 1_100_000, rounds: replay.rounds.slice(0, 2) },
    { ...base, id: MOCK_ID, startedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), endedAt: new Date(Date.now() - 3 * 3600_000 + 360_000).toISOString(), durationSeconds: (replay.endTick - replay.startTick) / 30, sizeBytes: 2_840_000, rounds: replay.rounds },
    { ...base, id: 'mock-2', trigger: 'manual', startedAt: new Date(Date.now() - 2 * 86400_000).toISOString(), endedAt: new Date(Date.now() - 2 * 86400_000 + 200_000).toISOString(), durationSeconds: 200, sizeBytes: 1_350_000, rounds: replay.rounds.slice(0, 3) },
  ]
}

// Used by the tests: the world position of a BF2 vector
export const mockWorld = (p: number[]) => vecToWorld(p)
