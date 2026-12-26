import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Replay } from '../../types.ts'
import { AmmoCounter } from './ammo.ts'

const rockets = { rounds: 8, magazines: 5, reload: 8 }
const missiles = { rounds: 1, magazines: 8, reload: 6.65 }
const gun = { rounds: 900, magazines: 0, reload: 8 }

/** A helicopter that stands still for 3000 ticks, and what it fires: tick, projectile, rounds */
function counter(shots: [number, string, number][], roundStarts: number[] = []) {
  const length = 3000
  const strings = [...new Set(shots.map((s) => s[1]))]
  const replay = {
    strings,
    vehicles: [{ id: 7, template: 'ahe_ah1z', ticks: Int32Array.from({ length }, (_, i) => i), pos: new Float32Array(length * 3), rot: new Float32Array(length * 3), health: new Float32Array(length).fill(1), team: new Uint8Array(length) }],
    shots: { ticks: Int32Array.from(shots, (s) => s[0]), root: Int32Array.from(shots, () => 7), projectile: Uint16Array.from(shots, (s) => strings.indexOf(s[1])), rounds: Uint8Array.from(shots, (s) => s[2]) },
  } as unknown as Replay
  return new AmmoCounter(replay, roundStarts)
}

test('a TV missile leaves the launcher empty until the next is loaded, then a magazine is gone', () => {
  const ammo = counter([[100, 'agm114_hellfire_tv', 1]])
  assert.deepEqual(ammo.at(7, 'tv', missiles, 99), { rounds: 1, magazines: 7, reload: null })
  const loading = ammo.at(7, 'tv', missiles, 200)
  assert.equal(loading.rounds, 0)
  assert.equal(loading.magazines, 7)
  assert.ok(Math.abs(loading.reload! - 100 / 199.5) < 1e-6)
  assert.deepEqual(ammo.at(7, 'tv', missiles, 300), { rounds: 1, magazines: 6, reload: null })
})

test('rockets count down in their magazine, and the weapons apart', () => {
  const ammo = counter([...Array.from({ length: 9 }, (_, i): [number, string, number] => [100 + i * 60, 'hydra_70', 1]), [120, 'ahe_ah1z_gun', 5]])
  assert.equal(ammo.at(7, 'pilot', rockets, 230).rounds, 5)
  assert.deepEqual(ammo.at(7, 'pilot', rockets, 700), { rounds: 7, magazines: 3, reload: null })
  assert.deepEqual(ammo.at(7, 'gun', gun, 700), { rounds: 895, magazines: null, reload: null })
})

test('the last magazine stays empty, a shot after it means more was brought, and a new round fills all', () => {
  const shots = Array.from({ length: 8 }, (_, i): [number, string, number] => [i * 210 + 10, 'agm114_hellfire_tv', 1])
  assert.deepEqual(counter(shots).at(7, 'tv', missiles, 2900), { rounds: 0, magazines: 0, reload: null })
  assert.deepEqual(counter([...shots, [2000, 'agm114_hellfire_tv', 1]]).at(7, 'tv', missiles, 2900), { rounds: 1, magazines: 6, reload: null })
  assert.deepEqual(counter(shots, [2500]).at(7, 'tv', missiles, 2900), { rounds: 1, magazines: 7, reload: null })
})
