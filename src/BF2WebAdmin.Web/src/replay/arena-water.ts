import { BackSide, Mesh, PlaneGeometry, ShaderMaterial, SphereGeometry, type Texture, Vector3 } from 'three'
import type { ArenaPack } from './arena-pack'
import { arenaMaterial, FRAGMENT_HEAD, FRAGMENT_TAIL, uniform, VERTEX_HEAD, VERTEX_TAIL } from './arena-shading'

const SKY_RADIUS = 18000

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

const WATER_FRAGMENT = /* glsl */ `
${FRAGMENT_HEAD}
${SKY_LOOKUP}
uniform sampler2D tWaves;
uniform sampler2D tDepth;
uniform sampler2D tSun;
uniform vec3 uWater;
uniform vec4 uSpecular;
uniform vec3 uFlare;
uniform float uHalf;
uniform float uDepth;
uniform float uTime;
varying vec3 vWorld;

vec2 waves(vec2 p) {
  return texture2D(tWaves, p).xy * 2.0 - 1.0;
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 toEye = cameraPosition - vWorld;
  float far = length(toEye);
  vec3 view = toEye / far;
  vec2 p = vWorld.xz;
  // Three sizes of waves, turned against each other so their tiling does not line up; ripples fade out first
  vec2 q = mat2(0.8, 0.6, -0.6, 0.8) * p;
  vec2 r = mat2(0.28, 0.96, -0.96, 0.28) * p;
  float calm = 1.0 / (1.0 + far / 700.0);
  vec2 slope = 0.8 * waves(p / 61.0 + uTime * vec2(0.011, 0.007)) * smoothstep(5000.0, 600.0, far)
    + 0.7 * waves(q / 19.0 + uTime * vec2(-0.017, 0.026))
    + 0.5 * waves(r / 5.3 + uTime * vec2(0.06, -0.045)) * smoothstep(260.0, 20.0, far);
  // Calmer and rougher patches, or the tiling shows from high up
  slope *= 0.75 + 1.1 * abs(waves(p / 397.0).x + waves(q / 263.0).y);
  // Waves smaller than a pixel only make the reflection rougher
  vec3 normal = normalize(vec3(slope.x * 0.4 * calm, 1.0, slope.y * 0.4 * calm));

  vec2 uv = (p + uHalf) / (2.0 * uHalf);
  vec2 edge = min(uv, 1.0 - uv);
  float inside = smoothstep(0.0, 0.02, min(edge.x, edge.y));
  float depth = mix(1.0, texture2D(tDepth, uv).r, inside) * uDepth; // metres
  float lit = mix(1.0, smoothstep(0.05, 0.3, texture2D(tSun, uv).r), inside) * getShadowMask();

  float facing = max(dot(normal, view), 0.0);
  float fresnel = 0.03 + 0.97 * pow(1.0 - facing, 5.0);
  vec3 mirrored = reflect(-view, normal);
  mirrored.y = abs(mirrored.y) + 0.02;
  vec3 sky = skyColor(normalize(mirrored), 3.5);
  vec3 deep = uWater * mix(0.9, 1.12, lit) + vec3(0.0, 0.03, 0.035);
  // The game mixes in 40% of its environment map from every angle
  vec3 color = mix(deep, sky, clamp(0.16 + fresnel * 0.8, 0.0, 1.0));
  float glint = pow(max(dot(normalize(mirrored), uFlare), 0.0), mix(60.0, 420.0, calm));
  color += uSpecular.rgb * glint * lit * 0.9;
  // Foam where the waves run out on the shore
  float shore = depth * 1.7 + slope.x * 0.35 + 0.25 * sin(uTime * 0.8 + p.x * 0.11 + p.y * 0.07);
  float foam = smoothstep(0.35, 0.6, shore) * (1.0 - smoothstep(0.6, 1.3, shore));
  color = mix(color, vec3(0.72, 0.74, 0.72) * mix(0.6, 1.0, lit), foam * 0.35);
  float alpha = clamp(max(smoothstep(0.0, 1.0, 1.0 - exp(-depth * 1.1)) * 0.97, foam * 0.4) + fresnel * smoothstep(0.0, 0.4, depth) * 0.4, 0.0, 1.0);
  gl_FragColor = vec4(gameToLinear(color), alpha);
  ${FRAGMENT_TAIL}
}
`

/** The sky dome, to keep around the camera, and the sea that mirrors it */
export async function loadSkyAndWater(pack: ArenaPack, sunMap: Texture) {
  const { meta } = pack
  const [skydome, waves, depth] = await Promise.all([pack.texture('skydome', { repeat: true }), pack.texture('waves', { repeat: true }), pack.texture('waterDepth', { grey: true })])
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
      uFlare: flare,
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
