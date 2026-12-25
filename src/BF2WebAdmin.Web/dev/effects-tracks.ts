import type { ProjectileTrack, Replay, ReplayEvent, VehicleTrack } from '../src/replay/types'

/** Two crews fighting for 40 seconds: guns, rockets, TV missiles, damage and a helicopter shot down. BF2 coordinates */
export function syntheticReplay(heightAt: (x: number, z: number) => number, sea: number): Replay {
  const T0 = 1000
  const N = 1200
  const strings: string[] = []
  const str = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1)
  const events: ReplayEvent[] = []
  const projectiles: ProjectileTrack[] = []
  const shots: { t: number; shooter: number; root: number; weapon: number; projectile: number; rounds: number; o: number[]; v: number[] }[] = []
  const ground = (x: number, z: number) => Math.max(sea, heightAt(x, -z))

  // Above the highest of the ground around the middle
  let base = sea
  for (let a = 0; a < 6.3; a += 0.3) for (const r of [0, 40, 70, 100]) base = Math.max(base, ground(Math.cos(a) * r, Math.sin(a) * r))
  base -= 12

  // [x, y, z, yaw] of helicopter k at tick i
  const place = (k: number, i: number) => {
    const a = (i / N) * Math.PI * 2 + (k * Math.PI) / 2
    const x = Math.cos(a) * (60 + k * 12) - (k === 3 ? 160 : 0)
    const z = Math.sin(a) * (60 + k * 12)
    return [x, (k === 3 ? sea : base) + 30 + k * 4 + 3 * Math.sin(i / 40 + k) - (k === 3 ? 33 : 0), z]
  }
  const vehicles: VehicleTrack[] = []
  const died = 620
  for (let k = 0; k < 4; k++) {
    const pos: number[] = []
    const rot: number[] = []
    const health: number[] = []
    let fall = 0
    for (let i = 0; i < N; i++) {
      const [x, y0, z] = place(k, i)
      let y = y0
      const target = place((k + 2) % 4, i)
      let yaw = (Math.atan2(target[0] - x, target[2] - z) * 180) / Math.PI
      let h = 1
      if (k === 2) {
        h = i < 200 ? 1 : i < 350 ? 0.55 : i < 500 ? 0.3 : i < died ? 0.08 : 0
        if (i >= died) {
          fall = Math.min((i - died) / 30, 6)
          y = Math.max(ground(x, z) + 1, y0 - 4.9 * fall * fall)
          yaw += fall * 90
        }
      }
      pos.push(x, y, z)
      rot.push(yaw, 6, 4 * Math.sin(i / 50))
      health.push(h)
    }
    vehicles.push({
      id: 100 + k,
      template: k % 2 ? 'ahe_z10' : 'ahe_ah1z',
      ticks: Int32Array.from({ length: N }, (_, i) => T0 + i),
      pos: Float32Array.from(pos),
      rot: Float32Array.from(rot),
      health: Float32Array.from(health),
      team: new Uint8Array(N).fill(1 + (k % 2)),
    })
  }
  const at = (k: number, i: number) => vehicles[k].pos.slice(i * 3, i * 3 + 3)
  const norm = (v: number[], s = 1) => {
    const l = Math.hypot(...v)
    return v.map((c) => (c / l) * s)
  }

  // The guns: every helicopter fires bursts a little below its target, every other tick
  for (let i = 20; i < N - 60; i += 2) {
    for (let k = 0; k < 4; k++) {
      if ((i + k * 37) % 150 > 100 || (k === 2 && i > died)) continue
      const from = at(k, i)
      const to = at((k + 2) % 4, i)
      const d = norm([to[0] - from[0] + Math.sin(i * 3.1) * 3, to[1] - from[1] - 6 + Math.sin(i * 1.7) * 6, to[2] - from[2] + Math.cos(i * 2.3) * 3])
      const o = [from[0] + d[0] * 5.5, from[1] - 1 + d[1] * 5.5, from[2] + d[2] * 5.5]
      shots.push({ t: T0 + i, shooter: k, root: 100 + k, weapon: str(k % 2 ? 'AHE_Z10_Gun' : 'AHE_AH1Z_Gun'), projectile: str(k % 2 ? 'AHE_Z10_Gun_Projectile' : 'AHE_AH1Z_Gun_Projectile'), rounds: 1, o, v: d.map((c) => c * 400) })
      if (k === 0 && i % 30 === 0) events.push({ t: T0 + i + 9, k: 'damage', victim: 2, root: 102, attacker: 0, weapon: 'AHE_AH1Z_Gun', projectile: 'AHE_AH1Z_Gun_Projectile', amount: 20, hp: 400, max: 875 })
    }
  }

  let id = 5000
  const fly = (template: string, k: number, i: number, target: number[], speed: number, wobble: number, hitRoot = 0) => {
    const from = Array.from(at(k, i))
    from[1] -= 0.7
    const ticks: number[] = []
    const pos: number[] = []
    const rot: number[] = []
    let p = from.slice()
    let d = norm([target[0] - p[0], target[1] - p[1] + 8, target[2] - p[2]])
    for (let n = 0; n < 105; n++) {
      ticks.push(T0 + i + n)
      pos.push(...p)
      rot.push((Math.atan2(d[0], d[2]) * 180) / Math.PI, (-Math.asin(d[1]) * 180) / Math.PI, 0)
      const want = norm([target[0] - p[0], target[1] - p[1], target[2] - p[2]])
      d = norm(d.map((c, j) => c + want[j] * 0.06 + (j === 1 ? Math.sin(n / 9) * wobble : 0)))
      const s = Math.min(speed, 45 + n * 8) / 30
      const q = p.map((c, j) => c + d[j] * s)
      if (Math.hypot(target[0] - q[0], target[1] - q[1], target[2] - q[2]) < s * 1.1 || q[1] < ground(q[0], q[2])) {
        p = q[1] < ground(q[0], q[2]) ? [q[0], ground(q[0], q[2]), q[2]] : target.slice()
        break
      }
      p = q
    }
    const end = ticks[ticks.length - 1] + 1
    projectiles.push({ id: ++id, template, owner: k, ticks: Int32Array.from(ticks), pos: Float32Array.from(pos), rot: Float32Array.from(rot) })
    events.push({ t: end, k: 'impact', id, template, owner: k, hit: hitRoot !== 0, root: hitRoot, p })
    return end
  }
  for (const i of [60, 260, 460, 760]) fly('agm114_hellfire_tv', 0, i, [30, ground(30, 40), 40], 125, 0.03)
  for (const i of [120, 320, 900]) fly('agm114_hellfire_tv', 1, i, [-190, sea, 20], 125, 0.02)
  // The kill: hits helicopter 2 when it dies
  fly('agm114_hellfire_tv', 0, 590, Array.from(at(2, died)), 125, 0, 102)
  events.push({ t: T0 + died, k: 'destroyed', root: 102, template: 'ahe_ah1z', attacker: 0, p: Array.from(at(2, died)) })
  for (const base of [150, 420, 800])
    for (let n = 0; n < 14; n++) {
      const x = Math.sin(n * 5.3) * 18 - 10
      const z = Math.cos(n * 3.7) * 18 - 60
      fly(n % 2 ? 'ahe_z10_S8Launcher_Projectile' : 'ahe_ah1z_HydraLauncher_Projectile', 2 + (n % 2), base + n * 3, [x, ground(x, z), z], 125, 0)
    }

  events.sort((a, b) => a.t - b.t)
  shots.sort((a, b) => a.t - b.t)
  return {
    head: { id: 'x', serverId: '', serverName: '', map: 'synthetic', mode: '', startedAt: '', startTick: T0, trigger: 'manual', matchId: null, team1: '', team2: '' },
    foot: null,
    startTick: T0,
    endTick: T0 + N,
    players: [],
    rounds: [],
    events,
    strings,
    vehicles,
    playerTracks: [],
    aims: [],
    projectiles,
    shots: {
      ticks: Int32Array.from(shots.map((s) => s.t)),
      shooter: Int16Array.from(shots.map((s) => s.shooter)),
      root: Int32Array.from(shots.map((s) => s.root)),
      weapon: Uint16Array.from(shots.map((s) => s.weapon)),
      projectile: Uint16Array.from(shots.map((s) => s.projectile)),
      rounds: Uint8Array.from(shots.map((s) => s.rounds)),
      origin: Float32Array.from(shots.flatMap((s) => s.o)),
      velocity: Float32Array.from(shots.flatMap((s) => s.v)),
    },
    missiles: [],
  }
}
