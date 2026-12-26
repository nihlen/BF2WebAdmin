import {
  ArrowDownToLine,
  BarChart3,
  Bomb,
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clapperboard,
  Crosshair,
  Eye,
  Film,
  Keyboard,
  Link2,
  Maximize,
  Minimize,
  Move3d,
  Orbit,
  Pause,
  Plane,
  Play,
  Repeat,
  RotateCcw,
  Settings2,
  SkipBack,
  SkipForward,
  SwitchCamera,
  Swords,
  Tv,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import type { CameraMode } from '../cameras'
import { SPEEDS } from '../clock'
import { formatTicks } from '../format-text'
import { useHudState, useScene } from './context'
import { Timeline } from './timeline'

export type Panel = 'missiles' | 'stats' | 'view' | 'help' | null

export const cameras: { mode: CameraMode; label: string; key: string; icon: React.ComponentType; title: string }[] = [
  { mode: 'auto', label: 'Director', key: 'G', icon: Clapperboard, title: 'Picks the shots by itself, from the launches and kills it knows are coming' },
  { mode: 'pov', label: "Player's view", key: 'V', icon: Eye, title: "What the player's own camera showed, with the TV missile's picture" },
  { mode: 'follow', label: 'Auto', key: '5', icon: SwitchCamera, title: "Behind the player's helicopter, and on their crew's TV missiles while they fly" },
  { mode: 'cockpit', label: 'Cockpit', key: 'B', icon: Crosshair, title: 'From the seat, whatever view the player used' },
  { mode: 'chase', label: 'Chase', key: 'C', icon: Plane, title: 'Behind the helicopter: drag to look around, wheel to zoom' },
  { mode: 'orbit', label: 'Orbit', key: 'O', icon: Orbit, title: 'Around the helicopter' },
  { mode: 'missile', label: 'Missile', key: 'T', icon: Bomb, title: 'Behind the TV missile in the air' },
  { mode: 'tv', label: 'Missile TV', key: 'Y', icon: Tv, title: "The TV missile's own camera" },
  { mode: 'versus', label: 'Versus', key: 'U', icon: Swords, title: 'Both helicopters in the picture' },
  { mode: 'flyby', label: 'Fly-by', key: 'K', icon: Film, title: 'From a point the helicopter flies past' },
  { mode: 'top', label: 'Tactical', key: 'I', icon: ArrowDownToLine, title: 'From straight above' },
  { mode: 'free', label: 'Free', key: 'F', icon: Move3d, title: 'Fly yourself: WASD and Q/E, drag to look, Shift faster, Alt slower' },
]

export function Controls({
  panel,
  setPanel,
  onShare,
  onScreenshot,
  onClip,
  clipping,
  onFullscreen,
  fullscreen,
}: {
  panel: Panel
  setPanel: (panel: Panel) => void
  onShare: () => void
  onScreenshot: () => void
  onClip: () => void
  clipping: boolean
  onFullscreen: () => void
  fullscreen: boolean
}) {
  const scene = useScene()
  const { clock } = scene
  const s = useHudState((x) => ({ playing: x.playing, speed: x.speed, effective: x.effectiveSpeed, camera: x.camera, shot: x.shot, loop: !!x.loop, loopStart: x.loopStart !== null, replaying: x.replaying }))
  const toggle = (name: Panel) => setPanel(panel === name ? null : name)

  return (
    <div className="pointer-events-auto bg-[linear-gradient(to_top,rgb(8_10_14/.96)_70%,rgb(8_10_14/.72))] px-4 pt-2 pb-2.5 max-sm:px-2.5">
      <Timeline />
      <div className="mt-1.5 flex items-center gap-0.5 max-lg:flex-wrap">
        <Btn label="Previous round ([)" onClick={() => scene.seekRound(-1)}><SkipBack /></Btn>
        <Btn label="Previous kill (P)" onClick={() => scene.seekKill(-1)} className="replay-tall max-sm:hidden"><ChevronsLeft /></Btn>
        <Btn label="One tick back (,)" onClick={() => clock.step(-1)} className="replay-tall max-sm:hidden"><ChevronLeft /></Btn>
        <button type="button" className="replay-btn mx-0.5 !h-9 !w-11 bg-white/12" aria-label={s.playing ? 'Pause (space)' : 'Play (space)'} title={s.playing ? 'Pause (space)' : 'Play (space)'} onClick={() => clock.toggle()}>
          {s.playing ? <Pause fill="currentColor" strokeWidth={0} /> : <Play fill="currentColor" strokeWidth={0} />}
        </button>
        <Btn label="One tick forward (.)" onClick={() => clock.step(1)} className="replay-tall max-sm:hidden"><ChevronRight /></Btn>
        <Btn label="Next kill (N)" onClick={() => scene.seekKill(1)}><ChevronsRight /></Btn>
        <Btn label="Next round (])" onClick={() => scene.seekRound(1)}><SkipForward /></Btn>
        <TimeReadout />
        <select
          className="replay-btn !min-w-[58px] appearance-none bg-white/8 text-center [&>option]:bg-[#141821]"
          aria-label="Speed"
          title="Speed (up and down arrows, 0 for normal)"
          value={s.speed}
          onChange={(e) => {
            clock.setSpeed(Number(e.target.value))
            e.target.blur()
          }}
        >
          {[...new Set([...SPEEDS, s.speed])].sort((a, b) => a - b).map((speed) => (
            <option key={speed} value={speed}>
              {speed}x
            </option>
          ))}
        </select>
        <Btn label="Replay the last kill in slow motion (R)" onClick={() => scene.instantReplay()} pressed={s.replaying}><RotateCcw /></Btn>
        <Btn label={s.loop ? 'Clear the A-B loop (L)' : s.loopStart ? 'Set the loop end here (L)' : 'Set the loop start here (L)'} onClick={() => scene.toggleLoop()} pressed={s.loop || s.loopStart}>
          <Repeat />
          {(s.loop || s.loopStart) && <span>{s.loop ? 'A-B' : 'A'}</span>}
        </Btn>

        <div role="radiogroup" aria-label="Camera" className="mx-auto flex min-w-0 items-center gap-0.5 max-[1359px]:hidden">
          {cameras.map(({ mode, label, key, icon: Icon, title }) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={s.camera === mode}
              className={cn('replay-btn', s.camera === 'auto' && s.shot === mode && 'text-[var(--gold)]')}
              title={`${label} (${key}): ${title}`}
              aria-label={label}
              onClick={() => scene.setCamera(mode, scene.playerId < 0 ? scene.observedId : scene.playerId)}
            >
              <Icon />
              <span className={cn(s.camera !== mode && 'min-[1760px]:inline hidden')}>{label}</span>
            </button>
          ))}
        </div>
        <select
          className="replay-btn mx-auto appearance-none bg-white/8 text-center min-[1360px]:hidden [&>option]:bg-[#141821]"
          aria-label="Camera"
          value={s.camera}
          onChange={(e) => {
            scene.setCamera(e.target.value as CameraMode, scene.playerId < 0 ? scene.observedId : scene.playerId)
            e.target.blur()
          }}
        >
          {cameras.map((c) => (
            <option key={c.mode} value={c.mode}>
              {c.label}
            </option>
          ))}
        </select>

        <Btn label="TV missiles, hit and miss (M)" onClick={() => toggle('missiles')} pressed={panel === 'missiles'}><Crosshair /><span className="max-lg:hidden">Missiles</span></Btn>
        <Btn label="Statistics (J)" onClick={() => toggle('stats')} pressed={panel === 'stats'}><BarChart3 /><span className="max-lg:hidden">Stats</span></Btn>
        <Btn label="What the view shows" onClick={() => toggle('view')} pressed={panel === 'view'}><Settings2 /></Btn>
        <Btn label="Copy a link to this moment" onClick={onShare}><Link2 /></Btn>
        <Btn label="Save a picture" onClick={onScreenshot} className="replay-tall max-sm:hidden"><Camera /></Btn>
        <Btn label={s.loop ? 'Save the A-B loop as a video' : 'Set an A-B loop (L) to save it as a video'} onClick={onClip} disabled={!s.loop && !clipping} pressed={clipping} className="replay-tall max-sm:hidden"><Film />{clipping && 'Recording'}</Btn>
        <Btn label="Keys (?)" onClick={() => toggle('help')} pressed={panel === 'help'} className="replay-tall max-sm:hidden"><Keyboard /></Btn>
        <Btn label={fullscreen ? 'Leave full screen (Enter)' : 'Full screen (Enter)'} onClick={onFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</Btn>
      </div>
    </div>
  )
}

export function Btn({ label, title, pressed, className, ...props }: { label: string; pressed?: boolean } & React.ComponentProps<'button'>) {
  return <button type="button" aria-label={label} title={title ?? label} aria-pressed={pressed} className={cn('replay-btn', className)} {...props} />
}

/** The time in the recording, written by the frame loop */
function TimeReadout() {
  const scene = useScene()
  const ref = useRef<HTMLSpanElement>(null)
  const { startTick, endTick } = scene.replay
  useEffect(() => {
    let shown = ''
    const write = (tick: number) => {
      const text = formatTicks(tick - startTick, true)
      if (ref.current && text !== shown) ref.current.textContent = shown = text
    }
    write(scene.clock.tick)
    scene.onFrame.add(write)
    return () => {
      scene.onFrame.delete(write)
    }
  }, [scene, startTick])
  return (
    <span className="mx-2 text-[13px] whitespace-nowrap text-white/60 max-sm:mx-1">
      <span ref={ref} className="inline-block min-w-[46px] font-semibold text-white" /> / {formatTicks(endTick - startTick)}
    </span>
  )
}
