import { type RefObject, useEffect, useRef, useState } from 'react'
import { useScene } from '../context'
import { type GameHudAssets, loadGameHud } from './assets'
import { GameHudPainter } from './draw'
import { GameHudReader } from './values'

/** The controls fade this long (player.tsx) */
const CONTROLS_MS = 300

/**
 * Battlefield 2's own HUD in a player's own picture: the pilot's and the gunner's instruments, the TV launcher and the TV
 * missile. Drawn on canvases every frame, not by React; onShow tells when it comes and goes. Without its files
 * (tools/arena-hud) nothing is drawn. `above`: the controls its bars stay clear of, `away`: those are gone, and the bars go
 * down to the picture's edge as in the game. `inset`: for the second picture of the
 * Team's view, in the element that is over it, instead of the large one.
 */
export function GameHud({ above, away = false, onShow, inset = false }: { above?: RefObject<HTMLElement | null>; away?: boolean; onShow?: (shown: boolean) => void; inset?: boolean }) {
  const scene = useScene()
  const under = useRef<HTMLCanvasElement>(null)
  const frame = useRef<HTMLCanvasElement>(null)
  const plain = useRef<HTMLCanvasElement>(null)
  const [assets, setAssets] = useState<GameHudAssets | null>(null)
  const down = useRef(away)
  useEffect(() => {
    down.current = away
  }, [away])
  useEffect(() => {
    let gone = false
    void loadGameHud().then((loaded) => !gone && setAssets(loaded))
    return () => {
      gone = true
    }
  }, [])

  useEffect(() => {
    const canvases = [under.current, plain.current]
    if (!assets || !canvases[0] || !canvases[1] || !frame.current) return
    const reader = new GameHudReader(scene, assets)
    const painter = new GameHudPainter(assets, canvases[0], frame.current, canvases[1])
    let shown = false
    let drawn = ''
    // How far up the bars are: 1 over the controls, 0 at the edge
    let raised = down.current ? 0 : 1
    let last = performance.now()
    const draw = (tick: number) => {
      const second = scene.inset
      const picture = inset ? second : scene.picture
      const { width, height } = inset ? (second?.box ?? { width: 0, height: 0 }) : { width: scene.canvas.clientWidth, height: scene.canvas.clientHeight }
      const hole = inset ? null : (second?.box ?? null)
      const now = performance.now()
      const step = (now - last) / CONTROLS_MS
      last = now
      raised = down.current ? Math.max(raised - step, 0) : Math.min(raised + step, 1)
      const bottom = (above?.current?.offsetHeight ?? 0) * raised * raised * (3 - 2 * raised)
      const ratio = Math.min(devicePixelRatio, 2)
      const { inside, tv, label } = picture?.frame ?? {}
      const key = `${tick} ${picture?.player} ${label} ${inside?.root} ${tv} ${width} ${height} ${ratio} ${bottom} ${hole && Object.values(hole).join()}`
      if (key === drawn) return
      drawn = key
      const values = picture && reader.read(tick, picture)
      for (const canvas of canvases as HTMLCanvasElement[]) {
        // A new size clears the canvas
        if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio)
        if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio)
      }
      if (values) painter.draw(values, tick, width, height, ratio, bottom, hole)
      else painter.clear()
      if (shown !== (values !== null)) {
        shown = values !== null
        onShow?.(shown)
      }
    }
    scene.onFrame.add(draw)
    return () => {
      scene.onFrame.delete(draw)
      onShow?.(false)
    }
  }, [scene, assets, above, onShow, inset])

  return (
    <>
      <canvas ref={under} className="absolute inset-0 size-full" aria-hidden />
      <canvas ref={frame} className="invisible absolute inset-0 size-full" aria-hidden />
      <canvas ref={plain} className="absolute inset-0 size-full" aria-hidden />
    </>
  )
}
