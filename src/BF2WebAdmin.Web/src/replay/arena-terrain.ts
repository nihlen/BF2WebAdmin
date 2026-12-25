import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  type Camera,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  Frustum,
  type Intersection,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  type Raycaster,
  RedFormat,
  type Texture,
  Vector3,
  Vector4,
  type WebGLRenderer,
} from 'three'
import { type ArenaPack, arrayTexture } from './arena-pack'
import { arenaMaterial, FRAGMENT_HEAD, FRAGMENT_TAIL, uniform, type Uniforms, VERTEX_HEAD, VERTEX_TAIL } from './arena-shading'

/** Quads along a node's side; a node of the finest level has the heightmap's own 2 m between them */
const NODE_QUADS = 64
const MAX_NODES = 512

/** The level's heights: the heightmap (2 m) and the coarse land around it */
export class Heights {
  readonly size: number
  readonly step: number
  readonly half: number
  readonly values: Float32Array<ArrayBuffer>
  readonly outer: Float32Array<ArrayBuffer>
  readonly outerSize: number
  readonly outerStep: number
  readonly sea: number

  private constructor(pack: ArenaPack, values: Int32Array, outer: Int32Array) {
    const { meta } = pack
    this.size = Math.round(Math.sqrt(values.length))
    this.half = meta.extent / 2
    this.step = meta.extent / (this.size - 1)
    this.values = Float32Array.from(values, (v) => v * meta.heightStep)
    this.outer = Float32Array.from(outer, (v) => v * meta.outer.heightStep)
    this.outerSize = meta.outer.cells * 3 + 1
    this.outerStep = meta.outer.cell
    this.sea = meta.seaLevel
  }

  static async load(pack: ArenaPack) {
    return new Heights(pack, await pack.grid('heights'), await pack.grid('outerHeights'))
  }

  /** The ground at a three.js position, below the sea too */
  ground(x: number, z: number) {
    if (Math.abs(x) <= this.half && Math.abs(z) <= this.half) return sampleGrid(this.values, this.size, (x + this.half) / this.step, (z + this.half) / this.step)
    const half = this.half * 3
    return sampleGrid(this.outer, this.outerSize, (x + half) / this.outerStep, (z + half) / this.outerStep)
  }

  /** The ground or the sea */
  at(x: number, z: number) {
    return Math.max(this.sea, this.ground(x, z))
  }
}

function sampleGrid(values: Float32Array, size: number, c: number, r: number) {
  c = Math.min(Math.max(c, 0), size - 1.001)
  r = Math.min(Math.max(r, 0), size - 1.001)
  const c0 = Math.floor(c)
  const r0 = Math.floor(r)
  const i = r0 * size + c0
  const u = c - c0
  const v = r - r0
  return (values[i] * (1 - u) + values[i + 1] * u) * (1 - v) + (values[i + size] * (1 - u) + values[i + size + 1] * u) * v
}

/** The textures that hold the ground's light, also for the roads, the grass and the water */
export interface GroundTextures {
  color: Texture
  sun: Texture
  sky: Texture
}

export const TERRAIN_LIGHT = /* glsl */ `
uniform sampler2D tSun;
uniform sampler2D tSky;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;

/** The game's light on the ground: the sun with the lightmap's shadows (and helicopters', the shadow map), and the sky */
vec3 groundLight(vec2 uv, float shadow) {
  return 2.0 * texture2D(tSun, uv).r * shadow * uSunColor + texture2D(tSky, uv).r * uSkyColor;
}
`

/** The heightmap in a vertex shader */
export const HEIGHT_AT = /* glsl */ `
uniform sampler2D tHeights;
uniform float uHalf;
uniform float uStep;

float heightAt(vec2 xz) {
  vec2 p = clamp((xz + uHalf) / uStep, vec2(0.0), vec2(textureSize(tHeights, 0) - 1));
  ivec2 i = ivec2(min(floor(p), vec2(textureSize(tHeights, 0) - 2)));
  vec2 f = p - vec2(i);
  return mix(
    mix(texelFetch(tHeights, i, 0).r, texelFetch(tHeights, i + ivec2(1, 0), 0).r, f.x),
    mix(texelFetch(tHeights, i + ivec2(0, 1), 0).r, texelFetch(tHeights, i + ivec2(1, 1), 0).r, f.x), f.y);
}
`

