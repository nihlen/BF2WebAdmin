import {
  BackSide,
  BufferGeometry,
  Color,
  DoubleSide,
  FrontSide,
  GreaterDepth,
  Group,
  LinearSRGBColorSpace,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Texture,
  Vector2,
  Vector3,
  type ColorRepresentation,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { viewerAssets } from '@/lib/static-assets'
import { HeliModel as SimpleHeli } from '@/viewer/helis'
import { MissileModel } from '@/viewer/models'
import { DRACO, disposeTree } from '@/viewer/world'
import { GAME_TO_LINEAR } from './arena-shading'

// The replay viewer's helicopters, missile and rocket, built from the game's meshes by tools/arena-models into
// ${viewerAssets()}/arena/models. Without those files the live viewer's low-detail models are used.

export interface HeliModel {
  /** Origin and orientation as in viewer/helis.ts: faces -Z, +Y up */
  group: Group
  /** How fast the rotor turns, 0..1, and whether the engine runs: a rotor that comes to a stop shows its blades */
  setRotor(speed: number, running: boolean): void
  /** The gun turret's aim in the helicopter's frame (three.js axes, forward -Z); null: at rest */
  setGun(rotationLocal: Quaternion | null): void
  /** 1 intact, 0 a burnt-out wreck. The smoke is the Effects' (it reads the health from the tracks) */
  setHealth(h: number): void
  /** An outline in this colour, and a silhouette that shows through the terrain; null for none */
  setHighlight(color: ColorRepresentation | null): void
  /**
   * The camera is in this seat (0 pilot, 1 gunner), null: outside. Shows the cockpit the game draws for its crew instead
   * of the outside; cockpit false hides that too (a nose or TV camera)
   */
  setFirstPerson(seat: number | null, cockpit?: boolean): void
  /** Who sits in the helicopter; both seats are taken until this is called */
  setCrew(pilot: boolean, gunner: boolean): void
  /** dt in seconds of replay time; may be negative */
  update(dt: number): void
  dispose(): void
}

/** What the effects need to know of a helicopter: positions in the model's frame, health limits as fractions */
export interface HeliInfo {
  /** Where the damage smoke comes from */
  smoke: Vector3
  /** Below these fractions of full health: light smoke, heavy smoke, fire */
  smokeAt: number[]
  /** Where the gun's muzzle is when the gunner aims this way (a unit vector in the model's frame) */
  muzzle(aim: Vector3, out: Vector3): Vector3
}

export interface Models {
  heli(template: string): HeliModel
  /** The TV missile, at true size, facing -Z with its origin at its centre */
  missile(): Object3D
  rocket(): Object3D
  /** Null for the fallback models and unknown templates */
  info(template: string): HeliInfo | null
  /** The effects' sprites; null without the arena files */
  effects: EffectSprites | null
  dispose(): void
}

export interface EffectSprites {
  texture: Texture
  width: number
  height: number
  sprites: Record<string, { x: number; y: number; s: number; cols: number; rows: number }>
}

/** smokeAt in percent of full health, as in the game (ObjectTemplate.armor.addArmorEffect) */
type VehicleJson = { smoke: number[]; smokeAt: number[] }

// ---------------------------------------------------------------------------------------------------------------------
// The fallback: the live viewer's models

class FallbackHeli implements HeliModel {
  readonly group: Group
  private readonly model: SimpleHeli
  private time = 0
  private rotor = 1

  constructor(z10: boolean, node?: Object3D) {
    this.model = new SimpleHeli('#aab0b4', z10, node)
    this.group = this.model.root
  }

  setRotor(speed: number) {
    this.rotor = speed
  }
  setGun() {}
  setHealth() {}
  setHighlight() {}
  setFirstPerson(seat: number | null) {
    this.group.visible = seat === null
  }
  setCrew() {}
  update(dt: number) {
    this.time += dt * 1000 * this.rotor
    this.model.animate(this.time, this.rotor > 0)
  }
  dispose() {
    disposeTree(this.group)
  }
}

async function loadFallback(onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Models> {
  const nodes = new Map<string, Object3D>()
  const draco = new DRACOLoader().setDecoderPath(DRACO)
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
  const missile = () => {
    const model = new MissileModel('#ffd27a')
    model.setEffects(false)
    return model.root
  }
  return {
    heli: (template) => new FallbackHeli(template.toLowerCase() === 'ahe_z10', nodes.get(template.toLowerCase())),
    missile,
    rocket: () => {
      const root = missile()
      root.scale.set(0.6, 0.6, 0.8)
      return root
    },
    info: () => null,
    effects: null,
    dispose: () => nodes.forEach((n) => disposeTree(n)),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Shaders

/** Burns the paint: uDamage 0 none, 1 a wreck. The pattern is in the mesh's own frame, so it stays where it is */
function addDamage(material: MeshStandardMaterial, damage: { value: number }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDamage = damage
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBurn;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBurn = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBurn;
        uniform float uDamage;
        float burnHash(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float burnNoise(vec3 x) {
          vec3 i = floor(x), f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(burnHash(i), burnHash(i + vec3(1, 0, 0)), f.x), mix(burnHash(i + vec3(0, 1, 0)), burnHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(burnHash(i + vec3(0, 0, 1)), burnHash(i + vec3(1, 0, 1)), f.x), mix(burnHash(i + vec3(0, 1, 1)), burnHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }
        float burnMask() {
          if (uDamage <= 0.0) return 0.0;
          vec3 p = vBurn + 40.0;
          float n = burnNoise(p * 1.1) * 0.55 + burnNoise(p * 3.1) * 0.3 + burnNoise(p * 9.0) * 0.15;
          // The engines and the tail boom behind them burn first
          float engine = smoothstep(5.0, 0.0, distance(vBurn, vec3(0.0, 0.8, 2.2)));
          return smoothstep(0.0, 0.22, uDamage * 1.15 - 0.32 - n * 0.62 + engine * 0.3 * uDamage);
        }`,
      )
      .replace('#include <map_fragment>', '#include <map_fragment>\nfloat burnt = burnMask();\ndiffuseColor.rgb *= mix(vec3(1.0), vec3(0.09, 0.08, 0.075), burnt);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.95, burnt);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - burnt;')
  }
  material.customProgramCacheKey = () => 'burn'
}

/**
 * The light in a cockpit, per helicopter and seat: BF2 lights it from a fixed direction in the helicopter's own frame
 * (insideStaticSunDirection, ...Color and the mean of ...AmbientColor in ahe_*.tweak), whatever the sun does. x right, y up,
 * z forward, as in the files; the direction is not normalized there either
 */
const COCKPIT_LIGHT: Record<string, { direction: [number, number, number]; color: [number, number, number]; ambient: number }[]> = {
  ah1z: [
    { direction: [1, -0.2, 1], color: [0.886, 0.886, 0.886], ambient: 0.267 },
    { direction: [2, 1, 1], color: [0.906, 0.961, 0.949], ambient: 0.379 },
  ],
  z10: [
    { direction: [2, 3, 2], color: [0.051, 0.059, 0.051], ambient: 0.135 },
    { direction: [0, 2, 1], color: [0.322, 0.322, 0.322], ambient: 0.283 },
  ],
  havoc: [
    { direction: [1, -1, 0.2], color: [0.451, 0.4, 0.384], ambient: 0.494 },
    { direction: [2, 2, 1], color: [0.247, 0.247, 0.247], ambient: 0.526 },
  ],
}

/** BF2's Cockpit technique (RaShaderBM.fx): texture x (ambient + sun), in the numbers of the texture */
function cockpitMaterial(map: Texture | null) {
  return new ShaderMaterial({
    name: 'cockpit',
    uniforms: { map: { value: map }, uToLight: { value: new Vector3() }, uSun: { value: new Color() }, uAmbient: { value: 0.3 } },
    vertexShader: /* glsl */ `
    varying vec2 vMapUv;
    varying vec3 vInside;
    void main() {
      vMapUv = uv;
      vInside = normal;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
    fragmentShader: /* glsl */ `
    ${GAME_TO_LINEAR}
    uniform sampler2D map;
    uniform vec3 uToLight;
    uniform vec3 uSun;
    uniform float uAmbient;
    varying vec2 vMapUv;
    varying vec3 vInside;
    void main() {
      vec3 texel = sRGBTransferOETF(texture2D(map, vMapUv)).rgb;
      float sun = clamp(dot(uToLight, normalize(vInside)), 0.0, 1.0);
      gl_FragColor = vec4(gameToLinear(texel * (uAmbient + sun * uSun)), 1.0);
      #include <colorspace_fragment>
    }`,
    toneMapped: false,
  })
}

const OUTLINE_PIXELS = 2.4
/** The silhouette shows where something hides the helicopter from this far (metres) in front of it: its own parts don't */
const SILHOUETTE_BIAS = 9

const outlineVertex = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uGrow;
uniform float uBias;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  mv.xyz += n * uGrow * max(-mv.z, 0.5);
  // Along the view ray: the same place on the screen, nearer in depth
  float d = length(mv.xyz);
  mv.xyz *= max(0.05, 1.0 - uBias / d);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`
const outlineFragment = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(uColor, uOpacity);
  #include <colorspace_fragment>
}`

const _size = new Vector2()

function outlineMaterial(silhouette: boolean) {
  return new ShaderMaterial({
    vertexShader: outlineVertex,
    fragmentShader: outlineFragment,
    uniforms: { uGrow: { value: 0 }, uBias: { value: silhouette ? SILHOUETTE_BIAS : -1.5 }, uColor: { value: new Color() }, uOpacity: { value: silhouette ? 0.5 : 0.95 } },
    transparent: true,
    depthWrite: false,
    side: silhouette ? FrontSide : BackSide,
    ...(silhouette ? { depthFunc: GreaterDepth } : {}),
    toneMapped: false,
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// The arena helicopter

const _dir = new Vector3()
const _forward = new Vector3(0, 0, -1)
const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const TURRET_YAW = MathUtils.degToRad(100)
const BARREL_DOWN = MathUtils.degToRad(-55)
const BARREL_UP = MathUtils.degToRad(12)
// Turns a second
const MAIN_SPEED = 4.8 * Math.PI * 2
const TAIL_SPEED = 21 * Math.PI * 2
/** Slower than this fraction of real time the blades are drawn; faster, the game's blur disc (blades would strobe) */
const BLADES_BELOW = 0.3

/** The turret's yaw and the barrel's pitch for an aim in the helicopter's frame, as far as they turn */
const gunYaw = (aim: Vector3) => MathUtils.clamp(Math.atan2(-aim.x, -aim.z), -TURRET_YAW, TURRET_YAW)
const gunPitch = (aim: Vector3) => MathUtils.clamp(Math.asin(MathUtils.clamp(aim.y, -1, 1)), BARREL_DOWN, BARREL_UP)

type Shared = { nodes: Map<string, Object3D>; textures: TextureSet; env: Texture; info: Record<string, VehicleJson> }

class ArenaHeli implements HeliModel {
  readonly group = new Group()
  private readonly parts = new Map<string, Object3D>()
  private readonly rest = new Map<string, Quaternion>()
  private readonly materials = new Map<string, Material>()
  private readonly damage = { value: 0 }
  private readonly outline = outlineMaterial(false)
  private readonly silhouette = outlineMaterial(true)
  /** Hides the outline where it is seen through the canopy or between the helicopter's parts: only the depth of the hull */
  private readonly mask = new MeshBasicMaterial({ colorWrite: false, transparent: true })
  private readonly overlays: Mesh[] = []
  private readonly root: Object3D
  private readonly short: string
  private readonly shared: Shared
  private rotorSpeed = 1
  /** The blades are drawn, not the disc they blur into */
  private blades = false
  private wrecked = false
  private seat: number | null = null
  private cockpit = true
  private readonly crew = [true, true]
  private mainAngle = Math.random() * 6
  private tailAngle = 0
  private lastUpdate = 0
  private rate = 1

  constructor(template: string, shared: Shared) {
    this.short = template.replace('ahe_', '')
    this.shared = shared
    this.root = shared.nodes.get(template)!.clone(true)
    this.root.traverse((o) => {
      const mesh = o as Mesh
      if (o.name.startsWith(`${this.short}_`)) {
        const part = o.name.slice(this.short.length + 1)
        this.parts.set(part, o)
        this.rest.set(part, o.quaternion.clone())
      }
      if (!mesh.isMesh) return
      // Geometry is shared by all helicopters of a template
      mesh.userData.sharedGeometry = true
      mesh.material = this.material((mesh.material as Material).name)
      const see = (mesh.material as Material).transparent
      mesh.castShadow = !see
      mesh.receiveShadow = !see
      if (see) mesh.renderOrder = 4
    })
    const hull = this.parts.get('hull')
    if (hull) {
      hull.visible = false
      hull.traverse((o) => {
        const mesh = o as Mesh
        if (!mesh.isMesh) return
        const mask = new Mesh(mesh.geometry, this.mask)
        mask.userData.sharedGeometry = true
        mask.renderOrder = 19
        mask.visible = false
        this.overlays.push(mask)
        this.group.add(mask)
        for (const material of [this.outline, this.silhouette]) {
          const overlay = new Mesh(mesh.geometry, material)
          overlay.userData.sharedGeometry = true
          overlay.renderOrder = 20
          overlay.visible = false
          overlay.onBeforeRender = (renderer, _scene, camera) => {
            renderer.getDrawingBufferSize(_size)
            const pixels = OUTLINE_PIXELS * renderer.getPixelRatio()
            material.uniforms.uGrow.value = ((2 * pixels) / _size.y) * camera.projectionMatrixInverse.elements[5]
            material.uniformsNeedUpdate = true
          }
          this.overlays.push(overlay)
          this.group.add(overlay)
        }
      })
    }
    this.group.add(this.root)
    this.show()
  }

  private material(name: string): Material {
    let material = this.materials.get(name)
    if (material) return material
    const { textures, env } = this.shared
    if (name === 'glass') {
      material = new MeshPhysicalMaterial({ color: '#10181c', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.42, envMap: env, envMapIntensity: 1.1, side: FrontSide, depthWrite: false })
    } else if (name === 'combiner') {
      // The frame of the head-up display's glass, in the game a corner of its glass texture in the sun's light
      material = new MeshBasicMaterial({ color: '#a6b6e2', transparent: true, opacity: this.short === 'havoc' ? 0.2 : 0.83, depthWrite: false, toneMapped: false })
    } else if (name.endsWith('_cockpit')) {
      material = cockpitMaterial(textures.get(`${name}.webp`) ?? null)
    } else if (name.endsWith('_blur')) {
      material = new MeshBasicMaterial({ map: textures.get(`${name}.webp`), color: '#8c9196', opacity: 0.8, transparent: true, depthWrite: false, side: DoubleSide })
    } else if (name === 'hull') {
      material = new MeshBasicMaterial()
    } else {
      const standard = new MeshStandardMaterial({ roughness: 0.75, metalness: 0, envMap: env, envMapIntensity: 1 })
      if (name === 'weapons') standard.map = textures.get('weapons_c.webp')
      else if (name.endsWith('_crew')) standard.map = textures.get(`${name}.webp`)
      else {
        const base = name.replace('_body', '')
        standard.map = textures.get(`${base}_c.webp`)
        standard.normalMap = textures.get(`${base}_n.webp`)
        standard.roughnessMap = standard.metalnessMap = textures.get(`${base}_r.webp`)
        standard.roughness = 1
        standard.metalness = 1
      }
      addDamage(standard, this.damage)
      material = standard
    }
    material.name = name
    this.materials.set(name, material)
    return material
  }

  private show() {
    const outside = this.seat === null
    const set = (name: string, visible: boolean) => {
      const part = this.parts.get(name)
      if (part) part.visible = visible
    }
    for (const name of ['body', 'glass', 'turret', 'sensors']) set(name, outside && !this.wrecked)
    set('interior', !outside && this.cockpit)
    set('interior_glass', !outside && this.cockpit)
    set('wreck', outside && this.wrecked)
    this.crew.forEach((there, seat) => set(`crew${seat}`, there && !this.wrecked && (outside || (this.cockpit && seat !== this.seat))))
    const rotors = !this.wrecked && (outside || this.cockpit)
    set('main_rotor', rotors)
    set('tail_rotor', rotors && outside)
    const { blades } = this
    for (const rotor of ['main_rotor', 'tail_rotor']) {
      const hub = this.parts.get(rotor)
      hub?.traverse((o) => {
        if (o.name.endsWith('_blur')) o.visible = !blades
      })
      // The blades are the hub node's own mesh (one mesh, or a child per material)
      for (const mesh of this.bladeMeshes(rotor)) mesh.layers.set(blades ? 0 : HIDDEN_LAYER)
    }
    for (const overlay of this.overlays) overlay.visible = this.highlighted && outside
  }

  private highlighted = false

  private bladeMeshes(rotor: string) {
    const hub = this.parts.get(rotor)
    if (!hub) return []
    return [hub, ...hub.children.filter((c) => !c.name.endsWith('_blur'))]
  }

  private running = true

  setRotor(speed: number, running: boolean) {
    this.rotorSpeed = speed
    this.running = running
  }

  setGun(rotationLocal: Quaternion | null) {
    const turn = (part: string, axis: Vector3 | null, angle: number) => {
      const node = this.parts.get(part)
      if (!node) return
      if (axis) node.quaternion.setFromAxisAngle(axis, angle)
      else node.quaternion.copy(this.rest.get(part)!)
    }
    if (!rotationLocal) {
      for (const part of ['turret', 'barrel', 'sensors', 'optics']) turn(part, null, 0)
      return
    }
    _dir.copy(_forward).applyQuaternion(rotationLocal)
    const yaw = gunYaw(_dir)
    const pitch = gunPitch(_dir)
    turn('turret', Y, yaw)
    turn('barrel', X, pitch)
    turn('sensors', Y, yaw)
    if (this.parts.has('optics')) turn('optics', X, pitch)
    else this.parts.get('sensors')?.rotateX(pitch)
  }

  setHealth(h: number) {
    const wrecked = h <= 0
    // Scorch marks start where the game's smoke does
    this.damage.value = wrecked ? 1 : MathUtils.clamp((0.7 - h) * 0.95, 0, 0.62)
    if (wrecked === this.wrecked) return
    this.wrecked = wrecked
    this.show()
  }

  setHighlight(color: ColorRepresentation | null) {
    if (color !== null) {
      this.outline.uniforms.uColor.value.set(color)
      this.silhouette.uniforms.uColor.value.set(color)
    }
    if (this.highlighted === (color !== null)) return
    this.highlighted = color !== null
    this.show()
  }

  setFirstPerson(seat: number | null, cockpit = true) {
    if (seat === this.seat && cockpit === this.cockpit) return
    this.seat = seat
    this.cockpit = cockpit
    const light = seat === null ? undefined : COCKPIT_LIGHT[this.short]?.[seat]
    const inside = this.materials.get(`${this.short}_cockpit`)
    if (light && inside instanceof ShaderMaterial) {
      const [x, y, z] = light.direction
      inside.uniforms.uToLight.value.set(-x, -y, z)
      inside.uniforms.uSun.value.setRGB(...light.color, LinearSRGBColorSpace)
      inside.uniforms.uAmbient.value = light.ambient
    }
    this.show()
  }

  setCrew(pilot: boolean, gunner: boolean) {
    if (pilot === this.crew[0] && gunner === this.crew[1]) return
    this.crew[0] = pilot
    this.crew[1] = gunner
    this.show()
  }

  update(dt: number) {
    const now = performance.now()
    const real = (now - this.lastUpdate) / 1000
    this.lastUpdate = now
    // How fast the replay runs, smoothed: which rotor to draw. A seek is not a speed
    if (real > 0 && real < 0.5) {
      this.rate += (MathUtils.clamp(dt / real, -8, 8) - this.rate) * (dt === 0 ? 1 : 0.2)
    }
    const blades = !this.running || this.rotorSpeed < 0.5 || Math.abs(this.rate) < BLADES_BELOW
    if (blades !== this.blades) {
      this.blades = blades
      this.show()
    }
    if (!this.rotorSpeed) return
    // The disc turns slower than the blades, which would stand still or run backwards at the screen's rate
    const slow = (blades ? 1 : 0.13) * this.rotorSpeed
    this.mainAngle = (this.mainAngle + dt * MAIN_SPEED * slow) % (Math.PI * 2)
    this.tailAngle = (this.tailAngle + dt * TAIL_SPEED * slow) % (Math.PI * 2)
    const spin = (part: string, axis: Vector3, angle: number) => {
      const node = this.parts.get(part)
      if (node) node.quaternion.copy(this.rest.get(part)!).multiply(_q.setFromAxisAngle(axis, angle))
    }
    spin('main_rotor', Y, this.mainAngle)
    spin('tail_rotor', X, this.tailAngle)
  }

  dispose() {
    this.group.removeFromParent()
    for (const material of this.materials.values()) material.dispose()
    this.mask.dispose()
    this.outline.dispose()
    this.silhouette.dispose()
  }
}

const _q = new Quaternion()
/** No camera draws this layer; unlike visible it doesn't hide the node's children */
const HIDDEN_LAYER = 31

// ---------------------------------------------------------------------------------------------------------------------
// Loading

/** The folder's files with their progress. Textures can be asked for before they are there: they fill in when loaded */
class TextureSet {
  private readonly textures = new Map<string, Texture>()
  private readonly loading = new Map<string, Promise<void>>()
  private readonly fetchFile: (name: string) => Promise<Blob>
  private readonly renderer: WebGLRenderer
  private disposed = false

  constructor(renderer: WebGLRenderer, fetchFile: (name: string) => Promise<Blob>) {
    this.renderer = renderer
    this.fetchFile = fetchFile
  }

  get(name: string) {
    void this.load(name).catch((e: unknown) => console.warn(`[replay] ${name} not available`, e))
    return this.textures.get(name)!
  }

  load(name: string) {
    let promise = this.loading.get(name)
    if (promise) return promise
    const texture = new Texture()
    texture.name = name
    texture.flipY = false
    texture.wrapS = texture.wrapT = RepeatWrapping
    texture.colorSpace = /_(n|r)\.webp$/.test(name) ? LinearSRGBColorSpace : SRGBColorSpace
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    this.textures.set(name, texture)
    promise = this.fetchFile(name)
      .then((blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
      .then((bitmap) => {
        if (this.disposed) return bitmap.close()
        texture.image = bitmap
        texture.needsUpdate = true
        // Uploaded now rather than in the frame that first shows it
        this.renderer.initTexture(texture)
      })
    this.loading.set(name, promise)
    return promise
  }

  dispose() {
    this.disposed = true
    for (const texture of this.textures.values()) {
      ;(texture.image as ImageBitmap | null)?.close?.()
      texture.dispose()
    }
  }
}

/** A clear sky over dry ground, blurred for reflections: the scene's own sky would tie the models to the map's loading */
function environment(renderer: WebGLRenderer) {
  const scene = new Scene()
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 sky = mix(vec3(0.75, 0.82, 0.88), vec3(0.24, 0.42, 0.72), smoothstep(0.0, 0.7, d.y));
        vec3 ground = mix(vec3(0.30, 0.27, 0.20), vec3(0.16, 0.14, 0.10), smoothstep(0.0, -0.6, d.y));
        vec3 c = mix(ground, sky, smoothstep(-0.03, 0.03, d.y));
        c += vec3(9.0, 8.0, 6.4) * smoothstep(0.975, 0.995, dot(d, normalize(vec3(0.4, 0.65, 0.35))));
        gl_FragColor = vec4(c, 1.0);
      }`,
  })
  const sphere = new Mesh(new SphereGeometry(10, 32, 16), material)
  scene.add(sphere)
  const generator = new PMREMGenerator(renderer)
  const target = generator.fromScene(scene, 0.02)
  generator.dispose()
  sphere.geometry.dispose()
  material.dispose()
  return target
}

/** Loaded before the viewer starts; the Havoc's textures only when a replay has one (they fill in when loaded) */
const FIRST = ['ah1z', 'z10'].flatMap((h) => ['c', 'n', 'r', 'cockpit', 'crew', 'blur'].map((t) => `${h}_${t}.webp`)).concat('z10_tail_blur.webp', 'weapons_c.webp', 'effects.webp')

/**
 * Loads the arena models, or the live viewer's when they are missing. onProgress counts bytes. Rejects only when the
 * signal aborts
 */
export async function loadModels(renderer: WebGLRenderer, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Models> {
  try {
    return await loadArena(renderer, onProgress, signal)
  } catch (e) {
    signal.throwIfAborted()
    console.warn('[replay] arena models not available, using the live viewer\'s', e)
    return loadFallback(onProgress, signal)
  }
}

async function loadArena(renderer: WebGLRenderer, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Models> {
  const base = `${viewerAssets()}/arena/models`
  const json = async <T>(name: string) => {
    const response = await fetch(`${base}/${name}`, { signal })
    // The dev server answers a missing file with index.html
    if (!response.ok || !response.headers.get('content-type')?.includes('json')) throw new Error(`${name}: ${response.status}`)
    return (await response.json()) as T
  }
  const { files } = await json<{ files: Record<string, number> }>('manifest.json')
  const first = ['helis.glb', ...FIRST]
  const total = first.reduce((sum, f) => sum + (files[f] ?? 0), 0)
  let loaded = 0
  const fetchFile = async (name: string) => {
    const response = await fetch(`${base}/${name}`, name.startsWith('havoc') ? undefined : { signal })
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw new Error(`${name}: ${response.status}`)
    const blob = await response.blob()
    if (first.includes(name)) onProgress((loaded += files[name] ?? 0), total)
    return blob
  }

  const textures = new TextureSet(renderer, fetchFile)
  const draco = new DRACOLoader().setDecoderPath(DRACO)
  try {
    const [info, atlas, gltf] = await Promise.all([
      json<Record<string, VehicleJson>>('helis.json'),
      json<Omit<EffectSprites, 'texture'>>('effects.json'),
      fetchFile('helis.glb')
        .then((b) => b.arrayBuffer())
        .then((b) => new GLTFLoader().setDRACOLoader(draco).parseAsync(b, '')),
      ...FIRST.map((f) => textures.load(f)),
    ])
    signal.throwIfAborted()
    const nodes = new Map<string, Object3D>()
    for (const child of gltf.scene.children) nodes.set(child.name, child)
    if (!nodes.has('ahe_ah1z') || !nodes.has('ahe_z10')) throw new Error('helis.glb: no helicopters')
    const env = environment(renderer)
    const shared: Shared = { nodes, textures, env: env.texture, info }
    const weapon = new MeshStandardMaterial({ map: textures.get('weapons_c.webp'), roughness: 0.55, envMap: env.texture, envMapIntensity: 0.8 })
    const weaponModel = (name: string) => {
      const group = new Group()
      const node = nodes.get(name)
      if (!node) return group
      const copy = node.clone(true)
      copy.traverse((o) => {
        const mesh = o as Mesh
        if (!mesh.isMesh) return
        mesh.userData.sharedGeometry = mesh.userData.sharedMaterial = true
        mesh.material = weapon
        mesh.castShadow = true
      })
      group.add(copy)
      return group
    }
    return {
      heli: (template) => {
        const name = template.toLowerCase()
        return nodes.has(name) && info[name] ? new ArenaHeli(name, shared) : new FallbackHeli(false)
      },
      missile: () => weaponModel('missile'),
      rocket: () => weaponModel('rocket'),
      info: (template) => {
        const name = template.toLowerCase()
        const v = info[name]
        const node = nodes.get(name)
        if (!v || !node) return null
        // The gun's chain: the turret on the body, the barrel on the turret, the muzzle on the barrel
        node.updateMatrixWorld(true)
        const [turret, barrel, muzzle, spin] = ['turret', 'barrel', 'muzzle', 'spin'].map((part) => {
          const o = node.getObjectByName(`${name.replace('ahe_', '')}_${part}`)
          return o ? node.worldToLocal(o.getWorldPosition(new Vector3())) : null
        })
        // The AH-1Z's is a hand's breadth above its barrels
        if (muzzle && spin) muzzle.setY(spin.y)
        return {
          smoke: new Vector3(v.smoke[0], v.smoke[1], -v.smoke[2]),
          smokeAt: v.smokeAt.map((percent) => percent / 100),
          muzzle: (aim, out) => {
            if (!turret || !barrel || !muzzle) return out.set(0, -1, -5)
            // Both before out is written: it may be the same vector
            const [yaw, pitch] = [gunYaw(aim), gunPitch(aim)]
            out.subVectors(muzzle, barrel).applyAxisAngle(X, pitch)
            return out.add(barrel).sub(turret).applyAxisAngle(Y, yaw).add(turret)
          },
        }
      },
      effects: { ...atlas, texture: textures.get('effects.webp') },
      dispose: () => {
        for (const node of nodes.values())
          node.traverse((o) => {
            const geometry = (o as Mesh).geometry as BufferGeometry | undefined
            geometry?.dispose()
          })
        weapon.dispose()
        textures.dispose()
        env.dispose()
      },
    }
  } catch (e) {
    textures.dispose()
    throw e
  } finally {
    draco.dispose()
  }
}
