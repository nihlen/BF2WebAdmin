import { ClampToEdgeWrapping, ExternalTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RedFormat, RepeatWrapping, RGBAFormat, Texture, type WebGLRenderer } from 'three'

// Reads what tools/arena-map writes: arena.json and the .bin files it indexes (tools/arena-map/pack.py has the codecs).

export type Vec = [number, number, number]

interface Section {
  file: string
  offset: number
  bytes: number
  codec: 'delta' | 'grid' | 'float' | 'webp'
  rows: number
  columns: number
  width: number
  size?: [number, number]
}

export interface Template {
  name: string
  radius: number
  plant: boolean
  /** A slab that lies in the ground: a helipad, a runway */
  ground?: boolean
  /** The geometry of each group (solid, cutout, leaf) it has, by level of detail */
  near: Partial<Record<Group, number>>
  far: Partial<Record<Group, number>>
}

export type Group = 'solid' | 'cutout' | 'leaf'
/** First vertex, vertices, first index, indices */
export type Range = [number, number, number, number]
export type LayerKind = 'base' | 'detail' | 'dirt' | 'crack' | 'leaf'

export interface ArenaMeta {
  version: number
  seaLevel: number
  extent: number
  heightStep: number
  outer: { cells: number; cell: number; heightStep: number }
  details: { top: number; side: [number, number] | null }[]
  /** The depth in metres that is white in the waterDepth image */
  waterDepth: number
  roads: { blend: number; fade: [number, number]; layers: number }
  lightmapPages: number
  templates: Template[]
  solid: Range[]
  cutout: Range[]
  leaf: Range[]
  layers: Record<LayerKind, number>
  sizes: Record<LayerKind, [number, number]>
  sky: { uOffset: number; horizonColor: string }
  sun: { direction: Vec; flare: Vec }
  light: Record<'terrainSun' | 'terrainSky' | 'staticSun' | 'staticSky' | 'treeSun' | 'treeAmbient', Vec>
  /** A thin haze to look across the map, and the game's own fog, behind which it draws nothing */
  fog: { color: string; density: number; game: { color: string; end: number } }
  /** Water.con; waves: the slices of the wave volume; cycle: seconds for ten rounds through it */
  water: { color: Vec; specular: [number, number, number, number]; power: number; scroll: [number, number]; cycle: number; waves: number }
  bounds: { min: Vec; max: Vec }
  files: { name: string; bytes: number }[]
  sections: Record<string, Section>
}

/** arena.json, or null when the map has no arena (a 404, or the web app's index.html for an unknown path) */
export async function loadMeta(base: string, signal: AbortSignal): Promise<ArenaMeta | null> {
  try {
    const response = await fetch(`${base}/arena.json`, { signal })
    if (!response.ok || !response.headers.get('content-type')?.includes('json')) return null
    const meta = (await response.json()) as ArenaMeta
    return meta.version === 3 ? meta : null
  } catch (e) {
    signal.throwIfAborted()
    console.warn('No arena', e)
    return null
  }
}

