import { type RefObject, useEffect, useRef, useState } from 'react'
import { useScene } from '../context'
import { type GameHudAssets, loadGameHud } from './assets'
import { GameHudPainter } from './draw'
import { GameHudReader } from './values'

/**
 * Battlefield 2's own HUD in a player's own picture: the pilot's and the gunner's instruments, the TV launcher and the TV
 * missile. Drawn on canvases every frame, not by React; onShow tells when it comes and goes. Without its files
 * (tools/arena-hud) nothing is drawn. `above`: the controls its bars stay clear of.
 */
export function GameHud({ above, onShow }: { above: RefObject<HTMLElement | null>; onShow: (shown: boolean) => void }) {
  const scene = useScene()
  const under = useRef<HTMLCanvasElement>(null)
  const frame = useRef<HTMLCanvasElement>(null)
  const plain = useRef<HTMLCanvasElement>(null)
  const [assets, setAssets] = useState<GameHudAssets | null>(null)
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
    const draw = (tick: number) => {
      const { clientWidth: width, clientHeight: height } = scene.canvas
      const bottom = above.current?.offsetHeight ?? 0
      const ratio = Math.min(devicePixelRatio, 2)
      const { inside, tv, label } = scene.view
      const key = `${tick} ${scene.observedId} ${label} ${inside?.root} ${tv} ${width} ${height} ${ratio} ${bottom}`
      if (key === drawn) return
      drawn = key
      const values = reader.read(tick)
      for (const canvas of canvases as HTMLCanvasElement[]) {
        // A new size clears the canvas
        if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio)
        if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio)
      }
      if (values) painter.draw(values, tick, width, height, ratio, bottom)
      else painter.clear()
      if (shown !== (values !== null)) onShow((shown = values !== null))
    }
    scene.onFrame.add(draw)
    return () => {
      scene.onFrame.delete(draw)
      onShow(false)
    }
  }, [scene, assets, above, onShow])

  return (
    <>
      <canvas ref={under} className="absolute inset-0 size-full" aria-hidden />
      <canvas ref={frame} className="invisible absolute inset-0 size-full" aria-hidden />
      <canvas ref={plain} className="absolute inset-0 size-full" aria-hidden />
    </>
  )
}
