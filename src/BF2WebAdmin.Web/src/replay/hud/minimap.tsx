import { useEffect, useMemo, useRef, useState } from 'react'
import { minimapUrl, smallMinimapUrl } from '@/lib/static-assets'
import { teamColor } from '../colors'
import { isAttackHeli } from '../match'
import type { ReplayScene } from '../scene'
import { TICK_RATE } from '../types'
import { useScene } from './context'

const TRAIL = 7 * TICK_RATE

/** The part of the map the match was flown over: a square around the helicopters, in BF2 metres */
function flownArea({ replay, match }: Pick<ReplayScene, 'replay' | 'match'>) {
  const xs: number[] = []
  const zs: number[] = []
  for (const v of replay.vehicles) {
    if (!isAttackHeli(v.template)) continue
    for (let i = 0; i < v.ticks.length; i += 45) {
      if (match.rounds.length && !match.rounds.some((r) => v.ticks[i] >= r.start && v.ticks[i] <= r.end)) continue
      xs.push(v.pos[i * 3])
      zs.push(v.pos[i * 3 + 2])
    }
  }
  if (!xs.length) return { x: 0, z: 0, size: 1400 }
  const range = (values: number[]) => {
    values.sort((a, b) => a - b)
    return [values[Math.floor(values.length * 0.005)], values[Math.floor(values.length * 0.995)]]
  }
  const [x0, x1] = range(xs)
  const [z0, z1] = range(zs)
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, size: Math.min(Math.max(x1 - x0, z1 - z0, 300) * 1.18, 2048) }
}

