import {
  ArrowDownToLine,
  BarChart3,
  Bomb,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clapperboard,
  Crosshair,
  Ellipsis,
  Eye,
  Film,
  Keyboard,
  Link2,
  Maximize,
  Minimize,
  Move3d,
  Orbit,
  Pause,
  PictureInPicture2,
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { CameraMode } from '../cameras'
import { SPEEDS } from '../clock'
import { formatTicks } from '../format-text'
import { TICK_RATE } from '../types'
import { useHudState, useScene } from './context'
import { Timeline } from './timeline'

export type Panel = 'missiles' | 'stats' | 'view' | 'help' | 'rounds' | null

export const cameras: { mode: CameraMode; label: string; key: string; icon: React.ComponentType; title: string }[] = [
  { mode: 'auto', label: 'Director', key: 'G', icon: Clapperboard, title: 'Picks the shots by itself, from the launches and kills it knows are coming' },
  { mode: 'pov', label: "Player's view", key: 'V', icon: Eye, title: "What the player's own camera showed, with the TV missile's picture" },
  { mode: 'team', label: "Team's view", key: '6', icon: PictureInPicture2, title: "The pilot's view with the gunner's in it, for the picked player's crew" },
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

/** The cameras with a button of their own; the others are in the menu beside them */
const MAIN_CAMERAS: CameraMode[] = ['follow', 'pov', 'team', 'free']
const CAMERA_MENU: { title: string; modes: CameraMode[] }[] = [
  { title: 'The whole match', modes: ['auto', 'versus', 'top'] },
  { title: 'The picked player', modes: ['cockpit', 'chase', 'orbit', 'flyby'] },
  { title: 'TV missile', modes: ['missile', 'tv'] },
]
const cameraOf = (mode: CameraMode) => cameras.find((c) => c.mode === mode)

export function Controls({
  panel,
  onPanel: toggle,
  onShare,
  onScreenshot,
  onClip,
  clipping,
  onFullscreen,
  fullscreen,
  onMenu,
}: {
  panel: Panel
  /** Opens a panel, or closes it when it is open */
  onPanel: (panel: Panel) => void
  onShare: () => void
  onScreenshot: () => void
  onClip: () => void
  clipping: boolean
  onFullscreen: () => void
  fullscreen: boolean
  /** A menu opened or closed */
  onMenu: (open: boolean) => void
}) {
  const scene = useScene()
  const { clock } = scene
  const s = useHudState((x) => ({ playing: x.playing, speed: x.speed, camera: x.camera, loop: !!x.loop, loopStart: x.loopStart !== null }))
  const setCamera = (mode: CameraMode) => scene.setCamera(mode, scene.playerId < 0 ? scene.observedId : scene.playerId)
  const other = MAIN_CAMERAS.includes(s.camera) ? undefined : cameraOf(s.camera)
  const loopLabel = s.loop ? 'Clear the A-B loop' : s.loopStart ? 'Set the loop end here' : 'Set the loop start here'

  return (
    <div className="pointer-events-auto bg-[linear-gradient(to_top,rgb(8_10_14/.96)_70%,rgb(8_10_14/.72))] px-4 pt-2 pb-2.5 max-sm:px-2.5">
      <Timeline />
      <div className="mt-1.5 grid grid-cols-[1fr_auto_1fr] items-center gap-x-3 gap-y-1 max-lg:flex max-lg:flex-wrap max-lg:justify-between">
        <div className="flex items-center gap-0.5">
          <Btn label="Previous round ([)" onClick={() => scene.seekRound(-1)}><SkipBack /></Btn>
          <button type="button" className="replay-btn mx-0.5 !h-9 !w-11 bg-white/12" aria-label={s.playing ? 'Pause (space)' : 'Play (space)'} title={s.playing ? 'Pause (space)' : 'Play (space)'} onClick={() => clock.toggle()}>
            {s.playing ? <Pause fill="currentColor" strokeWidth={0} /> : <Play fill="currentColor" strokeWidth={0} />}
          </button>
          <Btn label="Next round (])" onClick={() => scene.seekRound(1)}><SkipForward /></Btn>
          <TimeReadout />
          <LiveButton />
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
          {/* What only a standing picture or a loop needs comes with it */}
          {!s.playing && (
            <>
              <Btn label="One tick back (,)" onClick={() => clock.step(-1)} className="replay-tall max-sm:hidden"><ChevronLeft /></Btn>
              <Btn label="One tick forward (.)" onClick={() => clock.step(1)} className="replay-tall max-sm:hidden"><ChevronRight /></Btn>
            </>
          )}
          {(s.loop || s.loopStart) && <Btn label={`${loopLabel} (L)`} onClick={() => scene.toggleLoop()} pressed><Repeat />{s.loop ? 'A-B' : 'A'}</Btn>}
          {(s.loop || clipping) && <Btn label={clipping ? 'Stop recording the video' : 'Save the A-B loop as a video'} onClick={onClip} pressed={clipping} className="replay-tall max-sm:hidden"><Film />{clipping && 'Recording'}</Btn>}
        </div>

        <div className="flex items-center gap-0.5">
          <div role="radiogroup" aria-label="Camera" className="flex items-center gap-0.5">
            {MAIN_CAMERAS.map((mode) => {
              const { label, key, icon: Icon, title } = cameraOf(mode)!
              return (
                <button key={mode} type="button" role="radio" aria-checked={s.camera === mode} className="replay-btn" title={`${label} (${key}): ${title}`} aria-label={label} onClick={() => setCamera(mode)}>
                  <Icon />
                  <span className={s.camera === mode ? 'max-sm:hidden' : 'max-lg:hidden'}>{label}</span>
                </button>
              )
            })}
          </div>
          <DropdownMenu onOpenChange={onMenu}>
            <DropdownMenuTrigger className="replay-btn" aria-label="More cameras" title={other ? `${other.label} (${other.key}): ${other.title}` : 'More cameras'} data-on={other ? '' : undefined}>
              {other ? <other.icon /> : null}
              <span className={cn(other && 'max-sm:hidden')}>{other?.label ?? (s.camera === 'impact' ? 'Hit' : 'More')}</span>
              <ChevronDown className="!size-3.5 opacity-70" />
            </DropdownMenuTrigger>
            <Menu className="w-52" align="center">
              <DropdownMenuRadioGroup value={s.camera} onValueChange={(mode) => setCamera(mode as CameraMode)}>
                {CAMERA_MENU.map(({ title, modes }) => (
                  <DropdownMenuGroup key={title}>
                    <DropdownMenuLabel>{title}</DropdownMenuLabel>
                    {modes.map((mode) => {
                      const c = cameraOf(mode)!
                      return (
                        <DropdownMenuRadioItem key={mode} value={mode} closeOnClick title={c.title} className="pr-2 data-checked:bg-white/14 [&>[data-slot=dropdown-menu-radio-item-indicator]]:hidden">
                          <c.icon />
                          {c.label}
                          <DropdownMenuShortcut>{c.key}</DropdownMenuShortcut>
                        </DropdownMenuRadioItem>
                      )
                    })}
                  </DropdownMenuGroup>
                ))}
              </DropdownMenuRadioGroup>
            </Menu>
          </DropdownMenu>
        </div>

        <div className="flex items-center justify-end gap-0.5">
          <Btn label="TV missiles, hit and miss (M)" onClick={() => toggle('missiles')} pressed={panel === 'missiles'}><Crosshair /><span className="max-xl:hidden">Missiles</span></Btn>
          <Btn label="Scoreboard and statistics (Tab)" onClick={() => toggle('stats')} pressed={panel === 'stats'}><BarChart3 /><span className="max-xl:hidden">Stats</span></Btn>
          <Btn label="What the view shows" onClick={() => toggle('view')} pressed={panel === 'view'}><Settings2 /></Btn>
          <DropdownMenu onOpenChange={onMenu}>
            <DropdownMenuTrigger className="replay-btn" aria-label="More" title="More: kills, loop, link, picture, keys"><Ellipsis /></DropdownMenuTrigger>
            <Menu className="w-64" align="end">
              <Item icon={<ChevronsLeft />} hint="P" onClick={() => scene.seekKill(-1)}>Previous kill</Item>
              <Item icon={<ChevronsRight />} hint="N" onClick={() => scene.seekKill(1)}>Next kill</Item>
              <Item icon={<RotateCcw />} hint="R" onClick={() => scene.instantReplay()}>Replay the last kill slowly</Item>
              <Item icon={<Repeat />} hint="L" onClick={() => scene.toggleLoop()}>{loopLabel}</Item>
              <DropdownMenuSeparator />
              <Item icon={<Link2 />} onClick={onShare}>Copy a link to this moment</Item>
              <Item icon={<Camera />} onClick={onScreenshot}>Save a picture</Item>
              <Item icon={<Film />} onClick={onClip} disabled={!s.loop && !clipping}>{clipping ? 'Stop recording' : 'Save the A-B loop as a video'}</Item>
              <DropdownMenuSeparator />
              <Item icon={<Keyboard />} hint="?" onClick={() => toggle('help')}>Keys</Item>
            </Menu>
          </DropdownMenu>
          <Btn label={fullscreen ? 'Leave full screen (Enter)' : 'Full screen (Enter)'} onClick={onFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</Btn>
        </div>
      </div>
    </div>
  )
}

/** A menu over the picture. After a click the keys are the player's again; the keyboard's focus goes back to the button */
function Menu({ className, ...props }: React.ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent side="top" sideOffset={8} finalFocus={(by) => by === 'keyboard'} className={cn('dark bg-[rgb(14_17_22/.97)] text-[#dfe5ee]', className)} {...props} />
}

function Item({ icon, hint, children, ...props }: { icon: React.ReactNode; hint?: string } & React.ComponentProps<typeof DropdownMenuItem>) {
  return (
    <DropdownMenuItem {...props}>
      {icon}
      {children}
      {hint && <DropdownMenuShortcut>{hint}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  )
}

export function Btn({ label, title, pressed, className, ...props }: { label: string; pressed?: boolean } & React.ComponentProps<'button'>) {
  return <button type="button" aria-label={label} title={title ?? label} aria-pressed={pressed} className={cn('replay-btn', className)} {...props} />
}

/** Of a recording that still runs: lit at the live point, else how far behind it the picture is and the way back */
function LiveButton() {
  const { clock } = useScene()
  const stream = useHudState((s) => s.stream)
  if (!stream) return null
  const { following, behind, waiting } = stream
  return (
    <button
      type="button"
      className="replay-btn mr-1 bg-white/8"
      aria-label={following ? 'You are watching live' : `${formatTicks(behind * TICK_RATE)} behind: go to live (End)`}
      title={following ? (waiting ? 'Waiting for the next minute: it goes on by itself' : 'You are watching live') : 'Go to live (End)'}
      onClick={() => clock.goLive()}
    >
      <span className={cn('size-2 rounded-full', following ? 'bg-[#ff3b30]' : 'bg-white/45', waiting && 'animate-pulse')} />
      <span className="font-semibold">Live</span>
      {!following && behind > 0 && <span className="text-white/65">-{formatTicks(behind * TICK_RATE)}</span>}
    </button>
  )
}

/** The time in the recording, written by the frame loop */
function TimeReadout() {
  const scene = useScene()
  const ref = useRef<HTMLSpanElement>(null)
  const { startTick, endTick } = scene.replay
  const live = useHudState((s) => s.stream !== null)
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
      <span ref={ref} className="inline-block min-w-[46px] font-semibold text-white" />{!live && <> / {formatTicks(endTick - startTick)}</>}
    </span>
  )
}
