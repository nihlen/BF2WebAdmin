import {
  BatchedMesh,
  BufferAttribute,
  BufferGeometry,
  type Camera,
  DataTexture,
  DoubleSide,
  FloatType,
  FrontSide,
  Matrix4,
  Mesh,
  NearestFilter,
  type Object3D,
  RGBAFormat,
  type ShaderMaterial,
  type Texture,
  Vector3,
  type WebGLRenderer,
} from 'three'
import { type ArenaPack, arrayTexture, type Group, type LayerKind, type Range, type Template } from './arena-pack'
import { arenaMaterial, FRAGMENT_HEAD, FRAGMENT_TAIL, uniform, type Uniforms, VERTEX_HEAD, VERTEX_TAIL } from './arena-shading'
import { TERRAIN_LIGHT } from './arena-terrain'
import { type BuiltObject, builtMatrix, standsAt } from './built'

// tools/arena-map/build_arena.py: POSITION_STEP, UV_STEP, LIGHTMAP_UV_STEP
const POSITION_STEP = 1 / 256
const UV_STEP = 1 / 2048
const LIGHTMAP_UV_STEP = 1 / 4096
/** An instance's row in the instances section: template, 3x3 matrix, position, the two lightmaps (u, v, width, height, page), sun
 *  (a plant's: the overgrowth's shadow map, 0.55 in a hill's shade) */
const ROW = 24
const NEAR_LIGHTMAP = 13
const FAR_LIGHTMAP = 18
const SUN = 23
/** Texels an instance has in its group's data texture */
const TEXELS = 2
const DATA_WIDTH = 256

/** A leaf's alpha the game's test lets through */
const LEAF_ALPHA = 0.25

const INSTANCE_DATA = /* glsl */ `
uniform highp sampler2D tInstances;
vec4 instanceData(float id, int k) {
  int i = int(id) * ${TEXELS} + k;
  return texelFetch(tInstances, ivec2(i % ${DATA_WIDTH}, i / ${DATA_WIDTH}), 0);
}
`

const OBJECT_VERTEX = /* glsl */ `
${VERTEX_HEAD}
${INSTANCE_DATA}
attribute vec4 uvA; // base, detail
attribute vec4 uvB; // dirt, crack
attribute vec2 uvLight;
attribute vec4 layers; // of the four, -1 for none
varying vec3 vWorld;
varying vec3 vNormalW;
varying vec4 vUvA;
varying vec4 vUvB;
varying vec3 vUvLight;
flat varying vec4 vLayers;
flat varying float vSun;
flat varying float vPlant;
void main() {
  float id = getIndirectIndex(gl_DrawID);
  mat4 placed = getBatchingMatrix(id);
  vec4 worldPosition = placed * vec4(position, 1.0);
  vec3 worldNormal = mat3(placed) * normal;
  vec4 rect = instanceData(id, 0);
  vec4 more = instanceData(id, 1);
  vWorld = worldPosition.xyz;
  vNormalW = worldNormal;
  vUvA = uvA;
  vUvB = uvB;
  vUvLight = vec3(rect.xy + uvLight * rect.zw, more.x);
  vLayers = layers;
  vSun = more.y;
  // A slab on the ground lies exactly in it: a little up, and in the depth buffer nearer the farther away it is, as the
  // ground's own shape gets coarser there
  float ground = max(more.w, 0.0);
  vPlant = max(-more.w, 0.0);
  worldPosition.y += ground * 0.03;
  ${VERTEX_TAIL}
  gl_Position.z += ground * projectionMatrix[3][2] * 0.006 * smoothstep(8.0, 80.0, gl_Position.w);
}
`