async function inflate(data: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export class ArenaPack {
  readonly meta: ArenaMeta
  private readonly files: Map<string, Uint8Array<ArrayBuffer>>

  private constructor(meta: ArenaMeta, files: Map<string, Uint8Array<ArrayBuffer>>) {
    this.meta = meta
    this.files = files
  }

  static async load(base: string, meta: ArenaMeta, onProgress: (loaded: number, total: number) => void, signal: AbortSignal) {
    const total = meta.files.reduce((sum, f) => sum + f.bytes, 0)
    let loaded = 0
    const files = new Map<string, Uint8Array<ArrayBuffer>>()
    await Promise.all(
      meta.files.map(async ({ name, bytes }) => {
        const response = await fetch(`${base}/${name}`, { signal })
        if (!response.ok || !response.body) throw new Error(`${name}: ${response.status}`)
        const data = new Uint8Array(bytes)
        let at = 0
        for (const reader = response.body.getReader(); ; ) {
          const { done, value } = await reader.read()
          if (done) break
          if (at + value.length > bytes) throw new Error(`${name}: longer than arena.json says`)
          data.set(value, at)
          at += value.length
          loaded += value.length
          onProgress(loaded, total)
        }
        if (at !== bytes) throw new Error(`${name}: ${at} of ${bytes} bytes`)
        files.set(name, data)
      }),
    )
    return new ArenaPack(meta, files)
  }

  private bytes(name: string) {
    const s = this.meta.sections[name]
    if (!s) throw new Error(`The arena has no ${name}`)
    return this.files.get(s.file)!.subarray(s.offset, s.offset + s.bytes)
  }

  /** A table of integers, one array per column */
  async ints(name: string): Promise<Int32Array[]> {
    const { rows, columns, width } = this.meta.sections[name]
    const raw = await inflate(this.bytes(name))
    const count = rows * columns
    return Array.from({ length: columns }, (_, c) => {
      const column = new Int32Array(rows)
      let value = 0
      for (let r = 0, i = c * rows; r < rows; r++, i++) {
        let z = 0
        for (let b = 0; b < width; b++) z |= raw[i + b * count] << (8 * b)
        value += (z >>> 1) ^ -(z & 1)
        column[r] = value
      }
      return column
    })
  }

  /** A grid of integers, row by row */
  async grid(name: string) {
    const { rows, columns, width } = this.meta.sections[name]
    const raw = await inflate(this.bytes(name))
    const count = rows * columns
    const out = new Int32Array(count)
    for (let r = 0, i = 0; r < rows; r++) {
      let left = 0
      for (let c = 0; c < columns; c++, i++) {
        let z = 0
        for (let b = 0; b < width; b++) z |= raw[i + b * count] << (8 * b)
        left += (z >>> 1) ^ -(z & 1)
        out[i] = left + (r > 0 ? out[i - columns] : 0)
      }
    }
    return out
  }

  async floats(name: string) {
    return new Float32Array((await inflate(this.bytes(name))).buffer)
  }

  image(name: string, options: ImageBitmapOptions = {}, crop?: [number, number, number, number]) {
    const blob = new Blob([this.bytes(name)], { type: 'image/webp' })
    const all: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none', ...options }
    return crop ? createImageBitmap(blob, ...crop, all) : createImageBitmap(blob, all)
  }

  /** A texture with the file's own (sRGB) numbers: the arena's shaders calculate in the game's gamma space */
  async texture(name: string, options: { grey?: boolean; repeat?: boolean; mipmaps?: boolean; anisotropy?: number } = {}) {
    const { grey = false, repeat = false, mipmaps = true, anisotropy = 8 } = options
    const texture = new Texture(await this.image(name))
    texture.colorSpace = NoColorSpace
    texture.format = grey ? RedFormat : RGBAFormat
    texture.flipY = false
    texture.unpackAlignment = 1
    texture.wrapS = texture.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping
    texture.generateMipmaps = mipmaps
    texture.minFilter = mipmaps ? LinearMipmapLinearFilter : LinearFilter
    texture.anisotropy = mipmaps ? anisotropy : 1
    texture.needsUpdate = true
    // The bitmap is not needed after the upload
    texture.onUpdate = () => {
      ;(texture.image as ImageBitmap | null)?.close()
      texture.onUpdate = null
    }
    return texture
  }
}

/** One layer: an image of the pack, or a part of one */
export interface LayerSource {
  name: string
  crop?: [number, number, number, number]
}

/**
 * A 2D array texture filled straight from images: three's DataArrayTexture would need every layer's pixels in one
 * JavaScript array first
 */
export async function arrayTexture(
  pack: ArenaPack,
  renderer: WebGLRenderer,
  size: [number, number],
  sources: LayerSource[],
  options: { grey?: boolean; repeat?: boolean; mipmaps?: boolean; coverage?: number } = {},
) {
  const { grey = false, repeat = true, mipmaps = true, coverage } = options
  const images = await Promise.all(sources.map((s) => pack.image(s.name, {}, s.crop)))
  const gl = renderer.getContext() as WebGL2RenderingContext
  const texture = gl.createTexture()
  const levels = mipmaps ? Math.floor(Math.log2(Math.max(...size))) + 1 : 1
  renderer.state.activeTexture(gl.TEXTURE0)
  renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, texture)
  const pixelStore = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_ALIGNMENT, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL]
  const before = pixelStore.map((p) => gl.getParameter(p) as number)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, grey ? gl.R8 : gl.RGBA8, size[0], size[1], images.length)
  images.forEach((image, i) => {
    if (image.width === size[0] && image.height === size[1]) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size[0], size[1], 1, grey ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, image)
    else stretchInto(gl, texture, i, size, image, grey)
    if (coverage !== undefined)
      coverageLevels(image, size, coverage).forEach(({ width, height, data }, k) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, k + 1, 0, 0, i, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, data))
    image.close()
  })
  const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, wrap)
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, wrap)
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  const anisotropic = gl.getExtension('EXT_texture_filter_anisotropic')
  if (anisotropic && mipmaps) gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisotropic.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, renderer.capabilities.getMaxAnisotropy()))
  if (mipmaps && coverage === undefined) gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
  pixelStore.forEach((p, i) => gl.pixelStorei(p, before[i]))
  renderer.state.unbindTexture()

  const external = new ExternalTexture(texture)
  // three leaves an external texture's object alone
  external.addEventListener('dispose', () => gl.deleteTexture(texture))
  return external
}