/** The minimap with the helicopters, their trails, the missiles and where crews fell. Drawn on a canvas from the scene's frames */
export function Minimap({ className }: { className?: string }) {
  const scene = useScene()
  const ref = useRef<HTMLCanvasElement>(null)
  const { replay, match } = scene
  const [area, setArea] = useState(() => flownArea({ replay, match }))
  // A recording that grows can go farther out; the map does not move for a few metres
  const flown = useMemo(() => flownArea({ replay, match }), [replay, match])
  if (flown !== area && Math.max(Math.abs(flown.x - area.x), Math.abs(flown.z - area.z), Math.abs(flown.size - area.size)) > area.size * 0.08) setArea(flown)

  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const ratio = Math.min(window.devicePixelRatio, 2)
    const background = document.createElement('canvas')
    let size = 0

    const image = new Image()
    let painted = false
    const paint = () => {
      painted = true
      const c = background.getContext('2d')!
      c.fillStyle = '#141a21'
      c.fillRect(0, 0, background.width, background.height)
      if (!image.naturalWidth) return
      // Some minimaps are saved at half size; full size is a pixel a metre, the map's centre in the middle
      const scale = image.naturalWidth < 1000 ? 0.5 : 1
      const side = area.size * scale
      c.filter = 'saturate(.55) brightness(.62)'
      c.drawImage(image, image.naturalWidth / 2 + (area.x - area.size / 2) * scale, image.naturalHeight / 2 - (area.z + area.size / 2) * scale, side, side, 0, 0, background.width, background.height)
      c.filter = 'none'
    }
    const resize = () => {
      size = canvas.clientWidth * ratio
      canvas.width = canvas.height = background.width = background.height = Math.max(size, 1)
      paint()
    }
    image.onload = paint
    // The arena has a small one; other maps have the PNG the rest of WebAdmin shows
    const map = scene.replay.head.map.toLowerCase()
    image.onerror = () => {
      image.onerror = null
      image.src = minimapUrl(map)
    }
    image.src = smallMinimapUrl(map)
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    const X = (x: number) => ((x - area.x) / area.size + 0.5) * size
    const Y = (z: number) => (0.5 - (z - area.z) / area.size) * size
    let last = 0

    const draw = (tick: number, drawn: boolean) => {
      const now = performance.now()
      if (now - last < 32 || !(drawn || painted)) return
      last = now
      painted = false
      const { match, world } = scene
      const c = context
      c.drawImage(background, 0, 0)
      const unit = ratio

      const round = match.rounds.findLast((r) => tick >= r.start - 3 * TICK_RATE)
      for (const kill of match.kills) {
        if (kill.t > tick || (round && kill.t < round.start)) continue
        const at = kill.events[0].vp
        if (at.length < 3) continue
        c.strokeStyle = teamColor(kill.victimCrew !== null && round ? round.teams[kill.victimCrew] : 0)
        c.lineWidth = 2 * unit
        const r = 4 * unit
        c.beginPath()
        c.moveTo(X(at[0]) - r, Y(at[2]) - r)
        c.lineTo(X(at[0]) + r, Y(at[2]) + r)
        c.moveTo(X(at[0]) + r, Y(at[2]) - r)
        c.lineTo(X(at[0]) - r, Y(at[2]) + r)
        c.stroke()
      }

      const observed = scene.world.playerAt(scene.observedId, tick)?.root
      for (const { track, i } of world.vehiclesAt(tick)) {
        if (!isAttackHeli(track.template)) continue
        const color = teamColor(track.team[i])
        c.strokeStyle = color
        c.lineWidth = 1.5 * unit
        for (const [from, to, alpha] of [[TRAIL, TRAIL / 2, 0.25], [TRAIL / 2, 0, 0.7]]) {
          c.globalAlpha = alpha
          c.beginPath()
          for (let k = Math.max(i - from, 0), started = false; k <= i - to; k += 5) {
            if (track.ticks[i] - track.ticks[k] > TRAIL + 5) continue
            if (started) c.lineTo(X(track.pos[k * 3]), Y(track.pos[k * 3 + 2]))
            else c.moveTo(X(track.pos[k * 3]), Y(track.pos[k * 3 + 2]))
            started = true
          }
          c.stroke()
        }
        c.globalAlpha = 1
        // Outside the part shown, at its edge
        const edge = (v: number) => Math.min(Math.max(v, 6 * unit), size - 6 * unit)
        const x = edge(X(track.pos[i * 3]))
        const y = edge(Y(track.pos[i * 3 + 2]))
        c.save()
        c.translate(x, y)
        if (track.id === observed) {
          c.strokeStyle = '#ffffff'
          c.lineWidth = 1.5 * unit
          c.beginPath()
          c.arc(0, 0, 10 * unit, 0, Math.PI * 2)
          c.stroke()
        }
        c.rotate((track.rot[i * 3] * Math.PI) / 180)
        c.fillStyle = color
        c.strokeStyle = '#05070a'
        c.lineWidth = 1.2 * unit
        c.beginPath()
        c.moveTo(0, -7 * unit)
        c.lineTo(5 * unit, 5.5 * unit)
        c.lineTo(0, 2.6 * unit)
        c.lineTo(-5 * unit, 5.5 * unit)
        c.closePath()
        c.fill()
        c.stroke()
        c.restore()
      }

      for (const { track, i } of world.flightsAt(tick)) {
        const tv = /tv$/i.test(track.template)
        c.strokeStyle = tv ? '#ffe08a' : 'rgb(255 255 255 / .5)'
        c.lineWidth = (tv ? 1.6 : 1) * unit
        c.beginPath()
        const from = tv ? 0 : Math.max(i - 6, 0)
        c.moveTo(X(track.pos[from * 3]), Y(track.pos[from * 3 + 2]))
        for (let k = from; k <= i; k += 3) c.lineTo(X(track.pos[k * 3]), Y(track.pos[k * 3 + 2]))
        c.stroke()
        if (!tv) continue
        c.fillStyle = '#ffffff'
        c.beginPath()
        c.arc(X(track.pos[i * 3]), Y(track.pos[i * 3 + 2]), 2.4 * unit, 0, Math.PI * 2)
        c.fill()
      }
    }
    scene.onFrame.add(draw)
    return () => {
      scene.onFrame.delete(draw)
      observer.disconnect()
      image.onload = null
    }
  }, [scene, area])

  /** The nearest helicopter becomes the one watched */
  const pick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = area.x + ((e.clientX - rect.left) / rect.width - 0.5) * area.size
    const z = area.z - ((e.clientY - rect.top) / rect.height - 0.5) * area.size
    const { tick } = scene.clock
    let best = -1
    let distance = area.size / 8
    for (const { track, i } of scene.world.vehiclesAt(tick)) {
      const d = Math.hypot(track.pos[i * 3] - x, track.pos[i * 3 + 2] - z)
      const pilot = scene.world.crewOf(track.id, tick)[0]
      if (d < distance && pilot) {
        distance = d
        best = pilot.id
      }
    }
    if (best >= 0) scene.setPlayer(best)
  }

  return <canvas ref={ref} className={className} onClick={pick} aria-label="Minimap" role="img" />
}