/** The game's static mesh shader (RaShaderSTM.fx) */
const OBJECT_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
uniform sampler2DArray tBase;
uniform sampler2DArray tDetail;
uniform sampler2DArray tNormal;
uniform sampler2DArray tDirt;
uniform sampler2DArray tCrack;
uniform sampler2DArray tLight; // two layers a page: sun, sky
uniform vec3 uStaticSun;
uniform vec3 uStaticSky;
uniform vec3 uSunDirection;
varying vec3 vWorld;
varying vec3 vNormalW;
varying vec4 vUvA;
varying vec4 vUvB;
varying vec3 vUvLight;
flat varying vec4 vLayers;
flat varying float vSun;
flat varying float vPlant;
uniform vec3 uTreeSun;
uniform vec3 uTreeAmbient;

/** The normal map's normal in the world. The tangent frame is from the screen's derivatives: the mesh's own is left out
 *  of the download */
vec3 bumped(vec3 n, vec2 uv, vec3 bump) {
  vec3 dx = dFdx(vWorld);
  vec3 dy = dFdy(vWorld);
  vec2 ux = dFdx(uv);
  vec2 uy = dFdy(uv);
  vec3 a = cross(dy, n);
  vec3 b = cross(n, dx);
  vec3 t = a * ux.x + b * uy.x;
  vec3 s = a * ux.y + b * uy.y;
  float scale = max(dot(t, t), dot(s, s));
  if (scale < 1e-20) return n;
  scale = inversesqrt(scale);
  // The image's green is up, v down
  return normalize(t * scale * bump.x - s * scale * bump.y + n * bump.z);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 normal = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  vec4 color = texture(tBase, vec3(vUvA.xy, vLayers.x));
  float gloss = 0.0;
  vec3 local = vec3(0.0, 0.0, 1.0);
  if (vLayers.y >= 0.0) {
    vec4 detail = texture(tDetail, vec3(vUvA.zw, vLayers.y));
    #ifdef CUTOUT
      if (detail.a < 0.5) discard;
    #endif
    color.rgb *= detail.rgb;
    #ifdef NORMAL_MAPS
      vec3 bump = texture(tNormal, vec3(vUvA.zw, vLayers.y)).rgb;
      local.xy = bump.rg * 2.0 - 1.0;
      local.z = sqrt(max(0.0, 1.0 - dot(local.xy, local.xy)));
      normal = bumped(normal, vUvA.zw, local);
      gloss = bump.b;
    #endif
  }
  if (vLayers.z >= 0.0) color.rgb *= texture(tDirt, vec3(vUvB.xy, vLayers.z)).rgb;
  if (vLayers.w >= 0.0) {
    vec4 crack = texture(tCrack, vec3(vUvB.zw, vLayers.w));
    color.rgb = mix(color.rgb, crack.rgb, crack.a);
  }
  float sun = vSun;
  float sky = 0.8;
  if (vUvLight.z >= 0.0) {
    sun = texture(tLight, vec3(vUvLight.xy, vUvLight.z * 2.0)).r;
    sky = texture(tLight, vec3(vUvLight.xy, vUvLight.z * 2.0 + 1.0)).r;
  }
  sun *= getShadowMask();
  // The sky's light comes from one side of the normal map, which is what shows a wall's bricks and rivets in the shade
  vec3 light = max(dot(normal, uSunDirection), 0.0) * sun * uStaticSun + sky * max(dot(local, vec3(0.78, 0.52, 0.65)), 0.0) * uStaticSky;
  // A tree's trunk (RaShaderTrunkSTMDetail.fx): the shade it stands in dims it as a whole, like its leaves
  if (vPlant > 0.5) light = vSun * (max(dot(normal, uSunDirection), 0.0) * vSun * getShadowMask() * uStaticSun + uStaticSky);
  color.rgb *= 2.0 * light;
  vec3 halfway = normalize(uSunDirection + normalize(cameraPosition - vWorld));
  color.rgb += pow(max(dot(normal, halfway), 0.0), 32.0) * sun * gloss * 0.95;
  gl_FragColor = vec4(gameToLinear(color.rgb), 1.0);
  ${FRAGMENT_TAIL}
}
`

const LEAF_VERTEX = /* glsl */ `
${VERTEX_HEAD}
${INSTANCE_DATA}
attribute vec2 uvA;
attribute float layers;
uniform float uTime;
varying vec2 vUvA;
varying vec3 vWorld;
varying vec3 vNormalW;
flat varying float vLayer;
flat varying float vSun;
void main() {
  float id = getIndirectIndex(gl_DrawID);
  mat4 placed = getBatchingMatrix(id);
  vec4 worldPosition = placed * vec4(position, 1.0);
  vec3 worldNormal = normalize(mat3(placed) * normal);
  vec4 more = instanceData(id, 1);
  float radius = more.z;
  // Wind: the crown leans, the leaves shake
  float lift = clamp(position.y / radius * 0.5 + 0.5, 0.0, 1.0);
  float phase = placed[3].x * 0.13 + placed[3].z * 0.17;
  worldPosition.xz += lift * lift * radius * 0.012 * vec2(sin(uTime * 1.1 + phase), cos(uTime * 0.9 + phase * 1.3));
  worldPosition.xyz += 0.025 * sin(uTime * 2.7 + position.zxy * 3.0 + phase);
  vUvA = uvA;
  vWorld = worldPosition.xyz;
  vNormalW = worldNormal;
  vLayer = layers;
  vSun = more.y;
  ${VERTEX_TAIL}
}
`

const LEAF_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
uniform sampler2DArray tLeaf;
uniform vec3 uTreeSun;
uniform vec3 uTreeAmbient;
uniform vec3 uSunDirection;
varying vec2 vUvA;
varying vec3 vWorld;
varying vec3 vNormalW;
flat varying float vLayer;
flat varying float vSun;
void main() {
  #include <logdepthbuf_fragment>
  vec4 color = texture(tLeaf, vec3(vUvA, vLayer), -0.8);
  // The game's alpha test, over the pixel's samples: smooth edges and no blending
  float alpha = clamp((color.a - ${LEAF_ALPHA}) / max(fwidth(color.a), 0.02) + 0.5, 0.0, 1.0);
  if (alpha < 0.05) discard;
  // RaShaderLeaf.fx: the light wraps around. The shade a plant stands in dims all of it, the sky's light too
  float lit = clamp((dot(normalize(vNormalW), uSunDirection) + 0.6) / 1.4, 0.0, 1.0);
  vec3 light = vSun * (uTreeSun * lit * vSun * getShadowMask() + uTreeAmbient);
  gl_FragColor = vec4(gameToLinear(color.rgb * light), alpha);
  ${FRAGMENT_TAIL}
}
`

