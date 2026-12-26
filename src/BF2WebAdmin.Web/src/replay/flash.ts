import { Mesh, NormalBlending, PlaneGeometry, ShaderMaterial, type Vector3 } from 'three'
import type { Launch } from './match'
import { TICK_RATE } from './types'

// The white of a TV missile's explosion over the whole picture: its gunner's screen, whose missile it was, and whoever is
// near enough. A function of the tick, like the effects.

/** Seconds: how long it is fully white, and until it is gone */
const FULL = 0.05
const GONE = 0.45
/** Metres from the explosion: blinded, and nothing any more */
const NEAR = 6
const FAR = 45

export class Flash {
  readonly mesh: Mesh
  private readonly material = new ShaderMaterial({
    uniforms: { uStrength: { value: 0 } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform float uStrength; void main() { gl_FragColor = vec4(1.0, 1.0, 1.0, uStrength); }',
    transparent: true, depthTest: false, depthWrite: false, blending: NormalBlending, toneMapped: false,
  })
  private readonly blasts: { t: number; owner: number; x: number; y: number; z: number }[]

  constructor(launches: Launch[]) {
    this.mesh = new Mesh(new PlaneGeometry(2, 2), this.material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1e6
    this.mesh.visible = false
    this.blasts = launches.flatMap((l) => {
      if (l.kind !== 'tv') return []
      const p = l.track?.pos ?? l.trace!.pos
      const i = l.track ? l.track.ticks.length - 1 : l.trace!.length - 1
      return [{ t: l.end, owner: l.owner, x: p[i * 3], y: p[i * 3 + 1], z: -p[i * 3 + 2] }]
    })
  }

  /** watching: the player whose own view or missile the picture is, -1 none */
  update(tick: number, eye: Vector3, watching: number) {
    let strength = 0
    for (const b of this.blasts) {
      if (b.t > tick) break
      const age = (tick - b.t) / TICK_RATE
      if (age > GONE) continue
      const distance = Math.hypot(b.x - eye.x, b.y - eye.y, b.z - eye.z)
      const seen = b.owner === watching ? 1 : 0.6 * Math.min(Math.max((FAR - distance) / (FAR - NEAR), 0), 1) ** 1.5
      const fade = age < FULL ? 1 : ((GONE - age) / (GONE - FULL)) ** 2
      strength = Math.max(strength, seen * fade)
    }
    this.material.uniforms.uStrength.value = strength
    this.mesh.visible = strength > 0.004
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
