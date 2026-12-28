import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { type Box, insetBox, insetPlace, resizedBox } from '../inset'
import { getSettings, updateSettings, useSettings } from '../settings'
import { useHudState, useScene } from './context'
import { GameHud } from './game-hud'
import { gameHudBarsHeight } from './game-hud/assets'
import type { HudMode } from './hud-mode'

// The gunner's picture in the pilot's, the Team's view. The scene draws it on the same canvas (ReplayScene.setInsetBox);
// here is where it is, what is over it, and what moves out of its way.

/** The match's name and the way out are above it */
const TOP = 44
const GAP = 8
/** Pixels from the picture's sides and between the panels */
const SIDE = 12
const CREW_PANEL = { width: 272, height: 140 }
const FEED = { width: 320, height: 160 }
/** On a phone held upright the card with the player's name is as wide as the picture */
const NAME_CARD = { below: 640, height: 48 }

/** An element's size, {0, 0} while it is not there. there: changes when it comes or goes */
function useSize(ref: RefObject<HTMLElement | null>, there: unknown) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    const measure = () => {
      const [width, height] = [element?.offsetWidth ?? 0, element?.offsetHeight ?? 0]
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }))
    }
    measure()
    if (!element) return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, there])
  return size
}

/**
 * Where the second picture is (null in the other views), and how far the panels make way for it. root: the whole picture,
 * controls: what is at its bottom
 */
export function useTeamInset({ root, controls, minimap }: Record<'root' | 'controls' | 'minimap', RefObject<HTMLElement | null>>, hud: HudMode) {
  const scene = useScene()
  const settings = useSettings()
  const on = useHudState((s) => s.camera === 'team')
  // Dragged: only when it is let go it is a setting
  const [dragged, setDragged] = useState<Box | null>(null)
  const { width, height } = useSize(root, null)
  const { height: below } = useSize(controls, hud)
  const map = useSize(minimap, `${hud} ${settings.minimap}`)
  const bars = hud === 'game' || (hud === 'full' && settings.gameHud) ? gameHudBarsHeight(width, height) : 0
  const room = useMemo(() => ({ width, height, top: hud === 'full' ? TOP : 0, bottom: below + bars + (hud === 'full' && width < NAME_CARD.below ? NAME_CARD.height : 0) }), [width, height, hud, below, bars])
  const box = useMemo(() => (on && width && height ? (dragged ?? insetBox(settings.inset, room)) : null), [on, width, height, dragged, settings.inset, room])
  useLayoutEffect(() => {
    scene.setInsetBox(box)
  }, [scene, box])
  useEffect(() => () => scene.setInsetBox(null), [scene])
  return { box, room, controls: below, setDragged, clear: clearOf(box, room, map.width) }
}

/** How far the panels at the edges move so that they are not over the second picture, in pixels */
function clearOf(box: Box | null, { width, height, bottom }: { width: number; height: number; bottom: number }, minimap: number) {
  if (!box) return { left: 0, right: 0, minimap: 0, feed: 0 }
  const line = height - bottom - GAP
  const crew = (from: number) => {
    const beside = box.x + box.width <= from || box.x >= from + CREW_PANEL.width
    return beside || box.y >= line || box.y + box.height <= line - CREW_PANEL.height ? 0 : line - box.y + GAP
  }
  // The minimap and the kills go below it
  const under = box.y + box.height
  return {
    left: crew(SIDE), right: crew(width - SIDE - CREW_PANEL.width),
    minimap: box.x < SIDE + minimap && box.y < TOP + GAP + minimap ? under - TOP : 0,
    feed: box.x + box.width > width - FEED.width && box.y < FEED.height ? under - SIDE + GAP : 0,
  }
}

export function TeamInset({ inset: { box, room, setDragged }, gameHud, away, plain }: {
  inset: ReturnType<typeof useTeamInset>
  /** With the game's own HUD in it */
  gameHud: boolean
  /** The controls are gone, and its own with them */
  away: boolean
  /** Without its name */
  plain: boolean
}) {
  const scene = useScene()
  const { insetBorder } = useSettings()
  const shown = useHudState((s) => s.inset)
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; box: Box; resize: boolean; now: Box | null } | null>(null)

  // It comes and goes with the picture, to the frame
  const there = box !== null
  useEffect(() => {
    if (!there) return
    const show = () => {
      if (ref.current) ref.current.style.visibility = scene.inset ? '' : 'hidden'
    }
    show()
    scene.onFrame.add(show)
    return () => {
      scene.onFrame.delete(show)
    }
  }, [scene, there])
  if (!box) return null

  // The corner towards the middle of the picture resizes it
  const left = box.x + box.width / 2 > room.width / 2
  const top = box.y + box.height / 2 > room.top + (room.height - room.top - room.bottom) / 2

  const start = (e: ReactPointerEvent, resize: boolean) => {
    if (e.button !== 0 || drag.current) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, box, resize, now: null }
  }
  const move = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    const [dx, dy] = [e.clientX - d.x, e.clientY - d.y]
    // A click is not a drag
    if (!d.now && Math.hypot(dx, dy) < 4) return
    const to = d.resize ? resizedBox(d.box, d.box.width + (left ? -dx : dx), left, top, room) : { ...d.box, x: d.box.x + dx, y: d.box.y + dy }
    d.now = insetBox(insetPlace(to, room, !d.resize), room)
    setDragged(d.now)
  }
  const end = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    e.stopPropagation()
    drag.current = null
    setDragged(null)
    if (d.now && e.type === 'pointerup') updateSettings({ inset: insetPlace(d.now, room, !d.resize) })
  }
  const handlers = { onPointerMove: move, onPointerUp: end, onPointerCancel: end }

  // No z-index, opacity or transform on it: the game's green HUD is added to the picture behind (mix-blend-mode)
  return (
    <div
      ref={ref}
      data-replay-inset
      className={cn('pointer-events-auto absolute touch-none overflow-hidden', away ? 'cursor-none' : 'cursor-move')}
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
      title={away ? undefined : 'Drag to move it, drag its corner for another size'}
      onPointerDown={(e) => start(e, false)}
      {...handlers}
    >
      {gameHud && <GameHud inset />}
      {insetBorder && <div className="pointer-events-none absolute inset-0 border-2 border-white/45" />}
      {!plain && shown && (
        <span className={cn('pointer-events-none absolute top-2 rounded-[3px] bg-[var(--plate)] px-2 py-1 text-[12px] leading-none font-medium transition-opacity duration-300', left ? 'right-2' : 'left-2', away && 'opacity-0')}>
          {shown.name} <span className="text-[var(--dim)]">{shown.view}</span>
        </span>
      )}
      {!plain && (
        <div
          className={cn('absolute flex size-7 transition-opacity duration-300', left ? 'left-0' : 'right-0 justify-end', top ? 'top-0' : 'bottom-0 items-end', left === top ? 'cursor-nwse-resize' : 'cursor-nesw-resize', away && 'pointer-events-none opacity-0')}
          onPointerDown={(e) => start(e, true)}
        >
          <div className={cn('size-4 border-white', left ? 'border-l-4' : 'border-r-4', top ? 'border-t-4' : 'border-b-4')} />
        </div>
      )}
    </div>
  )
}

/** The size and the place it starts with */
export const resetInset = () => updateSettings({ inset: { x: 1, y: 1, width: 0.3 } })
export const insetMoved = ({ inset } = getSettings()) => inset.x !== 1 || inset.y !== 1 || inset.width !== 0.3