interface Placed {
  template: Template
  position: Vector3
  row: number
  /** The instance in each group's batch, with its geometry near and far */
  parts: { batch: Batch; id: number; near: number; far: number }[]
  far: boolean
  visible: boolean
  /** One of the map builder's: only there for some ticks */
  built: BuiltObject | null
}

class Batch {
  readonly mesh: BatchedMesh
  readonly data: Float32Array<ArrayBuffer>
  readonly texture: DataTexture

  constructor(name: string, instances: number, geometry: BufferGeometry, ranges: Range[], material: ShaderMaterial) {
    const index = geometry.index!
    this.mesh = new BatchedMesh(instances, geometry.getAttribute('position').count, index.count, material)
    this.mesh.name = name
    for (const [firstVertex, vertices, firstIndex, indices] of ranges) {
      const part = new BufferGeometry()
      for (const [key, attribute] of Object.entries(geometry.attributes)) {
        const a = attribute as BufferAttribute
        part.setAttribute(key, new BufferAttribute(a.array.subarray(firstVertex * a.itemSize, (firstVertex + vertices) * a.itemSize), a.itemSize, a.normalized))
      }
      part.setIndex(new BufferAttribute(index.array.subarray(firstIndex, firstIndex + indices), 1))
      this.mesh.addGeometry(part)
    }
    this.mesh.sortObjects = false
    this.mesh.receiveShadow = true
    this.data = new Float32Array(DATA_WIDTH * Math.ceil((instances * TEXELS) / DATA_WIDTH) * 4)
    this.texture = new DataTexture(this.data, DATA_WIDTH, this.data.length / 4 / DATA_WIDTH, RGBAFormat, FloatType)
    this.texture.minFilter = this.texture.magFilter = NearestFilter
    this.texture.needsUpdate = true
    material.uniforms.tInstances = uniform(this.texture)
  }
}

