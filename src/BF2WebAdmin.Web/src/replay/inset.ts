// Where the second picture of the Team's view is: shares of the room it can move in, so that it keeps its corner on any
// screen. No three.js in here.

/** CSS pixels from the picture's top left corner */
export type Box = { x: number; y: number; width: number; height: number }
/**
 * x: 0 at the left, 1 at the right. y: 0 at the top, 1 just above what is at the bottom (the game's HUD, the controls), 2 at
 * the picture's edge, in front of the HUD and behind the controls. width: a share of the picture's
 */
export type InsetPlace = { x: number; y: number; width: number }
/** The picture, how much of it above is not for the second one, and what is at its bottom */
export type InsetRoom = { width: number; height: number; top: number; bottom: number }

const MARGIN = 12
const ASPECT = 16 / 9
const MIN_WIDTH = 180
const MAX_SHARE = 0.5
/** Let go this close to an edge, in pixels, it is at the edge */
const SNAP = 28

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max))

function limits(room: InsetRoom) {
  const wide = Math.max(room.width - 2 * MARGIN, 1)
  const high = Math.max(room.height - room.top - room.bottom - 2 * MARGIN, 1)
  return { wide, high, toEdge: high + room.bottom, widest: Math.min(Math.max(room.width * MAX_SHARE, MIN_WIDTH), wide, high * ASPECT) }
}

export function insetBox(place: InsetPlace, room: InsetRoom): Box {
  const { wide, high, toEdge, widest } = limits(room)
  const width = Math.round(clamp(place.width * room.width, Math.min(MIN_WIDTH, widest), widest))
  const height = Math.round(width / ASPECT)
  const above = Math.max(high - height, 0)
  const down = place.y > 1 ? above + (clamp(place.y, 1, 2) - 1) * (toEdge - height - above) : clamp(place.y, 0, 1) * above
  return {
    x: Math.round(MARGIN + clamp(place.x, 0, 1) * Math.max(wide - width, 0)),
    y: Math.round(room.top + MARGIN + down),
    width, height,
  }
}

/** The place of a box that was dragged there; snap: at an edge, or just above what is at the bottom, when it is near */
export function insetPlace(box: Box, room: InsetRoom, snap: boolean): InsetPlace {
  const { wide, high, toEdge } = limits(room)
  const share = (at: number, free: number) => {
    if (free <= 0) return 1
    if (snap && at < SNAP) return 0
    if (snap && at > free - SNAP) return 1
    return clamp(at / free, 0, 1)
  }
  const above = Math.max(high - box.height, 0)
  const below = toEdge - box.height - above
  const y = box.y - room.top - MARGIN
  const past = y - above
  const beyond = past > 0 && below > 0 && !(snap && past < Math.min(SNAP, below / 2))
  return {
    x: share(box.x - MARGIN, wide - box.width),
    y: beyond ? 1 + (snap && past > below - SNAP ? 1 : clamp(past / below, 0, 1)) : share(y, above),
    width: box.width / room.width,
  }
}

/** Resized by a corner to about this width: the opposite corner stays. left and top: which corner is dragged */
export function resizedBox(box: Box, width: number, left: boolean, top: boolean, room: InsetRoom): Box {
  const right = box.x + box.width
  const bottom = box.y + box.height
  // Not past the room's edge on the side it is dragged to
  const wide = left ? right - MARGIN : room.width - MARGIN - box.x
  const high = top ? bottom - room.top - MARGIN : room.height - MARGIN - box.y
  const { widest } = limits(room)
  const most = Math.min(widest, wide, high * ASPECT)
  const w = clamp(width, Math.min(MIN_WIDTH, most), most)
  const h = w / ASPECT
  return { x: left ? right - w : box.x, y: top ? bottom - h : box.y, width: w, height: h }
}
