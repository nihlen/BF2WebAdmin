import { type IUniform, ShaderChunk, ShaderMaterial, type ShaderMaterialParameters, type Texture, UniformsLib, UniformsUtils } from 'three'

// What the arena's materials share. BF2's shaders (Shaders/*.fx in the game's editor) multiply sRGB numbers: colour map x
// detail map x light x 2. The arena does the same sums on the same numbers, then hands three.js the linear colour.

export type Uniforms = Record<string, IUniform>

/**
 * The game's fog in three.js's place for it, for everything in the scene: a FogExp2 with a density below 0 is one that
 * grows with the cube of the distance and is complete at -1 / density (calcFog in RaCommon.fx with a fogStartEndAndBase
 * of 0/end/0). Nothing is drawn behind that, as in the game: a mountain there would stand out against the clouds. Other
 * densities are what they were
 */
export const gameFogDensity = (end: number) => -1 / end
const EXP2 = 'float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );'
const GAME_FOG = /* glsl */ `
  if (- fogDensity * vFogDepth >= 1.0) discard;
  float fogFactor = fogDensity < 0.0 ? pow(max(- fogDensity * vFogDepth, 0.0), 3.0) : 1.0 - exp(- fogDensity * fogDensity * vFogDepth * vFogDepth);`
if (ShaderChunk.fog_fragment.includes(EXP2)) ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(EXP2, GAME_FOG)
else if (!ShaderChunk.fog_fragment.includes(GAME_FOG)) throw new Error("three.js's fog has changed: arena-shading.ts")

export const GAME_TO_LINEAR = /* glsl */ `
/** The game clips at 1, which turns its sunlit sand into flat patches: roll off instead */
vec3 gameToLinear(vec3 c) {
  c = max(c, 0.0);
  c = mix(c, 0.75 + 0.25 * (1.0 - exp((0.75 - c) / 0.3)), vec3(greaterThan(c, vec3(0.75))));
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}
`

/** The light's shadow map is only for what moves (the helicopters): the map's own shadows are in its lightmaps */
export const FRAGMENT_HEAD = /* glsl */ `
#include <common>
#include <packing>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <logdepthbuf_pars_fragment>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
precision highp sampler2DArray;

${GAME_TO_LINEAR}`

export const FRAGMENT_TAIL = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
`

export const VERTEX_HEAD = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <shadowmap_pars_vertex>
`

/** After worldPosition (vec4) and worldNormal (vec3) are set */
export const VERTEX_TAIL = /* glsl */ `
  vec4 mvPosition = viewMatrix * worldPosition;
  vec3 transformedNormal = mat3(viewMatrix) * worldNormal;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <shadowmap_vertex>
  #include <fog_vertex>
`

export function arenaMaterial(name: string, uniforms: Uniforms, vertexShader: string, fragmentShader: string, parameters: ShaderMaterialParameters = {}) {
  return new ShaderMaterial({
    name,
    lights: true,
    fog: true,
    // The sums end in the colour to show, as in the game: the player's tone mapping is for what three.js lights
    toneMapped: false,
    uniforms: { ...UniformsUtils.clone(UniformsLib.lights), ...UniformsUtils.clone(UniformsLib.fog), ...uniforms },
    vertexShader,
    fragmentShader,
    ...parameters,
  })
}

export const uniform = <T,>(value: T): IUniform<T> => ({ value })

export function disposeTextures(textures: Iterable<Texture>) {
  for (const t of textures) t.dispose()
}