const TERRAIN_VERTEX = /* glsl */ `
${VERTEX_HEAD}
attribute vec4 node; // west, north, metres between vertices, the distance where it is all the next level's shape
uniform vec3 uEye;
varying vec3 vWorld;
varying vec3 vGroundNormal;

${HEIGHT_AT}
void main() {
  vec2 xz = node.xy + position.xz * node.z;
  float far = distance(uEye, vec3(xz.x, heightAt(xz), xz.y));
  // Towards the end of its range a node takes the next level's shape, so levels meet without cracks
  float morph = clamp((far / node.w - 0.72) / 0.25, 0.0, 1.0);
  xz -= mod(position.xz, 2.0) * node.z * morph;
  vec4 worldPosition = vec4(xz.x, heightAt(xz), xz.y, 1.0);
  float d = uStep;
  vec3 worldNormal = normalize(vec3(
    heightAt(xz - vec2(d, 0.0)) - heightAt(xz + vec2(d, 0.0)), 2.0 * d,
    heightAt(xz - vec2(0.0, d)) - heightAt(xz + vec2(0.0, d))));
  vWorld = worldPosition.xyz;
  vGroundNormal = worldNormal;
  ${VERTEX_TAIL}
}
`

/** The three patterns of the game's low detail texture are layers 6 to 8 of the ground array */
const LOW_DETAIL = /* glsl */ `
uniform sampler2DArray tGround;

vec3 planeBlend(vec3 normal) {
  vec3 b = clamp(abs(normal) - vec3(0.2, 0.5, 0.2), 0.0, 1.0);
  return b / max(b.x + b.y + b.z, 0.001);
}

/** The game's far detail: a pattern on flat ground, another over the three planes of a rock face. About 1 */
float lowDetail(vec3 p, vec3 blend, float flatness, float rock) {
  vec2 top = p.xz * (10.0 / 256.0);
  vec2 sideScale = vec2(4.0 / 256.0, 2.0 * 0.0061514801);
  float mountain = texture(tGround, vec3(p.zy * sideScale, 7.0)).r * blend.x + texture(tGround, vec3(top, 6.0)).r * blend.y + texture(tGround, vec3(p.xy * sideScale, 7.0)).r * blend.z;
  return 4.0 * mix(0.5, texture(tGround, vec3(top, 8.0)).r, flatness) * mix(0.5, mountain, rock);
}
`

const TERRAIN_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${TERRAIN_LIGHT}
${LOW_DETAIL}
uniform sampler2D tColor;
uniform sampler2D tWeights0;
uniform sampler2D tWeights1;
uniform float uHalf;
uniform vec4 uTopA; // tiling of the detail layers seen from above, repeats per metre
uniform vec2 uTopB;
uniform vec2 uSide; // and of the rock's on the side planes
uniform float uFade;
uniform float uSea;
varying vec3 vWorld;
varying vec3 vGroundNormal;