/**
 * A smaller image over the whole layer, stretched by the GPU. Not by createImageBitmap's resize: with premultiplyAlpha
 * 'none' Firefox (163) gives a resized image its red as its alpha, even one that keeps its size
 */
function stretchInto(gl: WebGL2RenderingContext, texture: WebGLTexture, layer: number, size: [number, number], image: ImageBitmap, grey: boolean) {
  const bound = [gl.TEXTURE_BINDING_2D, gl.READ_FRAMEBUFFER_BINDING, gl.DRAW_FRAMEBUFFER_BINDING].map((p) => gl.getParameter(p) as unknown)
  const scissor = gl.isEnabled(gl.SCISSOR_TEST)
  const small = gl.createTexture()
  const from = gl.createFramebuffer()
  const to = gl.createFramebuffer()
  gl.bindTexture(gl.TEXTURE_2D, small)
  gl.texImage2D(gl.TEXTURE_2D, 0, grey ? gl.R8 : gl.RGBA8, grey ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, image)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
  gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small, 0)
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to)
  gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, layer)
  gl.disable(gl.SCISSOR_TEST)
  gl.blitFramebuffer(0, 0, image.width, image.height, 0, 0, size[0], size[1], gl.COLOR_BUFFER_BIT, gl.LINEAR)
  if (scissor) gl.enable(gl.SCISSOR_TEST)
  gl.bindTexture(gl.TEXTURE_2D, bound[0] as WebGLTexture | null)
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound[1] as WebGLFramebuffer | null)
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bound[2] as WebGLFramebuffer | null)
  gl.deleteFramebuffer(from)
  gl.deleteFramebuffer(to)
  gl.deleteTexture(small)
}

/**
 * The smaller levels of a texture with holes. Halving averages the holes into the leaves: soon every pixel is under the
 * alpha test, or all are over it. Here the colour is the leaves' alone, and each level's alpha is scaled until as much of
 * it passes the test as of the first
 */
function coverageLevels(image: ImageBitmap, size: [number, number], threshold: number) {
  const canvas = new OffscreenCanvas(...size)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0, ...size)
  let [width, height] = size
  let source: ArrayLike<number> = context.getImageData(0, 0, width, height).data
  const share = (a: ArrayLike<number>, scale: number) => {
    let n = 0
    for (let i = 3; i < a.length; i += 4) if (a[i] * scale > threshold * 255) n++
    return n / (a.length / 4)
  }
  const target = share(source, 1)
  const levels: { width: number; height: number; data: Uint8Array }[] = []
  while (width > 1 || height > 1) {
    const w = Math.max(width >> 1, 1)
    const h = Math.max(height >> 1, 1)
    const next = new Float32Array(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4
        let r = 0, g = 0, b = 0, a = 0
        for (let k = 0; k < 4; k++) {
          const i = (Math.min(y * 2 + (k >> 1), height - 1) * width + Math.min(x * 2 + (k & 1), width - 1)) * 4
          const weight = source[i + 3] + 0.01
          r += source[i] * weight
          g += source[i + 1] * weight
          b += source[i + 2] * weight
          a += weight
        }
        next[o] = r / a
        next[o + 1] = g / a
        next[o + 2] = b / a
        next[o + 3] = a / 4
      }
    let low = 0.25
    let high = 8
    for (let k = 0; k < 9; k++) {
      const middle = (low + high) / 2
      if (share(next, middle) < target) low = middle
      else high = middle
    }
    const data = new Uint8Array(next.length)
    for (let i = 0; i < data.length; i++) data[i] = Math.min(i % 4 === 3 ? next[i] * high : next[i], 255)
    levels.push({ width: w, height: h, data })
    source = next
    width = w
    height = h
  }
  return levels
}