export class StaticObjects {
  readonly meshes: Object3D[]
  /** For raycasts: without the leaves */
  readonly solid: Object3D[]
  /** Scales the distances of the levels of detail */
  detail = 1
  private readonly placed: Placed[]
  private readonly rows: Float32Array
  private readonly batches: Batch[]
  private readonly materials: ShaderMaterial[]
  private readonly textures: Texture[]
  private readonly time = uniform(0)
  private readonly eye = new Vector3()

  private constructor(placed: Placed[], rows: Float32Array, batches: Record<Group, Batch>, materials: Record<Group, ShaderMaterial>, textures: Texture[]) {
    this.placed = placed
    this.rows = rows
    this.batches = Object.values(batches)
    this.materials = Object.values(materials)
    this.textures = textures
    this.meshes = this.batches.map((b) => b.mesh)
    this.solid = [batches.solid.mesh, batches.cutout.mesh]
    materials.leaf.uniforms.uTime = this.time
  }

  /** `built`: the map builder's objects, of the level's templates */
  static async load(pack: ArenaPack, renderer: WebGLRenderer, built: BuiltObject[]) {
    const { meta } = pack
    const layers = (kind: LayerKind, options?: { repeat?: boolean; coverage?: number }) =>
      arrayTexture(pack, renderer, meta.sizes[kind], Array.from({ length: meta.layers[kind] }, (_, i) => ({ name: `${kind}${i}` })), options)
    const normalSize: [number, number] = [meta.sizes.detail[0] / 2, meta.sizes.detail[1] / 2]
    const pages = Array.from({ length: meta.lightmapPages }, (_, i) => [{ name: `objectSun${i}` }, { name: `objectSky${i}` }]).flat()
    const [solidGeometry, cutoutGeometry, leafGeometry, levelRows, base, detail, normal, dirt, crack, leaf, light] = await Promise.all([
      objectGeometry(pack, 'solid'),
      objectGeometry(pack, 'cutout'),
      objectGeometry(pack, 'leaf'),
      pack.floats('instances'),
      layers('base'),
      layers('detail'),
      arrayTexture(pack, renderer, normalSize, Array.from({ length: meta.layers.detail }, (_, i) => ({ name: `normal${i}` }))),
      layers('dirt'),
      layers('crack'),
      layers('leaf', { repeat: false, coverage: LEAF_ALPHA }),
      arrayTexture(pack, renderer, [2048, 2048], pages, { grey: true, repeat: false, mipmaps: false }),
    ])
    const vec = (v: number[]) => uniform(new Vector3(...(v as [number, number, number])))
    const sunDirection = vec(meta.sun.direction)
    const uniforms: Uniforms = {
      tBase: uniform(base),
      tDetail: uniform(detail),
      tNormal: uniform(normal),
      tDirt: uniform(dirt),
      tCrack: uniform(crack),
      tLight: uniform(light),
      uStaticSun: vec(meta.light.staticSun),
      uStaticSky: vec(meta.light.staticSky),
      uTreeSun: vec(meta.light.treeSun),
      uTreeAmbient: vec(meta.light.treeAmbient),
      uSunDirection: sunDirection,
    }
    const materials: Record<Group, ShaderMaterial> = {
      solid: arenaMaterial('arena-solid', { ...uniforms }, OBJECT_VERTEX, OBJECT_FRAGMENT, { defines: { NORMAL_MAPS: 1 }, side: FrontSide }),
      cutout: arenaMaterial('arena-cutout', { ...uniforms }, OBJECT_VERTEX, OBJECT_FRAGMENT, { defines: { CUTOUT: 1 }, side: DoubleSide }),
      leaf: arenaMaterial(
        'arena-leaf',
        { tLeaf: uniform(leaf), uTreeSun: uniforms.uTreeSun, uTreeAmbient: uniforms.uTreeAmbient, uSunDirection: sunDirection },
        LEAF_VERTEX, LEAF_FRAGMENT, { side: DoubleSide, alphaToCoverage: true }),
    }
    const rows = new Float32Array(levelRows.length + built.length * ROW)
    rows.set(levelRows)
    built.forEach((o, i) => rows.set(builtRow(o, meta.templates.findIndex((t) => t.name === o.template)), levelRows.length + i * ROW))
    const count = rows.length / ROW
    const geometries = { solid: solidGeometry, cutout: cutoutGeometry, leaf: leafGeometry }
    const groups = Object.keys(geometries) as Group[]
    const uses = (group: Group) => {
      let n = 0
      for (let i = 0; i < count; i++) if (meta.templates[rows[i * ROW]].near[group] !== undefined) n++
      return n
    }
    const batches = Object.fromEntries(groups.map((g) => [g, new Batch(`arena-${g}`, uses(g), geometries[g], meta[g], materials[g])])) as Record<Group, Batch>

    const matrix = new Matrix4()
    const placed: Placed[] = []
    for (let i = 0; i < count; i++) {
      const row = i * ROW
      const template = meta.templates[rows[row]]
      const m = rows.subarray(row + 1, row + 13)
      matrix.set(m[0], m[1], m[2], m[9], m[3], m[4], m[5], m[10], m[6], m[7], m[8], m[11], 0, 0, 0, 1)
      const parts: Placed['parts'] = []
      for (const group of groups) {
        const near = template.near[group]
        if (near === undefined) continue
        const batch = batches[group]
        const id = batch.mesh.addInstance(near)
        batch.mesh.setMatrixAt(id, matrix)
        parts.push({ batch, id, near, far: template.far[group] ?? near })
      }
      placed.push({ template, position: new Vector3(m[9], m[10], m[11]), row, parts, far: false, visible: true, built: built[i - levelRows.length / ROW] ?? null })
    }
    const objects = new StaticObjects(placed, rows, batches, materials, [base, detail, normal, dirt, crack, leaf, light])
    for (const p of placed) objects.write(p)
    return objects
  }

