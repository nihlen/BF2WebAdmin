import { Group, type Camera, type Scene } from 'three'
import type { Models } from './helis'
import type { Replay } from './types'

/**
 * Everything short-lived in a replay: tracers, rockets, missiles, smoke, impacts and explosions. All of it is a function
 * of the replay's time (now minus the effect's birth, and a seed), so it scrubs, pauses and plays at any speed.
 */
export class Effects {
  readonly group = new Group()
  protected replay: Replay | null = null
  protected heightAt: (x: number, z: number) => number = () => 0
  protected seaLevel = -Infinity
  protected readonly models: Models

  constructor(scene: Scene, models: Models) {
    this.models = models
    scene.add(this.group)
  }

  setTracks(replay: Replay) {
    this.replay = replay
  }

  /** heightAt takes three.js world coordinates (x, z as in viewer/coords.ts) and gives the ground's height */
  setTerrain(heightAt: (x: number, z: number) => number, seaLevel: number) {
    this.heightAt = heightAt
    this.seaLevel = seaLevel
  }

  /** tick: absolute server tick, fractional */
  update(_tick: number, _camera: Camera) {}

  dispose() {
    this.group.removeFromParent()
  }
}
