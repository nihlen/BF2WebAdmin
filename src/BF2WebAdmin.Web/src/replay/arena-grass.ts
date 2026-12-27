import { BufferAttribute, type Camera, DoubleSide, InstancedBufferGeometry, Mesh, NearestFilter, Vector3 } from 'three'
import type { ArenaPack } from './arena-pack'
import { arenaMaterial, FRAGMENT_HEAD, FRAGMENT_TAIL, uniform, VERTEX_HEAD, VERTEX_TAIL } from './arena-shading'
import { HEIGHT_AT, TERRAIN_LIGHT, type Terrain } from './arena-terrain'

// The game's undergrowth: tufts of grass around the camera, where the level's Undergrowth.raw has them. The vertex shader
// places them, on a grid that moves with the camera in whole cells.

const SPACING = 0.75
/** Metres the grass reaches; the game's own is 50 */
const RADIUS = 60
const SIDE = Math.ceil((RADIUS * 2) / SPACING)

const GRASS_VERTEX = /* glsl */ `
${VERTEX_HEAD}
${HEIGHT_AT}
uniform sampler2D tCover;
uniform vec3 uEye;
uniform float uTime;
varying vec2 vUv;
varying vec2 vMap;

vec2 random(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.xx + a.yz) * a.zy);
}

void main() {
  vec2 cell = floor(uEye.xz / ${SPACING.toFixed(2)}) + vec2(gl_InstanceID % ${SIDE}, gl_InstanceID / ${SIDE}) - ${(SIDE / 2).toFixed(1)};
  vec2 r = random(cell + 4096.0);
  vec2 s = random(cell.yx + 9001.0);
  vec2 root = (cell + r) * ${SPACING.toFixed(2)};
  float cover = texelFetch(tCover, ivec2(clamp((root + uHalf) / uStep + 0.5, vec2(0.0), vec2(textureSize(tCover, 0) - 1))), 0).r;
  float size = cover < 0.25 ? 0.0 : (cover > 0.75 || s.x > 0.88 ? 0.8 : 0.55) * (0.75 + 0.5 * s.y);
  size *= clamp((${RADIUS.toFixed(1)} - distance(vec3(root.x, heightAt(root), root.y), uEye)) * 0.08, 0.0, 1.0);
  float angle = r.x * 6.2832;
  vec3 local = position * size;
  local.xz = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * local.xz;
  vec2 at = root + local.xz;
  // Each tuft leans in gusts that cross the field
  at += position.y * position.y * size * 0.12 * vec2(sin(uTime * 1.7 + root.x * 0.35), cos(uTime * 1.3 + root.y * 0.3));
  vec4 worldPosition = vec4(at.x, heightAt(root + local.xz) + local.y - 0.03, at.y, 1.0);
  vec3 worldNormal = vec3(0.0, 1.0, 0.0);
  // One of the atlas's three tufts
  float kind = cover > 0.75 ? 1.0 : s.x > 0.88 ? 2.0 : 0.0;
  vUv = vec2((kind + uv.x * 0.98 + 0.01) / 3.0, 1.0 - uv.y);
  // Every corner has the light of the ground under it: a tuft is as bright as the lawn, also at a shadow's edge
  vMap = (root + local.xz + uHalf) / (2.0 * uHalf);
  ${VERTEX_TAIL}
}
`

/** Undergrowth.fx: the ground's own colour and light on a grey texture */
const GRASS_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${TERRAIN_LIGHT}
uniform sampler2D tGrass;
uniform sampler2D tColor;
varying vec2 vUv;
varying vec2 vMap;
void main() {
  #include <logdepthbuf_fragment>
  vec4 color = texture2D(tGrass, vUv);
  if (color.a < 0.3) discard;
  color.rgb *= 2.0 * texture2D(tColor, vMap).rgb * groundLight(vMap, getShadowMask());
  gl_FragColor = vec4(gameToLinear(color.rgb), 1.0);
  ${FRAGMENT_TAIL}
}
`

export async function loadGrass(pack: ArenaPack, terrain: Terrain) {
  const [grass, cover] = await Promise.all([pack.texture('grass'), pack.texture('cover', { grey: true, mipmaps: false })])
  cover.minFilter = cover.magFilter = NearestFilter
  // Three crossed cards, 1 m high
  const position: number[] = []
  const uv: number[] = []
  const index: number[] = []
  for (let i = 0; i < 3; i++) {
    const x = Math.cos((i * Math.PI) / 3) * 0.75
    const z = Math.sin((i * Math.PI) / 3) * 0.75
    index.push(...[0, 1, 2, 2, 1, 3].map((k) => i * 4 + k))
    for (const [side, y] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) {
      position.push(x * side, y, z * side)
      uv.push(side / 2 + 0.5, y)
    }
  }
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2))
  geometry.setIndex(index)
  geometry.instanceCount = SIDE * SIDE
  const time = uniform(0)
  const { tHeights, tColor, uEye, uHalf, uStep } = terrain.uniforms
  const material = arenaMaterial(
    'arena-grass',
    { ...terrain.lightUniforms, tHeights, tColor, uEye, uHalf, uStep, tGrass: uniform(grass), tCover: uniform(cover), uTime: time },
    GRASS_VERTEX, GRASS_FRAGMENT, { side: DoubleSide })
  const mesh = new Mesh(geometry, material)
  mesh.name = 'arena-grass'
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  mesh.raycast = () => {}
  const eye = new Vector3()
  return {
    mesh,
    /** Set by setQuality */
    enabled: true,
    update(camera: Camera, dt: number, ground: (x: number, z: number) => number) {
      time.value += dt
      camera.getWorldPosition(eye)
      mesh.visible = this.enabled && eye.y - ground(eye.x, eye.z) < RADIUS
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      grass.dispose()
      cover.dispose()
    },
  }
}
