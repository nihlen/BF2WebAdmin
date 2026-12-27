import {
  AddEquation,
  CanvasTexture,
  Color,
  CustomBlending,
  DoubleSide,
  DynamicDrawUsage,
  FogExp2,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  Float32BufferAttribute,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  SRGBColorSpace,
  ShaderMaterial,
  Vector2,
  Vector3,
  type Camera,
  type Fog,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three'
import type { EffectSprites } from './helis'

// Every sprite of the effects in one draw call: instanced quads from one atlas, sorted back to front, with premultiplied
// alpha so that fire (which adds light) and smoke (which covers) mix in the right order.

const vertexShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec4 iPos;    // xyz, rotation
attribute vec4 iAxis;   // half the quad's length along a world axis (0: faces the camera), half width
attribute vec4 iUv;     // two animation frames' corners
attribute vec4 iMisc;   // frame blend, additive, least size in pixels, 1: lies flat, or minus how many of its half widths it is drawn nearer
attribute vec4 iColor;
attribute vec2 iCell;   // the frame's size in the atlas, 0: a smooth dot without a texture
uniform float uPixel;
uniform vec3 uUp;
varying vec2 vUvA;
varying vec2 vUvB;
varying vec4 vColor;
varying vec3 vMisc;
varying float vDepth;
varying float vDot;
void main() {
  vec4 mv = viewMatrix * vec4(iPos.xyz, 1.0);
  float width = max(iAxis.w, iMisc.z * uPixel * max(-mv.z, 0.1) * 0.5);
  vec2 q = position.xy;
  float c = cos(iPos.w), s = sin(iPos.w);
  vec2 r = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  float shade = 0.0;
  if (iMisc.w > 0.5) {
    mv = viewMatrix * vec4(iPos.xyz + vec3(r.x, 0.0, r.y) * width, 1.0);
  } else if (dot(iAxis.xyz, iAxis.xyz) > 0.0) {
    vec3 axis = mat3(viewMatrix) * iAxis.xyz;
    vec3 eye = normalize(mv.xyz);
    vec3 side = cross(axis, eye);
    float l = length(side);
    side = l > 1e-5 ? side / l : vec3(1.0, 0.0, 0.0);
    // Seen from its end the quad would vanish: it keeps its width across the screen
    mv.xyz += side * q.x * width + axis * q.y + cross(eye, side) * q.y * width;
  } else {
    mv.xyz += vec3(r, 0.0) * width;
    shade = dot(r, uUp.xy) * 0.7;
  }
  if (iMisc.w < 0.0) {
    // Along the view ray, so it looks the same but the ground it stands in cuts it later
    float d = length(mv.xyz);
    mv.xyz *= max(0.3, 1.0 + iMisc.w * width / max(d, 0.01));
  }
  gl_Position = projectionMatrix * mv;
  vec2 uv = vec2(q.x, -q.y) * 0.5 + 0.5;
  bool dotted = iCell.x <= 0.0;
  vUvA = dotted ? q : iUv.xy + uv * iCell;
  vUvB = iUv.zw + uv * iCell;
  vDot = dotted ? 1.0 : 0.0;
  vColor = iColor;
  // Fades what the camera flies through instead of cutting it with the near plane
  float near = -mv.z;
  vColor.a *= smoothstep(0.15, 0.15 + clamp(width, 0.15, 2.5), near);
  vMisc = vec3(iMisc.xy, shade * (1.0 - iMisc.y));
  vDepth = near;
  #include <logdepthbuf_vertex>
}`

const fragmentShader = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform vec3 uFogColor;
uniform vec3 uFog;      // density (exponential; below 0 the game's, arena-shading.ts), or near and far
varying vec2 vUvA;
varying vec2 vUvB;
varying vec4 vColor;
varying vec3 vMisc;
varying float vDepth;
varying float vDot;
void main() {
  #include <logdepthbuf_fragment>
  vec4 t;
  if (vDot > 0.5) {
    float k = max(0.0, 1.0 - dot(vUvA, vUvA));
    t = vec4(1.0, 1.0, 1.0, k * k * k);
  } else t = mix(texture2D(uMap, vUvA), texture2D(uMap, vUvB), vMisc.x);
  float alpha = t.a * vColor.a;
  if (alpha < 0.002 || -uFog.x * vDepth >= 1.0) discard;
  vec3 color = t.rgb * vColor.rgb * (1.0 + vMisc.z * 0.45);
  float fog = uFog.x < 0.0 ? pow(-uFog.x * vDepth, 3.0) : uFog.x > 0.0 ? 1.0 - exp(-uFog.x * uFog.x * vDepth * vDepth) : smoothstep(uFog.y, uFog.z, vDepth);
  color = mix(color, uFogColor * (1.0 - vMisc.y), fog);
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha * (1.0 - vMisc.y));
}`

const STRIDE = 24
const BUCKETS = 2048

/** A sprite sheet in the atlas: frames of equal size in reading order */
export type Sheet = { u: number; v: number; du: number; dv: number; cols: number; frames: number }

/** A round glow made by the shader: a texture's 8 bits show as rings in a large faint one */
export const DOT: Sheet = { u: 0, v: 0, du: 0, dv: 0, cols: 1, frames: 1 }

export class SpriteBatch {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>
  /** Sprites drawn in the last frame */
  count = 0
  private readonly capacity: number
  private readonly raw: Float32Array
  private readonly keys: Uint16Array
  private readonly starts = new Uint32Array(BUCKETS + 1)
  private readonly buffer: InstancedInterleavedBuffer
  private readonly sheets = new Map<string, Sheet>()
  private readonly ownTexture: CanvasTexture | null = null
  private cellInset = [0, 0]
  private n = 0
  // The camera: position, forward, and the tangents of the frustum for culling
  private cx = 0
  private cy = 0
  private cz = 0
  private fx = 0
  private fy = 0
  private fz = -1
  private spread = 1

  constructor(atlas: EffectSprites | null, capacity = 9000) {
    this.capacity = capacity
    this.raw = new Float32Array(capacity * STRIDE)
    this.keys = new Uint16Array(capacity)
    let map
    if (atlas) {
      map = atlas.texture
      // Half a texel in: the frames of a sheet touch
      for (const [name, s] of Object.entries(atlas.sprites)) {
        const w = s.s / s.cols
        const h = s.s / s.rows
        this.sheets.set(name, { u: (s.x + 0.5) / atlas.width, v: (s.y + 0.5) / atlas.height, du: w / atlas.width, dv: h / atlas.height, cols: s.cols, frames: s.cols * s.rows })
      }
      this.cellInset = [1 / atlas.width, 1 / atlas.height]
    } else {
      map = this.ownTexture = softDot()
    }

    const geometry = new InstancedBufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
    geometry.setIndex([0, 1, 2, 0, 2, 3])
    this.buffer = new InstancedInterleavedBuffer(new Float32Array(capacity * STRIDE), STRIDE)
    this.buffer.setUsage(DynamicDrawUsage)
    const attribute = (name: string, size: number, offset: number) => geometry.setAttribute(name, new InterleavedBufferAttribute(this.buffer, size, offset))
    attribute('iPos', 4, 0)
    attribute('iAxis', 4, 4)
    attribute('iUv', 4, 8)
    attribute('iMisc', 4, 12)
    attribute('iColor', 4, 16)
    attribute('iCell', 2, 20)
    geometry.instanceCount = 0

    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uMap: { value: map },
        uPixel: { value: 0.001 },
        uUp: { value: new Vector3(0, 1, 0) },
        uFogColor: { value: new Color() },
        uFog: { value: new Vector3(0, 1e8, 2e8) },
      },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      premultipliedAlpha: true,
    })
    this.mesh = new Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 10
    const size = new Vector2()
    this.mesh.onBeforeRender = (renderer: WebGLRenderer, scene: Scene, camera: Camera) => {
      const height = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(size).y
      const u = material.uniforms
      u.uPixel.value = (2 * camera.projectionMatrixInverse.elements[5]) / height
      const e = camera.matrixWorldInverse.elements
      u.uUp.value.set(e[4], e[5], e[6])
      const fog = scene.fog as (Fog & FogExp2) | null
      if (fog) {
        u.uFogColor.value.copy(fog.color)
        if ((fog as FogExp2).isFogExp2) u.uFog.value.set(fog.density, 0, 0)
        else u.uFog.value.set(0, fog.near, fog.far)
      } else u.uFog.value.set(0, 1e8, 2e8)
      material.uniformsNeedUpdate = true
    }
  }

  /** The sheet of a name; without the atlas every sprite is a soft dot */
  sheet(name: string): Sheet {
    return this.sheets.get(name) ?? { u: 0, v: 0, du: 1, dv: 1, cols: 1, frames: 1 }
  }

  begin(camera: Camera) {
    this.n = 0
    const e = (camera.matrixWorld as Matrix4).elements
    this.cx = e[12]
    this.cy = e[13]
    this.cz = e[14]
    const l = Math.hypot(e[8], e[9], e[10]) || 1
    this.fx = -e[8] / l
    this.fy = -e[9] / l
    this.fz = -e[10] / l
    const p = camera as PerspectiveCamera
    const t = p.isPerspectiveCamera ? Math.tan((p.fov * Math.PI) / 360) : 1
    // The cone around the frustum
    this.spread = Math.hypot(t, t * (p.aspect || 1))
  }

  /**
   * One sprite. frame is fractional: two frames are blended. half: half its width. ax, ay, az: half its length along a
   * world axis, or 0 for a sprite that faces the camera, turned by rotation. additive 1 adds light, 0 covers. lie: 1 lies
   * flat on the ground; below 0, drawn that many of its half widths nearer, so the ground doesn't cut it in a hard line
   */
  put(
    sheet: Sheet, frame: number, x: number, y: number, z: number, half: number, rotation: number,
    r: number, g: number, b: number, a: number, additive: number,
    ax = 0, ay = 0, az = 0, minPixels = 0, lie = ax || ay || az ? 0 : -0.6,
  ) {
    if (a < 0.004 || this.n >= this.capacity) return
    const dx = x - this.cx
    const dy = y - this.cy
    const dz = z - this.cz
    const depth = dx * this.fx + dy * this.fy + dz * this.fz
    const reach = half + Math.abs(ax) + Math.abs(ay) + Math.abs(az)
    if (depth < -reach) return
    const aside = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - depth * depth))
    if (aside > Math.max(depth, 0) * this.spread + reach * 1.6 + 0.5) return

    const f = Math.min(Math.max(frame, 0), sheet.frames - 1)
    const f0 = Math.floor(f)
    const f1 = Math.min(f0 + 1, sheet.frames - 1)
    const o = this.n * STRIDE
    const d = this.raw
    d[o] = x
    d[o + 1] = y
    d[o + 2] = z
    d[o + 3] = rotation
    d[o + 4] = ax
    d[o + 5] = ay
    d[o + 6] = az
    d[o + 7] = half
    d[o + 8] = sheet.u + (f0 % sheet.cols) * sheet.du
    d[o + 9] = sheet.v + Math.floor(f0 / sheet.cols) * sheet.dv
    d[o + 10] = sheet.u + (f1 % sheet.cols) * sheet.du
    d[o + 11] = sheet.v + Math.floor(f1 / sheet.cols) * sheet.dv
    d[o + 12] = f - f0
    d[o + 13] = additive
    d[o + 14] = minPixels
    d[o + 15] = lie
    d[o + 16] = r
    d[o + 17] = g
    d[o + 18] = b
    d[o + 19] = a
    d[o + 20] = sheet.du && sheet.du - this.cellInset[0]
    d[o + 21] = sheet.dv && sheet.dv - this.cellInset[1]
    // Far first, with finer steps near the camera
    this.keys[this.n++] = BUCKETS - 1 - Math.min(BUCKETS - 1, Math.max(0, Math.floor(Math.log2(1 + Math.max(depth, 0)) * 180)))
  }

  /** Sorts what was put since begin() and hands it to the GPU */
  end() {
    const { starts, keys, raw, n } = this
    const out = this.buffer.array as Float32Array
    starts.fill(0)
    for (let i = 0; i < n; i++) starts[keys[i] + 1]++
    for (let i = 0; i < BUCKETS; i++) starts[i + 1] += starts[i]
    for (let i = 0; i < n; i++) {
      const from = i * STRIDE
      const to = starts[keys[i]]++ * STRIDE
      for (let k = 0; k < STRIDE; k++) out[to + k] = raw[from + k]
    }
    this.buffer.clearUpdateRanges()
    if (n) {
      this.buffer.addUpdateRange(0, n * STRIDE)
      this.buffer.needsUpdate = true
    }
    this.mesh.geometry.instanceCount = n
    this.mesh.visible = n > 0
    this.count = n
  }

  dispose() {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.ownTexture?.dispose()
  }
}

function softDot() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const c = canvas.getContext('2d')!
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.5, 'rgba(255,255,255,0.45)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  c.fillStyle = g
  c.fillRect(0, 0, 64, 64)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}
