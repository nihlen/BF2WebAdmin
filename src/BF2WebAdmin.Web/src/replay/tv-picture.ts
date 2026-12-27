import {
  DataTexture, FramebufferTexture, LinearFilter, Mesh, NoBlending, OrthographicCamera, PlaneGeometry, RepeatWrapping, RGFormat, ShaderMaterial, Vector2, Vector4, type WebGLRenderer,
} from 'three'

// The game's TV effect over the finished picture: black and white, black becomes 0.16 and white 0.75, with grain. Drawn
// here and not as a CSS filter, which takes Firefox 80 ms a frame on a large canvas.

const NOISE = 256
/** The game's screen, which it stretches to the picture: a grain is 1.4 of its pixels wide and one high */
const SCREEN = [800, 600]
const GRAIN = [1.4, 1]
/** Milliseconds a pattern of grain stays */
const GRAIN_MS = 1000 / 60

export class TvPicture {
  private copy: FramebufferTexture | null = null
  private readonly noise = makeNoise()
  private readonly material = new ShaderMaterial({
    uniforms: { uPicture: { value: null }, uNoise: { value: this.noise }, uTiles: { value: new Vector2() }, uJump: { value: new Vector2() } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    // On the colours of the screen, as the game does
    fragmentShader: `
      uniform sampler2D uPicture, uNoise;
      uniform vec2 uTiles, uJump;
      varying vec2 vUv;
      void main() {
        float grey = dot(texture2D(uPicture, vUv).rgb, vec3(0.2126, 0.7152, 0.0722));
        grey = clamp((grey - 0.5) * 0.65 + 0.5, 0.0, 1.0) * 0.91;
        vec2 grain = texture2D(uNoise, vUv * uTiles + uJump).rg;
        gl_FragColor = vec4(vec3(grain.r + grey * (1.0 - grain.g)), 1.0);
      }`,
    depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false,
  })
  private readonly quad = new Mesh(new PlaneGeometry(2, 2), this.material)
  private readonly camera = new OrthographicCamera()
  private readonly viewport = new Vector4()
  private readonly corner = new Vector2()
  private lastJump = 0

  constructor() {
    this.quad.frustumCulled = false
  }

  /** After the scene is drawn on the screen, over the part of it that was drawn (the viewport). moving: the replay plays; the grain stands still with it */
  render(renderer: WebGLRenderer, moving: boolean) {
    const { z: width, w: height } = renderer.getCurrentViewport(this.viewport)
    if (this.copy?.image.width !== width || this.copy.image.height !== height) {
      this.copy?.dispose()
      this.copy = new FramebufferTexture(width, height)
    }
    renderer.copyFramebufferToTexture(this.copy, this.corner.set(this.viewport.x, this.viewport.y))
    const { uPicture, uTiles, uJump } = this.material.uniforms
    uPicture.value = this.copy
    // Past 16:9 or taller than 4:3 only the picture's middle is the game's screen, as for its HUD
    const w = (NOISE * GRAIN[0] * Math.min(width, (height * 16) / 9)) / SCREEN[0]
    const h = (NOISE * GRAIN[1] * Math.min(height, (width * 3) / 4)) / SCREEN[1]
    uTiles.value.set(width / w, height / h)
    const now = performance.now()
    if (moving && now - this.lastJump >= GRAIN_MS - 1) {
      this.lastJump = now
      uJump.value.set(Math.random(), Math.random())
    }
    const { autoClear } = renderer
    renderer.autoClear = false
    renderer.render(this.quad, this.camera)
    renderer.autoClear = autoClear
  }

  dispose() {
    this.copy?.dispose()
    this.noise.dispose()
    this.material.dispose()
    this.quad.geometry.dispose()
  }
}

/** Black and white of different strength: how much white it adds, and how much of the picture it covers */
function makeNoise() {
  const data = new Uint8Array(NOISE * NOISE * 2)
  for (let i = 0; i < data.length; i += 2) {
    const value = Math.random() * 2 - 1
    data[i + 1] = Math.abs(value) * 16
    data[i] = value > 0 ? data[i + 1] : 0
  }
  const texture = new DataTexture(data, NOISE, NOISE, RGFormat)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.minFilter = texture.magFilter = LinearFilter
  texture.needsUpdate = true
  return texture
}
