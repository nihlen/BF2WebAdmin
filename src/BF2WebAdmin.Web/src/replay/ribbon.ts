import { BufferAttribute, BufferGeometry, Color, type ColorRepresentation, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, type Vector3, Vector2 } from 'three'

// A screen-space wide polyline that fades along its length: flight trails, missile paths, aim lines and sweeps. One draw
// call and one buffer update a frame each.

const resolution = new Vector2(1, 1)

/** The canvas size in CSS pixels, shared by every ribbon */
export const setRibbonResolution = (width: number, height: number) => resolution.set(Math.max(width, 1), Math.max(height, 1))

const vertexShader = /* glsl */ `
attribute vec3 before;
attribute vec3 after;
attribute float side;
attribute float along;
uniform float width;
uniform vec2 resolution;
varying float vAlong;
varying float vSide;

const float NEAR = 0.6;

void main() {
  vAlong = along;
  vSide = side;
  vec3 p = (modelViewMatrix * vec4(position, 1.0)).xyz;
  vec3 a = (modelViewMatrix * vec4(before, 1.0)).xyz;
  vec3 b = (modelViewMatrix * vec4(after, 1.0)).xyz;
  // A point behind the camera moves along the line to the near plane, towards the neighbour in front of it
  if (p.z > -NEAR) {
    if (b.z < -NEAR) p = mix(p, b, (-NEAR - p.z) / (b.z - p.z));
    else if (a.z < -NEAR) p = mix(p, a, (-NEAR - p.z) / (a.z - p.z));
    else { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  }
  if (a.z > -NEAR) a = p + (a - p) * clamp((-NEAR - p.z) / min(a.z - p.z, -1e-5) * -1.0, 0.0, 1.0);
  if (b.z > -NEAR) b = p + (b - p) * clamp((-NEAR - p.z) / min(b.z - p.z, -1e-5) * -1.0, 0.0, 1.0);
  vec4 clip = projectionMatrix * vec4(p, 1.0);
  vec4 clipA = projectionMatrix * vec4(a, 1.0);
  vec4 clipB = projectionMatrix * vec4(b, 1.0);
  vec2 sa = clipA.xy / max(clipA.w, 1e-4) * resolution;
  vec2 sb = clipB.xy / max(clipB.w, 1e-4) * resolution;
  vec2 dir = sb - sa;
  dir = dot(dir, dir) > 1e-6 ? normalize(dir) : vec2(1.0, 0.0);
  clip.xy += vec2(-dir.y, dir.x) * side * width / resolution * clip.w;
  gl_Position = clip;
}`

const fragmentShader = /* glsl */ `
uniform vec3 color;
uniform float opacity;
uniform float fade;
uniform float dash;
varying float vAlong;
varying float vSide;
void main() {
  float alpha = opacity * mix(1.0, vAlong * vAlong, fade) * smoothstep(1.0, 0.65, abs(vSide));
  if (dash > 0.0 && fract(vAlong * dash) > 0.55) discard;
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}`

export type RibbonOptions = { width?: number; opacity?: number; fade?: number; dash?: number; depthTest?: boolean; order?: number }

export class Ribbon {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>
  private readonly capacity: number
  private readonly position: BufferAttribute
  private readonly before: BufferAttribute
  private readonly after: BufferAttribute
  private readonly along: BufferAttribute

  constructor(color: ColorRepresentation, capacity: number, { width = 2.5, opacity = 0.9, fade = 0, dash = 0, depthTest = true, order = 10 }: RibbonOptions = {}) {
    this.capacity = capacity
    const attribute = (size: number) => new BufferAttribute(new Float32Array(capacity * 2 * size), size).setUsage(DynamicDrawUsage)
    this.position = attribute(3)
    this.before = attribute(3)
    this.after = attribute(3)
    this.along = attribute(1)
    const side = new Float32Array(capacity * 2)
    const index: number[] = []
    for (let i = 0; i < capacity; i++) {
      side[i * 2] = -1
      side[i * 2 + 1] = 1
      if (i < capacity - 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3)
    }
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', this.position)
    geometry.setAttribute('before', this.before)
    geometry.setAttribute('after', this.after)
    geometry.setAttribute('along', this.along)
    geometry.setAttribute('side', new BufferAttribute(side, 1))
    geometry.setIndex(index)
    geometry.setDrawRange(0, 0)
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: { color: { value: new Color(color) }, opacity: { value: opacity }, fade: { value: fade }, dash: { value: dash }, width: { value: width }, resolution: { value: resolution } },
        transparent: true,
        depthWrite: false,
        depthTest,
        side: DoubleSide,
      }),
    )
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = order
  }

  set color(color: ColorRepresentation) {
    ;(this.mesh.material.uniforms.color.value as Color).set(color)
  }

  set opacity(opacity: number) {
    this.mesh.material.uniforms.opacity.value = opacity
  }

  /** Oldest first: the fade runs towards the first point */
  setPoints(points: ArrayLike<Vector3>, count = points.length) {
    const n = Math.min(count, this.capacity)
    const { geometry } = this.mesh
    if (n < 2) {
      geometry.setDrawRange(0, 0)
      return
    }
    for (let i = 0; i < n; i++) {
      const p = points[i]
      const a = points[Math.max(i - 1, 0)]
      const b = points[Math.min(i + 1, n - 1)]
      for (const v of [i * 2, i * 2 + 1]) {
        this.position.setXYZ(v, p.x, p.y, p.z)
        this.before.setXYZ(v, a.x, a.y, a.z)
        this.after.setXYZ(v, b.x, b.y, b.z)
        this.along.setX(v, i / (n - 1))
      }
    }
    for (const attribute of [this.position, this.before, this.after, this.along]) attribute.needsUpdate = true
    geometry.setDrawRange(0, (n - 1) * 6)
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
