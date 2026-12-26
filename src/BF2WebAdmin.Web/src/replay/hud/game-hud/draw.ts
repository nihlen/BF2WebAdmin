import { TICK_RATE } from '../../types'
import { type Box, type Condition, css, type GameHudAssets, type HudNode } from './assets'
import type { GameHudValues } from './values'

// Draws the game's HUD on two canvases the size of the picture: `glow` is added to it (the cockpit's green light), `plain`
// lies over it. Everything is laid out in the game's 800x600 and stretched to the picture, as the game does.

const LOW = 0.3
const NOISE = 256
const FEED_TICKS = 0.7 * TICK_RATE

export class GameHudPainter {
  private readonly assets: GameHudAssets
  private readonly glow: CanvasRenderingContext2D
  private readonly plain: CanvasRenderingContext2D
  private noise: HTMLCanvasElement | null = null
  private clean = true

  constructor(assets: GameHudAssets, glow: HTMLCanvasElement, plain: HTMLCanvasElement) {
    this.assets = assets
    this.glow = glow.getContext('2d')!
    this.plain = plain.getContext('2d')!
  }

  clear() {
    if (this.clean) return
    for (const c of [this.glow, this.plain]) {
      c.resetTransform()
      c.clearRect(0, 0, c.canvas.width, c.canvas.height)
    }
    this.clean = true
  }

  /**
   * width and height: the picture's, in CSS pixels; bottom: how far above its lower edge the bars' block ends;
   * scan: the TV picture is black and white
   */
  draw(values: GameHudValues, tick: number, width: number, height: number, ratio: number, bottom: number, scan: boolean) {
    this.clear()
    this.clean = false
    const { layout } = this.assets
    const { heli } = values
    // The game stretches to any width; past 16:9 or taller than 4:3 only the picture's middle has the HUD
    const w = Math.min(width, (height * 16) / 9)
    const h = Math.min(height, (width * 3) / 4)
    const x = (width - w) / 2
    const y = (height - h) / 2
    const sx = (w / layout.size[0]) * ratio
    const sy = (h / layout.size[1]) * ratio
    const place = (c: CanvasRenderingContext2D, dx = 0, dy = 0) => {
      c.setTransform(sx, 0, 0, sy, x * ratio + dx * sx, y * ratio + dy * sy)
      c.globalCompositeOperation = c === this.glow ? 'lighter' : 'source-over'
    }
    place(this.glow)
    place(this.plain)
    if (values.part === 'tv') {
      if (scan) this.scan(tick, width * ratio, height * ratio, sx, sy)
      place(this.plain)
      if (w < width || h < height) this.surround(x, y, w, h, ratio)
      place(this.plain)
      // The cursor moves over the whole picture, in shares of its height
      const { cursor } = values
      const at: [number, number] | null = cursor && [layout.size[0] / 2 + (cursor.x * height * ratio) / sx, layout.size[1] / 2 + (cursor.y * height * ratio) / sy]
      for (const node of heli.tv) this.node(this.plain, node, values, tick, at)
    } else for (const node of heli[values.part]) this.node(this.glow, node, values, tick, null)

    // The bars at the bottom keep their size and place, over the player's controls
    const lift = (y + h - height + bottom) / (sy / ratio)
    for (const [corner, nodes] of [[layout.left, heli.left], [layout.right, layout.right_nodes]] as const) {
      place(this.plain, corner[0], corner[1] - lift)
      for (const node of nodes) this.node(this.plain, node, values, tick, null)
    }
  }

  private colour(tint: HudNode['tint'], values: GameHudValues) {
    return tint === null ? null : tint === 'hud' ? values.heli.tint : this.assets.layout.tints[tint]
  }

  private node(c: CanvasRenderingContext2D, node: HudNode, values: GameHudValues, tick: number, cursor: [number, number] | null) {
    if (node.when && !holds(node.when, values, tick)) return
    const { layout } = this.assets
    if (node.k === 'seat') {
      c.globalAlpha = 1
      c.drawImage(this.assets.picture(`seat_${values.seats[node.seat]}`, null), ...node.at)
      return
    }
    const low = node.k === 'bar' ? node.low && values[node.value] < LOW : node.k === 'text' ? node.low && values.weapon.rounds > 1 && values[node.low] < LOW : false
    const colour = low ? layout.tints.low : this.colour(node.tint, values)
    c.globalAlpha = node.alpha ?? colour?.[3] ?? 1
    switch (node.k) {
      case 'pic': {
        const picture = this.assets.picture(node.img, colour)
        if (!node.bank) {
          c.drawImage(picture, ...node.at)
          break
        }
        // The horizon turns around the picture's middle, and moves with the nose
        c.save()
        c.translate(400, 300)
        c.rotate(-values.bank)
        c.translate(-400, -300)
        c.drawImage(picture, node.at[0], node.at[1] + Math.sin(values.pitch) * 100, node.at[2], node.at[3])
        c.restore()
        break
      }
      case 'strip':
        this.strip(c, node, this.assets.picture(node.img, colour), values[node.value])
        break
      case 'bar': {
        const [x, y, w, h] = node.at
        const span = node.from === 'bottom' ? h : w
        // Whole pieces go, as in the game
        const gone = Math.floor((span * (1 - Math.min(Math.max(values[node.value], 0), 1))) / node.snap) * node.snap
        const left = span - gone
        if (left <= 0) break
        const box: Box = node.from === 'bottom' ? [x, y + gone, w, left] : node.from === 'right' ? [x + gone, y, left, h] : [x, y, left, h]
        if (!node.img) {
          c.fillStyle = css(colour!)
          c.fillRect(...box)
          break
        }
        const picture = this.assets.picture(node.img, colour)
        const [kx, ky] = [picture.width / w, picture.height / h]
        c.drawImage(picture, (box[0] - x) * kx, (box[1] - y) * ky, box[2] * kx, box[3] * ky, ...box)
        break
      }
      case 'text':
        this.text(c, node, values, colour!)
        break
      case 'hover': {
        if (!values.hover) break
        const { x, z } = values.hover
        const [w, h] = node.size
        c.drawImage(this.assets.picture(node.img, colour), node.middle[0] - (x * node.at[2]) / 20, node.middle[1] + (z * node.at[3]) / 20, w, h)
        break
      }
      case 'cursor':
        if (cursor) c.drawImage(this.assets.picture(node.img, colour), cursor[0] - node.size[0] / 2, cursor[1] - node.size[1] / 2, ...node.size)
    }
  }