vec3 layerColor(float layer, vec2 uv, vec2 dx, vec2 dy) {
  return textureGrad(tGround, vec3(uv, layer), dx, dy).rgb;
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 uv = (vWorld.xz + uHalf) / (2.0 * uHalf);
  vec3 normal = normalize(vGroundNormal);
  vec3 blend = planeBlend(normal);
  vec3 w0 = texture2D(tWeights0, uv).rgb; // rock, grass, dirt
  vec3 w1 = texture2D(tWeights1, uv).rgb; // gravel, dry grass, tarmac
  float total = max(dot(w0, vec3(1.0)) + dot(w1, vec3(1.0)), 0.001);
  w0 /= total;
  w1 /= total;
  float low = lowDetail(vWorld, blend, 1.0 - w0.x, w0.x);

  vec3 dx = dFdx(vWorld);
  vec3 dy = dFdy(vWorld);
  float fade = smoothstep(0.35, 1.0, distance(cameraPosition, vWorld) / uFade);
  vec3 detail = vec3(0.5);
  if (fade < 1.0) {
    detail = vec3(0.0);
    vec2 p = vWorld.xz;
    if (w0.x > 0.01) {
      vec3 rock = blend.y * layerColor(0.0, p * uTopA.x, dx.xz * uTopA.x, dy.xz * uTopA.x);
      if (blend.x > 0.01) rock += blend.x * layerColor(0.0, vWorld.zy * uSide, dx.zy * uSide, dy.zy * uSide);
      if (blend.z > 0.01) rock += blend.z * layerColor(0.0, vWorld.xy * uSide, dx.xy * uSide, dy.xy * uSide);
      // Close up the game's rock is a blur: its own pattern again, finer
      float near = 1.0 - smoothstep(25.0, 90.0, distance(cameraPosition, vWorld));
      if (near > 0.0) {
        vec2 fine = blend.x > max(blend.y, blend.z) ? vWorld.zy : blend.z > blend.y ? vWorld.xy : p;
        rock *= mix(1.0, 0.35 + 1.5 * layerColor(0.0, fine * 0.43, vec2(0.0), vec2(0.0)).g, near);
      }
      detail += w0.x * rock;
    }
    if (w0.y > 0.01) detail += w0.y * layerColor(1.0, p * uTopA.y, dx.xz * uTopA.y, dy.xz * uTopA.y);
    if (w0.z > 0.01) detail += w0.z * layerColor(2.0, p * uTopA.z, dx.xz * uTopA.z, dy.xz * uTopA.z);
    if (w1.x > 0.01) detail += w1.x * layerColor(3.0, p * uTopA.w, dx.xz * uTopA.w, dy.xz * uTopA.w);
    if (w1.y > 0.01) detail += w1.y * layerColor(4.0, p * uTopB.x, dx.xz * uTopB.x, dy.xz * uTopB.x);
    if (w1.z > 0.01) detail += w1.z * layerColor(5.0, p * uTopB.y, dx.xz * uTopB.y, dy.xz * uTopB.y);
  }
  vec3 color = texture2D(tColor, uv).rgb * low * mix(2.0 * detail, vec3(1.0), fade) * groundLight(uv, getShadowMask());
  // Wet sand along the waterline
  color *= mix(vec3(1.0), vec3(0.6, 0.62, 0.66), smoothstep(0.7, 0.05, vWorld.y - uSea));
  gl_FragColor = vec4(gameToLinear(color), 1.0);
  ${FRAGMENT_TAIL}
}
`

const OUTER_VERTEX = /* glsl */ `
${VERTEX_HEAD}
varying vec3 vWorld;
varying vec3 vGroundNormal;
void main() {
  vec4 worldPosition = vec4(position, 1.0);
  vec3 worldNormal = normal;
  vWorld = position;
  vGroundNormal = normal;
  ${VERTEX_TAIL}
}
`

const OUTER_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${LOW_DETAIL}
uniform sampler2D tOuter;
uniform float uHalf;
varying vec3 vWorld;
varying vec3 vGroundNormal;
void main() {
  #include <logdepthbuf_fragment>
  vec3 normal = normalize(vGroundNormal);
  float rock = smoothstep(0.93, 0.8, normal.y);
  // The outer land's colour maps are drawn with their light in them
  vec3 color = texture2D(tOuter, (vWorld.xz + 3.0 * uHalf) / (6.0 * uHalf)).rgb 
    * mix(lowDetail(vWorld, planeBlend(normal), 1.0 - rock, rock), 1.0, smoothstep(700.0, 2600.0, distance(cameraPosition, vWorld)));
  gl_FragColor = vec4(gameToLinear(color), 1.0);
  ${FRAGMENT_TAIL}
}
`

interface Node {
  x: number
  z: number
  size: number
  level: number
  box: Box3
  children: Node[]
}

/** The heightmap as one instanced grid: nodes of a quadtree, coarser with the distance (CDLOD) */
export class Terrain {
  readonly mesh: Mesh
  readonly outer: Mesh
  /** Set by setQuality: how many node sizes away a level reaches */
  reach = 2.4
  readonly uniforms: Uniforms
  readonly lightUniforms: Uniforms
  private readonly heights: Heights
  private readonly root: Node
  private readonly nodes: InstancedBufferAttribute
  private readonly geometry: InstancedBufferGeometry
  private readonly eye = new Vector3()
  private readonly frustum = new Frustum()
  private readonly matrix = new Matrix4()
  private readonly textures: Texture[]

