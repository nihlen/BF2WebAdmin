import { viewerAssets } from '@/lib/static-assets'

// The game's own HUD: its textures and fonts in two atlases and hud.json, which says where everything is in them and what
// each seat shows where. Made of the game's files by tools/arena-hud and not in git: without them there is no game HUD.

/** The height of the bars at the bottom, which the player's own texts stay above */
export const gameHudBars = 'min(6.4vh, 4.8vw)'
export const gameHudBarsHeight = (width: number, height: number) => Math.min(height * 0.064, width * 0.048)

/** The free place between the bars, in the middle of the picture, for the name of whose picture it is */
export const gameHudGap = { width: 'min(14vw, 24.8vh)', height: gameHudBars }

export type Box = [x: number, y: number, w: number, h: number]
export type Tint = 'hud' | 'cream' | 'faded' | 'black' | null

/** What a needle, bar or number shows (values.ts) */
export type ValueName =
  | 'heading' | 'climb' | 'gunner' | 'torque' | 'torqueAngle' | 'torqueText' | 'speed' | 'altitude' | 'health' | 'armor' | 'ammo' | 'rounds' | 'magazines' | 'reload' | 'missileLife'
export type Condition = 'magazine' | 'single' | 'counted' | 'eternal' | 'ready' | 'reloading' | 'missile' | 'feed'

type Common = { tint: Tint; when?: Condition; alpha?: number }
export type HudNode = Common &
  (
    | { k: 'pic'; img: string; at: Box; bank?: boolean }
    | { k: 'strip'; img: string; at: Box; size: [number, number]; axis: 'x' | 'y'; value: ValueName; border: number; offset: number; wrap?: boolean; snap?: [number, number] }
    | { k: 'bar'; img: string | null; at: Box; from: 'left' | 'right' | 'bottom'; value: ValueName; snap: number; low?: boolean }
    | { k: 'text'; font: string; at: Box; align: 'left' | 'center' | 'right'; value: ValueName; low?: ValueName }
    | { k: 'hover'; img: string; at: Box; middle: [number, number]; size: [number, number] }
    | { k: 'cursor'; img: string; size: [number, number] }
    | { k: 'seat'; seat: number; at: Box }
  )

/** A message of the radio menu: its bar slides in from `side` (radians, null: it stays), and is another picture while the pointer is on it */
export type RosePart = { say: string; img: string; at: [number, number]; side: number | null; label: Box; text: string }

/** magazines 0: never runs out */
export type Weapon = { rounds: number; magazines: number; reload: number }
export type HeliHud = {
  tint: number[]
  pilot: HudNode[]
  gunner: HudNode[]
  tv: HudNode[]
  left: HudNode[]
  weapons: { pilot: Weapon; gun: Weapon; tv: Weapon }
}
/** left bearing, width, right bearing, drop, and the box in the font's picture */
type Glyph = [left: number, width: number, right: number, drop: number, ...box: Box]

type Layout = {
  version: number
  size: [number, number]
  masks: Record<string, Box>
  colours: Record<string, Box>
  fonts: Record<string, Record<string, Glyph>>
  tints: Record<string, number[]>
  /** The corners of the blocks at the bottom */
  left: [number, number]
  right: [number, number]
  helis: Record<string, HeliHud>
  right_nodes: HudNode[]
  rose: RosePart[]
}

export class GameHudAssets {
  readonly layout: Layout
  private readonly masks: ImageBitmap
  private readonly colours: ImageBitmap
  private readonly cache = new Map<string, HTMLCanvasElement>()

  constructor(layout: Layout, masks: ImageBitmap, colours: ImageBitmap) {
    this.layout = layout
    this.masks = masks
    this.colours = colours
  }

  heli(template: string): HeliHud | null {
    return this.layout.helis[template.toLowerCase()] ?? null
  }

  /** A picture on a canvas of its own, a mask in its colour: a neighbour in the atlas cannot bleed in, and nothing is coloured twice */
  picture(name: string, colour: number[] | null) {
    const key = colour ? `${name} ${colour.join()}` : name
    let canvas = this.cache.get(key)
    if (canvas) return canvas
    const place = this.layout.masks[name] ?? this.layout.colours[name]
    if (!place) throw new Error(`The game HUD has no picture ${name}`)
    const [x, y, w, h] = place
    canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d')!
    c.drawImage(name in this.layout.masks ? this.masks : this.colours, x, y, w, h, 0, 0, w, h)
    if (colour) {
      c.globalCompositeOperation = 'source-in'
      c.fillStyle = css(colour)
      c.fillRect(0, 0, w, h)
    }
    this.cache.set(key, canvas)
    return canvas
  }
}

export const css = (colour: number[]) => `rgb(${colour.slice(0, 3).map((v) => Math.round(v * 255)).join(' ')})`

let loading: Promise<GameHudAssets | null> | null = null

/** The HUD's files, once a page; null when they are not there or cannot be read */
export function loadGameHud() {
  loading ??= load().catch(() => null)
  return loading
}

async function load() {
  const base = `${viewerAssets()}/arena/hud`
  const get = async (file: string) => {
    const response = await fetch(`${base}/${file}`)
    // A development server answers a missing file with the page
    if (!response.ok || response.headers.get('content-type')?.startsWith('text/html')) throw new Error(`${file}: ${response.status}`)
    return response
  }
  const image = async (file: string) => createImageBitmap(await (await get(file)).blob())
  const [layout, masks, colours] = await Promise.all([get('hud.json').then((r) => r.json() as Promise<Layout>), image('masks.webp'), image('colours.webp')])
  return layout.version === 1 ? new GameHudAssets(layout, masks, colours) : null
}
