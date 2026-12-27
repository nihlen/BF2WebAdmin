import { BackSide, Mesh, PlaneGeometry, ShaderMaterial, SphereGeometry, type Texture, Vector3, type WebGLRenderer } from 'three'
import { type ArenaPack, arrayTexture } from './arena-pack'
import { arenaMaterial, FRAGMENT_HEAD, FRAGMENT_TAIL, uniform, VERTEX_HEAD, VERTEX_TAIL } from './arena-shading'

const SKY_RADIUS = 18000
/** The sun in the terrain's lightmap where nothing shades the sea */
const OPEN_SEA_SUN = '0.365'

/** The sky's panorama: BF2's dome has the horizon at the image's bottom row and the zenith at the top */
const SKY_LOOKUP = /* glsl */ `
uniform sampler2D tSkydome;
uniform float uSkyOffset;
vec3 skyColor(vec3 d, float level) {
  // three.js's z is the game's -z
  float u = uSkyOffset + atan(-d.z, d.x) * 0.15915494;
  float v = 1.0 - clamp(asin(clamp(d.y, -1.0, 1.0)) * 0.63661977, 0.004, 0.998);
  return textureLod(tSkydome, vec2(u, v), level).rgb;
}
`

const SKY_VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const SKY_FRAGMENT = /* glsl */ `
#include <common>
#include <dithering_pars_fragment>
${SKY_LOOKUP}
uniform vec3 uHorizon;
uniform vec3 uFlare;
varying vec3 vDirection;
void main() {
  vec3 d = normalize(vDirection);
  vec3 color = mix(uHorizon, skyColor(d, 0.0), smoothstep(-0.005, 0.12, d.y));
  float sun = max(dot(d, uFlare), 0.0);
  color += vec3(1.0, 0.95, 0.85) * (pow(sun, 9000.0) * 0.6 + pow(sun, 350.0) * 0.12);
  // A sky of 8 bit steps shows bands
  color += (rand(gl_FragCoord.xy) - 0.5) / 200.0;
  color = clamp(color, 0.0, 1.0);
  gl_FragColor = vec4(mix(pow((color + 0.055) / 1.055, vec3(2.4)), color / 12.92, vec3(lessThanEqual(color, vec3(0.04045)))), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

const WATER_VERTEX = /* glsl */ `
${VERTEX_HEAD}
varying vec3 vWorld;
void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vec3 worldNormal = vec3(0.0, 1.0, 0.0);
  vWorld = worldPosition.xyz;
  ${VERTEX_TAIL}
}
`

/**
 * RaShaderWaterBase.fx (Water3D): the level's colour with 40% of what the waves mirror, and the sun on them. The normal map
 * is nearly flat, so its wide highlight is what lights up half the sea towards the sun
 */
const WATER_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${SKY_LOOKUP}
uniform sampler2DArray tWaves;
uniform sampler2D tDepth;
uniform sampler2D tSun;
uniform vec3 uWater;
uniform vec4 uSpecular;
uniform float uPower;
uniform vec3 uSunDirection;
uniform vec2 uScroll;
uniform float uCycle;
uniform float uSlices;
uniform float uHalf;
uniform float uDepth;
uniform float uTime;
varying vec3 vWorld;

/** The wave volume, blended between its slices. three.js's z is the game's -z */
vec3 waves(vec2 p) {
  float cycle = uTime / uCycle;
  vec2 uv = vec2(p.x, -p.y) / vec2(29.13, 31.81) + uScroll * cycle;
  float slice = (cycle * 10.0 + uv.x * 0.7 + uv.y * 1.13) * uSlices - 0.5;
  float under = floor(slice);
  vec3 n = mix(texture(tWaves, vec3(uv, mod(under, uSlices))).rgb, texture(tWaves, vec3(uv, mod(under + 1.0, uSlices))).rgb, slice - under) * 2.0 - 1.0;
  return vec3(n.xy, -n.z);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 view = normalize(vWorld - cameraPosition);
  vec3 mirrored = normalize(reflect(view, waves(vWorld.xz)));

  vec2 uv = (vWorld.xz + uHalf) / (2.0 * uHalf);
  vec2 edge = min(uv, 1.0 - uv);
  float inside = smoothstep(0.0, 0.02, min(edge.x, edge.y));
  float depth = mix(1.0, texture2D(tDepth, uv).r, inside) * uDepth; // metres
  // The terrain's lightmap; around the level the light of its open sea
  float lit = mix(${OPEN_SEA_SUN}, texture2D(tSun, uv).r, inside) * getShadowMask();

  mirrored.y = abs(mirrored.y);
  vec3 color = mix(uWater, skyColor(mirrored, 1.0), 0.4 - (1.0 - min(lit + 0.75, 1.0)));
  color += uSpecular.rgb * uSpecular.a * pow(max(dot(mirrored, uSunDirection), 0.0), uPower) * lit;
  // The game's own water ends in steps at the shore: this one gets clear there
  gl_FragColor = vec4(gameToLinear(color), 1.0 - exp(-depth * 1.6));
  ${FRAGMENT_TAIL}
}
`