  /** The instance's texels: its lightmap's place, then page, sun, radius and what it is: 1 a slab in the ground, -1 a plant */
  private write(p: Placed) {
    const { rows } = this
    const at = p.row + (p.far ? FAR_LIGHTMAP : NEAR_LIGHTMAP)
    for (const { batch, id } of p.parts) {
      const i = id * TEXELS * 4
      batch.data.set(rows.subarray(at, at + 4), i)
      // Without a lightmap for this level there may be one for the other: better no light map than a wrong place
      batch.data.set([rows[at + 4], rows[p.row + SUN], p.template.radius, p.template.ground ? 1 : p.template.plant ? -1 : 0], i + 4)
      batch.texture.needsUpdate = true
    }
  }

  setNormalMaps(on: boolean) {
    const { defines } = this.materials[0]
    if ('NORMAL_MAPS' in defines === on) return
    if (on) defines.NORMAL_MAPS = 1
    else delete defines.NORMAL_MAPS
    this.materials[0].needsUpdate = true
  }

  update(camera: Camera, dt: number, tick: number) {
    this.time.value += dt
    camera.getWorldPosition(this.eye)
    for (const p of this.placed) {
      const { radius, plant } = p.template
      const distance = Math.max(0, this.eye.distanceTo(p.position) - radius) / this.detail
      const reach = plant ? 80 + radius * 9 : 60 + radius * 9
      const far = p.far ? distance > reach * 0.92 : distance > reach * 1.08
      // Smaller than a couple of pixels
      const visible = distance < radius * (p.visible ? 330 : 310) && (!p.built || standsAt(p.built, tick))
      if (far !== p.far) {
        p.far = far
        for (const { batch, id, near, far: farGeometry } of p.parts) batch.mesh.setGeometryIdAt(id, far ? farGeometry : near)
        this.write(p)
      }
      if (visible !== p.visible) {
        p.visible = visible
        for (const { batch, id } of p.parts) batch.mesh.setVisibleAt(id, visible)
      }
    }
  }