  private constructor(heights: Heights, uniforms: Uniforms, lightUniforms: Uniforms, textures: Texture[], outerColor: Texture) {
    this.heights = heights
    this.uniforms = uniforms
    this.lightUniforms = lightUniforms
    this.textures = textures
    this.geometry = new InstancedBufferGeometry()
    const grid = gridGeometry()
    this.geometry.setAttribute('position', grid.position)
    this.geometry.setIndex(grid.index)
    this.nodes = new InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4)
    this.nodes.setUsage(DynamicDrawUsage)
    this.geometry.setAttribute('node', this.nodes)
    this.geometry.instanceCount = 0
    this.mesh = new HeightfieldMesh(heights, this.geometry, arenaMaterial('arena-terrain', { ...uniforms, ...lightUniforms }, TERRAIN_VERTEX, TERRAIN_FRAGMENT))
    this.mesh.name = 'arena-terrain'
    this.mesh.frustumCulled = false
    this.mesh.receiveShadow = true
    this.outer = new Mesh(outerGeometry(heights), arenaMaterial('arena-outer', { tOuter: uniform(outerColor), tGround: uniforms.tGround, uHalf: uniforms.uHalf }, OUTER_VERTEX, OUTER_FRAGMENT))
    this.outer.name = 'arena-outer'
    let levels = 0
    while ((heights.size - 1) / NODE_QUADS > 1 << levels) levels++
    this.root = buildNode(heights, -heights.half, -heights.half, levels)
  }

  static async load(pack: ArenaPack, renderer: WebGLRenderer, heights: Heights, sun: Texture, sky: Texture) {
    const { meta } = pack
    const [color, weights0, weights1, outer, ground] = await Promise.all([
      pack.texture('color'),
      pack.texture('weights0'),
      pack.texture('weights1'),
      pack.texture('outer'),
      arrayTexture(pack, renderer, [512, 512], [
        ...meta.details.map((_, i) => ({ name: `ground${i}` })),
        ...[0, 1, 2].map((i) => ({ name: 'groundLow', crop: [i * 512, 0, 512, 512] as [number, number, number, number] })),
      ]),
    ])
    const heightTexture = new DataTexture(heights.values, heights.size, heights.size, RedFormat, FloatType)
    heightTexture.needsUpdate = true
    const top = meta.details.map((d) => d.top)
    const [side] = meta.details.flatMap((d) => (d.side ? [d.side] : []))
    const lightUniforms: Uniforms = {
      tSun: uniform(sun),
      tSky: uniform(sky),
      uSunColor: uniform(new Vector3(...meta.light.terrainSun)),
      uSkyColor: uniform(new Vector3(...meta.light.terrainSky)),
    }
    const uniforms: Uniforms = {
      tHeights: uniform(heightTexture),
      tColor: uniform(color),
      tWeights0: uniform(weights0),
      tWeights1: uniform(weights1),
      tGround: uniform(ground),
      uEye: uniform(new Vector3()),
      uHalf: uniform(heights.half),
      uStep: uniform(heights.step),
      uTopA: uniform(new Vector4(top[0], top[1], top[2], top[3])),
      uTopB: uniform([top[4], top[5]]),
      uSide: uniform(side ?? [1 / 16, 1 / 16]),
      uFade: uniform(420),
      uSea: uniform(heights.sea),
    }
    return new Terrain(heights, uniforms, lightUniforms, [color, weights0, weights1, outer, ground, heightTexture], outer)
  }

  update(camera: Camera) {
    camera.getWorldPosition(this.eye)
    ;(this.uniforms.uEye.value as Vector3).copy(this.eye)
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const count = this.select(this.root, 0)
    this.geometry.instanceCount = count
    this.nodes.clearUpdateRanges()
    this.nodes.addUpdateRange(0, count * 4)
    this.nodes.needsUpdate = true
  }

  /** Metres the level is drawn to */
  private range(level: number) {
    return NODE_QUADS * this.heights.step * this.reach * 2 ** level
  }

  private select(node: Node, count: number): number {
    if (count >= MAX_NODES || !this.frustum.intersectsBox(node.box)) return count
    if (node.level > 0 && node.box.distanceToPoint(this.eye) < this.range(node.level - 1)) {
      for (const child of node.children) count = this.select(child, count)
      return count
    }
    // The coarsest nodes have no next level to become
    this.nodes.setXYZW(count, node.x, node.z, node.size / NODE_QUADS, node === this.root ? 1e9 : this.range(node.level))
    return count + 1
  }

  dispose() {
    this.geometry.dispose()
    this.outer.geometry.dispose()
    for (const mesh of [this.mesh, this.outer]) (mesh.material as { dispose(): void }).dispose()
    for (const t of this.textures) t.dispose()
  }
}

