import { Group, type ColorRepresentation, type Object3D, type Quaternion, type WebGLRenderer } from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { viewerAssets } from '@/lib/static-assets'
import { HeliModel as SimpleHeli } from '@/viewer/helis'
import { MissileModel } from '@/viewer/models'
import { disposeTree } from '@/viewer/world'

export interface HeliModel {
  /** Origin and orientation as in viewer/helis.ts: faces -Z, +Y up */
  group: Group
  setRotor(on: boolean): void
  /** The gun turret's aim in the helicopter's frame; null: at rest */
  setGun(rotationLocal: Quaternion | null): void
  /** 1 intact, 0 a burning wreck */
  setHealth(h: number): void
  /** A silhouette in this colour that shows through the terrain, null for none */
  setHighlight(color: ColorRepresentation | null): void
  /** Hides what blocks a camera in this seat (0 pilot, 1 gunner), null: a camera outside */
  setFirstPerson(seat: number | null): void
  /** dt in seconds of replay time; may be negative */
  update(dt: number): void
  dispose(): void
}

export interface Models {
  heli(template: string): HeliModel
  missile(): Object3D
  rocket(): Object3D
  dispose(): void
}

class FallbackHeli implements HeliModel {
  readonly group: Group
  private readonly model: SimpleHeli
  private time = 0
  private rotor = true

  constructor(template: string, node?: Object3D) {
    this.model = new SimpleHeli('#ffffff', template === 'ahe_z10', node)
    this.group = this.model.root
  }

  setRotor(on: boolean) {
    this.rotor = on
  }
  setGun() {}
  setHealth() {}
  setHighlight() {}
  setFirstPerson(seat: number | null) {
    this.group.visible = seat === null
  }
  update(dt: number) {
    if (this.rotor) this.time += dt * 1000
    this.model.animate(this.time, this.rotor)
  }
  dispose() {
    disposeTree(this.group)
  }
}

/** The replay viewer's models: the arena set, or the live viewer's when that is missing */
export async function loadModels(_renderer: WebGLRenderer, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Models> {
  const nodes = new Map<string, Object3D>()
  const draco = new DRACOLoader().setDecoderPath('/viewer/draco/')
  try {
    const response = await fetch(`${viewerAssets()}/models/helis.glb`, { signal })
    if (!response.ok) throw new Error(`helis.glb: ${response.status}`)
    const buffer = await response.arrayBuffer()
    onProgress(buffer.byteLength, buffer.byteLength)
    const gltf = await new GLTFLoader().setDRACOLoader(draco).parseAsync(buffer, '')
    for (const name of ['ahe_ah1z', 'ahe_z10']) {
      const node = gltf.scene.getObjectByName(name)
      if (node) nodes.set(name, node)
    }
  } catch (e) {
    signal.throwIfAborted()
    console.warn('[replay] helicopter models not available, using simple models', e)
  } finally {
    draco.dispose()
  }
  return {
    heli: (template) => new FallbackHeli(template.toLowerCase(), nodes.get(template.toLowerCase())),
    missile: () => new MissileModel('#ffd27a').root,
    rocket: () => new MissileModel('#ffd27a').root,
    dispose: () => nodes.forEach((n) => disposeTree(n)),
  }
}
