import { type IUniform, ShaderMaterial, type ShaderMaterialParameters, type Texture, UniformsLib, UniformsUtils } from 'three'

// What the arena's materials share. BF2's shaders (Shaders/*.fx in the game's editor) multiply sRGB numbers: colour map x
// detail map x light x 2. The arena does the same sums on the same numbers, then hands three.js the linear colour.

export type Uniforms = Record<string, IUniform>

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

/** The game clips at 1, which turns its sunlit sand into flat patches: roll off instead */
vec3 gameToLinear(vec3 c) {
  // A little less colour in the evening light than the game has, which its dense haze hides there
  c = max(mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, 0.86), 0.0) * 0.96 + 0.012;
  c = mix(c, 0.62 + 0.38 * (1.0 - exp((0.62 - c) / 0.5)), vec3(greaterThan(c, vec3(0.62))));
  return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
}
`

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