  dispose() {
    for (const b of this.batches) {
      b.mesh.dispose()
      b.texture.dispose()
    }
    for (const m of this.materials) m.dispose()
    for (const t of this.textures) t.dispose()
  }
}

/** An instance's row for an object that is not in the level: in the full sun, without lightmaps, as the game has it */
function builtRow(o: BuiltObject, template: number) {
  const e = builtMatrix(o).elements
  const none = [0, 0, 0, 0, -1]
  return [template, e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10], e[12], e[13], e[14], ...none, ...none, 1]
}

async function objectGeometry(pack: ArenaPack, group: Group) {
  const [columns, indexColumns] = await Promise.all([pack.ints(`${group}Vertices`), pack.ints(`${group}Indices`)])
  const geometry = new BufferGeometry()
  const interleave = (cols: number[], scale: number) => {
    const out = new Float32Array(columns[0].length * cols.length)
    cols.forEach((c, k) => {
      const column = columns[c]
      for (let i = 0; i < column.length; i++) out[i * cols.length + k] = column[i] * scale
    })
    return new BufferAttribute(out, cols.length)
  }
  geometry.setAttribute('position', interleave([0, 1, 2], POSITION_STEP))
  geometry.setAttribute('normal', octahedralNormals(columns[3], columns[4]))
  if (group === 'leaf') {
    geometry.setAttribute('uvA', interleave([5, 6], UV_STEP))
    geometry.setAttribute('layers', new BufferAttribute(Float32Array.from(columns[7]), 1))
  } else {
    geometry.setAttribute('uvA', interleave([5, 6, 7, 8], UV_STEP))
    geometry.setAttribute('uvB', interleave([9, 10, 11, 12], UV_STEP))
    geometry.setAttribute('uvLight', interleave([13, 14], LIGHTMAP_UV_STEP))
    const layers = new Int8Array(columns[0].length * 4)
    for (let k = 0; k < 4; k++) for (let i = 0; i < columns[0].length; i++) layers[i * 4 + k] = columns[15 + k][i]
    geometry.setAttribute('layers', new BufferAttribute(layers, 4))
  }
  geometry.setIndex(new BufferAttribute(readIndices(indexColumns[0], pack.meta[group]), 1))
  return geometry
}

/** Indices are stored as the distance below the highest one so far + 1, starting again in every geometry */
function readIndices(coded: Int32Array, ranges: Range[]) {
  const out = new Uint32Array(coded.length)
  for (const [, , first, count] of ranges) {
    let high = 0
    for (let i = first; i < first + count; i++) {
      out[i] = high - coded[i]
      if (coded[i] === 0) high++
    }
  }
  return out
}

function octahedralNormals(x: Int32Array, y: Int32Array) {
  const out = new Int8Array(x.length * 4)
  for (let i = 0; i < x.length; i++) {
    let nx = x[i] / 127
    let ny = y[i] / 127
    const nz = 1 - Math.abs(nx) - Math.abs(ny)
    if (nz < 0) {
      const t = nx
      nx = (1 - Math.abs(ny)) * (nx >= 0 ? 1 : -1)
      ny = (1 - Math.abs(t)) * (ny >= 0 ? 1 : -1)
    }
    const scale = 127 / Math.hypot(nx, ny, nz)
    out[i * 4] = Math.round(nx * scale)
    out[i * 4 + 1] = Math.round(ny * scale)
    out[i * 4 + 2] = Math.round(nz * scale)
  }
  return new BufferAttribute(out, 4, true)
}