function buildNode(heights: Heights, x: number, z: number, level: number): Node {
  const size = NODE_QUADS * heights.step * 2 ** level
  const box = new Box3()
  const children: Node[] = []
  if (level > 0) {
    for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const child = buildNode(heights, x + (dx * size) / 2, z + (dz * size) / 2, level - 1)
      children.push(child)
      box.union(child.box)
    }
  } else {
    const c = Math.round((x + heights.half) / heights.step)
    const r = Math.round((z + heights.half) / heights.step)
    let lo = Infinity
    let hi = -Infinity
    for (let i = r; i <= r + NODE_QUADS; i++) {
      for (let j = c; j <= c + NODE_QUADS; j++) {
        const h = heights.values[i * heights.size + j]
        if (h < lo) lo = h
        if (h > hi) hi = h
      }
    }
    box.min.set(x, lo, z)
    box.max.set(x + size, hi, z + size)
  }
  return { x, z, size, level, box, children }
}

function gridGeometry() {
  const n = NODE_QUADS + 1
  const position = new Float32Array(n * n * 3)
  for (let r = 0, i = 0; r < n; r++) for (let c = 0; c < n; c++, i += 3) position.set([c, 0, r], i)
  const index: number[] = []
  for (let r = 0; r < NODE_QUADS; r++) {
    for (let c = 0; c < NODE_QUADS; c++) {
      const a = r * n + c
      index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1)
    }
  }
  return { position: new BufferAttribute(position, 3), index: new BufferAttribute(new Uint16Array(index), 1) }
}

/** The land around the heightmap. Its innermost ring reaches under the heightmap's edge, so no gap shows */
function outerGeometry(heights: Heights) {
  const { outer, outerSize: n, outerStep: step, half } = heights
  const position = new Float32Array(n * n * 3)
  const inside = (c: number, r: number) => c > (n - 1) / 3 && c < ((n - 1) * 2) / 3 && r > (n - 1) / 3 && r < ((n - 1) * 2) / 3
  for (let r = 0, i = 0; r < n; r++) {
    for (let c = 0; c < n; c++, i++) position.set([c * step - half * 3, outer[i] - (inside(c, r) ? 8 : 0), r * step - half * 3], i * 3)
  }
  const index: number[] = []
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      if (inside(c, r) && inside(c + 1, r + 1) && inside(c + 1, r) && inside(c, r + 1)) continue
      const a = r * n + c
      index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** Raycasts follow the heights: the drawn grid is flat until the vertex shader lifts it */
class HeightfieldMesh extends Mesh {
  private readonly heights: Heights

  constructor(heights: Heights, geometry: BufferGeometry, material: ReturnType<typeof arenaMaterial>) {
    super(geometry, material)
    this.heights = heights
  }

  override raycast(raycaster: Raycaster, intersects: Intersection[]) {
    const { origin, direction } = raycaster.ray
    const far = Math.min(raycaster.far, 6000)
    const above = (t: number) => origin.y + direction.y * t - this.heights.ground(origin.x + direction.x * t, origin.z + direction.z * t)
    let t = raycaster.near
    let gap = above(t)
    if (gap < 0) return
    while (t < far) {
      const next = Math.min(t + Math.max(0.5, gap * 0.4), far)
      const nextGap = above(next)
      if (nextGap <= 0) {
        let a = t
        let b = next
        for (let i = 0; i < 12; i++) {
          const m = (a + b) / 2
          if (above(m) > 0) a = m
          else b = m
        }
        const point = raycaster.ray.at(b, new Vector3())
        const d = 1
        const normal = new Vector3(
          this.heights.ground(point.x - d, point.z) - this.heights.ground(point.x + d, point.z), 2 * d,
          this.heights.ground(point.x, point.z - d) - this.heights.ground(point.x, point.z + d),
        ).normalize()
        intersects.push({ distance: b, point, object: this, face: { a: 0, b: 0, c: 0, normal, materialIndex: 0 } })
        return
      }
      t = next
      gap = nextGap
    }
  }
}