/** The sky dome, to keep around the camera, and the sea that mirrors it */
export async function loadSkyAndWater(pack: ArenaPack, renderer: WebGLRenderer, sunMap: Texture) {
  const { meta } = pack
  const [skydome, waves, depth] = await Promise.all([pack.texture('skydome', { repeat: true }), arrayTexture(pack, renderer, meta.sections.waves0.size!, Array.from({ length: meta.water.waves }, (_, i) => ({ name: `waves${i}` }))), pack.texture('waterDepth', { grey: true })])
  const flare = uniform(new Vector3(...meta.sun.flare))
  const skyUniforms = { tSkydome: uniform(skydome), uSkyOffset: uniform(meta.sky.uOffset) }
  const channels = [1, 3, 5].map((i) => parseInt(meta.sky.horizonColor.slice(i, i + 2), 16) / 255)
  const skyMaterial = new ShaderMaterial({
    name: 'arena-sky',
    uniforms: { ...skyUniforms, uFlare: flare, uHorizon: uniform(new Vector3(channels[0], channels[1], channels[2])) },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: BackSide,
    depthWrite: false,
    toneMapped: false,
  })
  const sky = new Mesh(new SphereGeometry(SKY_RADIUS, 48, 32), skyMaterial)
  sky.name = 'arena-sky'
  sky.frustumCulled = false
  sky.renderOrder = -10

  const time = uniform(0)
  const waterMaterial = arenaMaterial(
    'arena-water',
    {
      ...skyUniforms,
      tWaves: uniform(waves),
      tDepth: uniform(depth),
      tSun: uniform(sunMap),
      uWater: uniform(new Vector3(...meta.water.color)),
      uSpecular: uniform(meta.water.specular),
      uPower: uniform(meta.water.power),
      uSunDirection: uniform(new Vector3(...meta.sun.direction)),
      uScroll: uniform(meta.water.scroll),
      uCycle: uniform(meta.water.cycle),
      uSlices: uniform(meta.water.waves),
      uHalf: uniform(meta.extent / 2),
      uDepth: uniform(meta.waterDepth),
      uTime: time,
    },
    WATER_VERTEX, WATER_FRAGMENT, { transparent: true })
  const water = new Mesh(new PlaneGeometry(36000, 36000, 24, 24), waterMaterial)
  water.name = 'arena-water'
  water.rotation.x = -Math.PI / 2
  water.position.y = meta.seaLevel
  water.receiveShadow = true
  // First of the transparent objects (after the roads) and writing depth: what is drawn later is hidden behind the sea
  water.renderOrder = -1
  return {
    sky,
    water,
    time,
    dispose() {
      for (const m of [sky, water]) m.geometry.dispose()
      skyMaterial.dispose()
      waterMaterial.dispose()
      for (const t of [skydome, waves, depth]) t.dispose()
    },
  }
}