const ROAD_VERTEX = /* glsl */ `
${VERTEX_HEAD}
attribute vec4 uvA;
attribute vec3 road; // alpha, the two layers
varying vec4 vUvA;
varying vec3 vWorld;
varying float vAlpha;
flat varying vec2 vLayers;
void main() {
  vec4 worldPosition = vec4(position, 1.0);
  vec3 worldNormal = vec3(0.0, 1.0, 0.0);
  vUvA = uvA;
  vWorld = position;
  vAlpha = road.x;
  vLayers = road.yz;
  ${VERTEX_TAIL}
}
`

/** RoadCompiled.fx */
const ROAD_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${TERRAIN_LIGHT}
uniform sampler2DArray tRoad;
uniform float uHalf;
uniform float uBlend;
uniform vec2 uFade;
varying vec4 vUvA;
varying vec3 vWorld;
varying float vAlpha;
flat varying vec2 vLayers;
void main() {
  #include <logdepthbuf_fragment>
  // The game clamps the first texture across the road
  vec4 a = texture(tRoad, vec3(clamp(vUvA.x, 0.002, 0.998), vUvA.y, vLayers.x));
  vec3 b = texture(tRoad, vec3(vUvA.zw, vLayers.y)).rgb;
  float alpha = a.a * vAlpha * (1.0 - smoothstep(uFade.x, uFade.y, distance(cameraPosition, vWorld)));
  if (alpha < 0.01) discard;
  vec3 color = mix(b, a.rgb, uBlend) * groundLight((vWorld.xz + uHalf) / (2.0 * uHalf), getShadowMask());
  gl_FragColor = vec4(gameToLinear(color), alpha);
  ${FRAGMENT_TAIL}
}
`

export async function loadRoads(pack: ArenaPack, renderer: WebGLRenderer, lightUniforms: Uniforms) {
  const { meta } = pack
  const [columns, coded, textures] = await Promise.all([
    pack.ints('roadVertices'),
    pack.ints('roadIndices'),
    arrayTexture(pack, renderer, [512, 512], Array.from({ length: meta.roads.layers }, (_, i) => ({ name: `road${i}` }))),
  ])
  const count = columns[0].length
  const position = new Float32Array(count * 3)
  const uvA = new Float32Array(count * 4)
  const road = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) position[i * 3 + k] = columns[k][i] * POSITION_STEP
    position[i * 3 + 1] += 0.03
    for (let k = 0; k < 4; k++) uvA[i * 4 + k] = columns[3 + k][i] * UV_STEP
    road[i * 3] = columns[7][i] / 255
    road[i * 3 + 1] = columns[8][i]
    road[i * 3 + 2] = columns[9][i]
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('uvA', new BufferAttribute(uvA, 4))
  geometry.setAttribute('road', new BufferAttribute(road, 3))
  geometry.setIndex(new BufferAttribute(readIndices(coded[0], [[0, count, 0, coded[0].length]]), 1))
  const material = arenaMaterial(
    'arena-roads',
    { ...lightUniforms, tRoad: uniform(textures), uHalf: uniform(meta.extent / 2), uBlend: uniform(meta.roads.blend), uFade: uniform([250, 420]) },
    ROAD_VERTEX, ROAD_FRAGMENT, { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 })
  const mesh = new Mesh(geometry, material)
  mesh.name = 'arena-roads'
  mesh.receiveShadow = true
  // Before every other transparent object, and before the sea
  mesh.renderOrder = -3
  return {
    mesh,
    dispose() {
      geometry.dispose()
      material.dispose()
      textures.dispose()
    },
  }
}