  /** A strip's part in its window: a turn of the value moves it by its length without the border, which repeats the start */
  private strip(c: CanvasRenderingContext2D, node: HudNode & { k: 'strip' }, picture: HTMLCanvasElement, value: number) {
    const [x, y, w, h] = node.at
    const across = node.axis === 'x'
    const length = across ? node.size[0] : node.size[1]
    const turn = length - node.border
    const window = across ? w : h
    let move = (turn * value) / (2 * Math.PI)
    if (node.snap) move = Math.min(Math.max(move, node.snap[0] - window), window - node.snap[1])
    const from = move + node.offset
    const k = (across ? picture.width : picture.height) / length
    const piece = (start: number, end: number, at: number) => {
      const a = Math.max(start, 0)
      const size = Math.min(end, length) - a
      if (size <= 0) return
      if (across) c.drawImage(picture, a * k, 0, size * k, picture.height, x + at + a - start, y, size, h)
      else c.drawImage(picture, 0, a * k, picture.width, size * k, x, y + at + a - start, w, size)
    }
    piece(from, from + window, 0)
    if (!node.wrap) return
    // What the window has beyond the strip's ends: a turn further on it goes on
    const seam = length - from
    if (from < 0) piece(from + turn, turn, 0)
    if (seam < window) piece(node.border, node.border + window - seam, seam)
  }

  private text(c: CanvasRenderingContext2D, node: HudNode & { k: 'text' }, values: GameHudValues, colour: number[]) {
    const font = this.assets.layout.fonts[node.font]
    const picture = this.assets.picture(`font_${node.font}`, colour)
    const glyphs = [...String(values[node.value])].map((char) => font[char]).filter((glyph) => glyph !== undefined)
    const width = glyphs.reduce((sum, g) => sum + g[0] + g[1] + g[2], 0)
    let pen = node.at[0] + (node.align === 'left' ? 0 : (node.at[2] - width) / (node.align === 'center' ? 2 : 1))
    for (const [left, w, right, drop, gx, gy, gw, gh] of glyphs) {
      pen += left
      c.drawImage(picture, gx, gy, gw, gh, pen, node.at[1] + drop, w, gh)
      pen += w + right
    }
  }

  /** The TV picture's grain, which jumps every tick. Its grey is the canvas' filter (pages/replay.tsx) */
  private scan(tick: number, width: number, height: number, sx: number, sy: number) {
    const c = this.plain
    this.noise ??= makeNoise()
    c.resetTransform()
    c.globalAlpha = 1
    const [w, h] = [NOISE * 1.4 * sx, NOISE * sy]
    const jump = (n: number) => (Math.sin(Math.floor(tick) * n) * 43758.5453) % 1
    const [ox, oy] = [Math.abs(jump(12.9898)) * w, Math.abs(jump(78.233)) * h]
    for (let y = -oy; y < height; y += h) for (let x = -ox; x < width; x += w) c.drawImage(this.noise, x, y, w, h)
  }

  /** Around a frame narrower or lower than the picture it is dark */
  private surround(x: number, y: number, w: number, h: number, ratio: number) {
    const c = this.plain
    const { width, height } = c.canvas
    c.resetTransform()
    c.globalAlpha = 1
    c.fillStyle = '#000'
    // A pixel into the frame, which is dark at its edge: no line of the picture shows between them
    const [left, top, right, bottom] = [Math.ceil(x * ratio) + 1, Math.ceil(y * ratio) + 1, Math.floor((x + w) * ratio) - 1, Math.floor((y + h) * ratio) - 1]
    c.fillRect(0, 0, width, top)
    c.fillRect(0, bottom, width, height - bottom)
    c.fillRect(0, top, left, bottom - top)
    c.fillRect(right, top, width - right, bottom - top)
  }
}

function holds(condition: Condition, { weapon, missile }: GameHudValues, tick: number) {
  switch (condition) {
    case 'magazine': return weapon.rounds > 1
    case 'single': return weapon.rounds === 1
    case 'counted': return !weapon.endless
    case 'eternal': return weapon.endless && !weapon.reloading
    case 'ready': return !weapon.reloading
    case 'reloading': return weapon.reloading
    case 'missile': return missile
    // It blinks
    case 'feed': return missile && Math.floor(tick / FEED_TICKS) % 2 === 0
  }
}

/** Grain as black and white of different strength, a little longer than high */
function makeNoise() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = NOISE
  const c = canvas.getContext('2d')!
  const image = c.createImageData(NOISE, NOISE)
  let seed = 1
  for (let i = 0; i < NOISE * NOISE; i++) {
    seed = (seed * 48271) % 2147483647
    const value = (seed / 2147483647) * 2 - 1
    image.data.fill(value > 0 ? 255 : 0, i * 4, i * 4 + 3)
    image.data[i * 4 + 3] = Math.abs(value) * 16
  }
  c.putImageData(image, 0, 0)
  return canvas
}
