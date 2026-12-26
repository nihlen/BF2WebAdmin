import { useNavigate, useParams } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { isSpectatorMoveKey, SPECTATOR_KEYS } from '@/viewer/keys'
import { LOCAL_ID, NoLocalReplayError, openReplay, useGrowingReplay } from '@/replay/api'
import type { CameraMode } from '@/replay/cameras'
import type { ClockEvent } from '@/replay/clock'
import { formatTicks, mapTitle } from '@/replay/format-text'
import { SceneContext, useHudState, useScene } from '@/replay/hud/context'
import { cameras, Controls, type Panel } from '@/replay/hud/controls'
import { CrewPanel } from '@/replay/hud/crew-panel'
import { Chat, KillFeed, Observed } from '@/replay/hud/feed'
import { GameHud } from '@/replay/hud/game-hud'
import { gameHudBars, gameHudGap } from '@/replay/hud/game-hud/assets'
import { type HudMode, HudModeNote, hudModes } from '@/replay/hud/hud-mode'
import { Minimap } from '@/replay/hud/minimap'
import { HelpPanel, MissilePanel, StatsPanel, ViewPanel } from '@/replay/hud/panels'
import { RoundBanner, Scoreboard } from '@/replay/hud/scoreboard'
import { crewTitles } from '@/replay/match'
import { ReplayScene } from '@/replay/scene'
import { getSettings, subscribeSettings, updateSettings, useSettings } from '@/replay/settings'
import { TICK_RATE } from '@/replay/types'
import { readUrlState, writeUrlState } from '@/replay/url-state'
import '@/replay/replay.css'

type Loading = { replay: number; map: number; models: number; title: string }

/** The replay player: the whole window, with nothing of the admin UI around it */
export function ReplayPage() {
  const { replayId } = useParams({ strict: false }) as { replayId: string }
  // Another replay, or the same one grown, is another player: everything of the old one goes
  const [loads, setLoads] = useState(0)
  return <Player key={`${replayId} ${loads}`} id={replayId} onReload={() => setLoads((n) => n + 1)} />
}

function Player({ id, onReload }: { id: string; onReload: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [scene, setScene] = useState<ReplayScene | null>(null)
  const [loading, setLoading] = useState<Loading>({ replay: 0, map: 0, models: 0, title: '' })
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    const abort = new AbortController()
    let created: ReplayScene | null = null
    const run = async () => {
      const replay = await openReplay(id, abort.signal, (share) => setLoading((l) => ({ ...l, replay: share })))
      if (abort.signal.aborted || !container.current) return
      created = new ReplayScene(container.current, replay, getSettings())
      created.onLost = () => setError(new Error('The graphics card stopped drawing. Reload the page to go on, with Low quality if it happens again.'))
      const names = crewTitles(created.match).join(' vs ')
      setLoading((l) => ({ ...l, title: [names, mapTitle(replay.head.map)].filter(Boolean).join(', ') }))
      restoreFromUrl(created)
      setScene(created)
      await created.load((p) => setLoading((l) => ({ ...l, ...p })), abort.signal)
      if (!abort.signal.aborted) setReady(true)
    }
    run().catch((e: unknown) => {
      if (abort.signal.aborted) return
      console.error('[replay]', e)
      setError(e)
    })
    return () => {
      abort.abort()
      created?.dispose()
      setScene(null)
      setReady(false)
    }
  }, [id])

  useEffect(() => (scene ? subscribeSettings(() => scene.applySettings(getSettings())) : undefined), [scene])

  // The scene, for the browser checks (scripts/replay-shots.mjs)
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __replay?: ReplayScene | null }).__replay = scene
  }, [scene])

  return (
    <div className="replay-root dark fixed inset-0 overflow-hidden">
      <title>{loading.title ? `${loading.title} - BF2 Web Admin` : 'Replay - BF2 Web Admin'}</title>
      {/* isolate: the name plates stay under the HUD */}
      <div ref={container} className="absolute inset-0 isolate" />
      {scene && ready && (
        <SceneContext value={scene}>
          <Hud id={id} onReload={onReload} />
        </SceneContext>
      )}
      {error !== null ? <LoadError error={error} /> : !ready && <LoadingScreen loading={loading} />}
    </div>
  )
}

function LoadingScreen({ loading }: { loading: Loading }) {
  const total = loading.replay * 0.3 + loading.map * 0.45 + loading.models * 0.25
  const step = loading.replay < 1 ? 'Reading the recording' : loading.map < 1 ? 'Loading the map' : loading.models < 1 ? 'Loading the helicopters' : 'Starting'
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-[#0b0d11] p-6" role="status">
      <p className="min-h-7 text-center text-xl font-semibold tracking-tight">{loading.title}</p>
      <div className="w-full max-w-sm">
        <div className="h-1 overflow-hidden bg-white/12" role="progressbar" aria-label="Loading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(total * 100)}>
          <div className="h-full bg-white transition-[width] duration-200" style={{ width: `${total * 100}%` }} />
        </div>
        <p className="mt-2 flex justify-between text-[13px] text-white/60">
          <span>{step}</span>
          <span>{Math.round(total * 100)}%</span>
        </p>
      </div>
    </div>
  )
}

function LoadError({ error }: { error: unknown }) {
  const navigate = useNavigate()
  const lost = error instanceof NoLocalReplayError
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#0b0d11] p-6 text-center">
      <p className="text-lg font-semibold">{lost ? 'Open the file again' : 'This replay could not be opened'}</p>
      <p className="max-w-md text-sm text-white/65">{lost ? 'A file from your computer is only kept until the page is reloaded.' : errorMessage(error)}</p>
      <Button onClick={() => void navigate({ to: '/replays' })}>Back to the replays</Button>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// The state in the URL (replay/url-state.ts)

function restoreFromUrl(scene: ReplayScene) {
  const { tick, player, camera, shot, paused } = readUrlState(location.search)
  if (tick !== null) scene.clock.seek(scene.replay.startTick + tick)
  // The camera around a hit has no button of its own
  const mode = camera === 'impact' ? camera : cameras.find((c) => c.mode === camera)?.mode
  if (mode || player >= 0) scene.setCamera(mode ?? 'pov', player >= 0 ? player : undefined)
  if (shot !== null && scene.match.launches[shot]) scene.selectLaunch(shot)
  scene.startPaused = paused
}

function stateUrl(scene: ReplayScene) {
  const query = writeUrlState({
    tick: scene.clock.tick - scene.replay.startTick, player: scene.playerId, camera: scene.cameraMode, shot: scene.selectedLaunch?.index ?? null, paused: !scene.clock.playing,
  })
  return `${location.origin}${location.pathname}?${query}`
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// ---------------------------------------------------------------------------------------------------------------------

/** While the match is still recorded: the minutes that came since the file was read, a click away */
function MoreRecorded({ id, onReload }: { id: string; onReload: () => void }) {
  const scene = useScene()
  const { replay } = scene
  const { data } = useGrowingReplay(id, !replay.foot)
  if (replay.foot || !data) return null
  const seconds = Math.round(data.durationSeconds - (replay.endTick - replay.startTick) / TICK_RATE)
  if (seconds < 5) return data.endedAt ? null : <span className="self-start text-[12.5px] text-white/70 [text-shadow:0_1px_3px_#000]">Still recording</span>
  return (
    <button
      type="button"
      className="replay-btn pointer-events-auto self-start bg-[var(--plate)]"
      onClick={() => {
        history.replaceState(history.state, '', stateUrl(scene))
        onReload()
      }}
    >
      {formatTicks(seconds * TICK_RATE)} more recorded: load
    </button>
  )
}

/** Tab held longer than this only shows the scoreboard for as long */
const TAB_HOLD_MS = 300

function Hud({ id, onReload }: { id: string; onReload: () => void }) {
  const scene = useScene()
  const navigate = useNavigate()
  const settings = useSettings()
  // A link to a missile opens with its numbers
  const [panel, setPanel] = useState<Panel>(() => (scene.selectedLaunch && window.innerWidth >= 640 ? 'missiles' : null))
  const panelNow = useRef(panel)
  useEffect(() => {
    // Closing the missiles leaves the picked one: the view and the speed go back to what they were
    if (panelNow.current === 'missiles' && panel === null) scene.selectLaunch(null)
    panelNow.current = panel
  }, [scene, panel])
  /** Another panel over a picked missile's gives its place back when it closes */
  const close = useCallback(() => setPanel((p) => (p !== 'missiles' && scene.selectedLaunch ? 'missiles' : null)), [scene])
  const toggle = useCallback((name: Panel) => (panelNow.current === name ? close() : setPanel(name)), [close])
  const [hud, setHud] = useState<HudMode>('full')
  // Counts the changes: each shows for a moment what is on
  const [hudChanges, setHudChanges] = useState(0)
  const hudNow = useRef<HudMode>('full')
  useEffect(() => {
    scene.setClean(hud !== 'full')
  }, [scene, hud])
  const showHud = useCallback((mode: HudMode) => {
    hudNow.current = mode
    setHud(mode)
    setHudChanges((n) => n + 1)
  }, [])
  const [menu, setMenu] = useState(false)
  const [idle, setIdle] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [clipping, setClipping] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  // The game's own HUD is in the picture: what is at the bottom moves above its bars
  const [gameHud, setGameHud] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  const { playing, camera, player, launch, still } = useHudState((s) => ({
    playing: s.playing, camera: s.camera, player: s.observed?.id ?? -1, launch: s.launch, still: s.playing ? -1 : s.tick,
  }))
  const { replay, match } = scene

  const fileName = [replay.head.map, ...crewTitles(match)].join('-').replace(/[^\w-]+/g, '_')

  // The address follows what is shown when the picture stands still or the camera changes, not while it plays
  useEffect(() => {
    if (id === LOCAL_ID) return
    const timer = setTimeout(() => history.replaceState(history.state, '', stateUrl(scene)), 400)
    return () => clearTimeout(timer)
  }, [scene, playing, camera, launch, still, id])

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void document.documentElement.requestFullscreen().catch(() => toast.error('The browser refused full screen'))
  }, [])
  useEffect(() => {
    const change = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])

  // The controls leave the picture when the mouse rests while it plays
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const wake = () => {
      setIdle(false)
      clearTimeout(timer)
      timer = setTimeout(() => setIdle(true), 4000)
    }
    wake()
    window.addEventListener('pointermove', wake)
    window.addEventListener('pointerdown', wake)
    window.addEventListener('keydown', wake)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pointermove', wake)
      window.removeEventListener('pointerdown', wake)
      window.removeEventListener('keydown', wake)
    }
  }, [])

  const share = () =>
    navigator.clipboard.writeText(stateUrl(scene)).then(
      () => toast.success('Link to this moment copied'),
      () => toast.error('Could not copy the link'),
    )

  const screenshot = async () => {
    const blob = await scene.screenshot()
    if (blob) download(blob, `${fileName}-${formatTicks(scene.clock.tick - replay.startTick).replace(':', 'm')}.png`)
  }

  const clip = () => {
    if (recorder.current) {
      recorder.current.stop()
      return
    }
    const { loop } = scene.clock
    if (!loop) return
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t))
    if (!type) {
      toast.error('This browser cannot record video')
      return
    }
    const media = new MediaRecorder(scene.canvas.captureStream(60), { mimeType: type, videoBitsPerSecond: 16_000_000 })
    const chunks: Blob[] = []
    const range = { ...loop }
    // The clock jumps back at the loop's end within a frame: its event says so at any speed. Without the loop (cleared,
    // or left by a seek) the clip ends too
    const stop = () => media.state === 'recording' && media.stop()
    const watch = (tick: number) => void ((tick >= range.to || !scene.clock.loop) && stop())
    const loops = (event: ClockEvent) => void (event === 'loop' && stop())
    media.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    media.onstop = () => {
      scene.onFrame.delete(watch)
      scene.onClock.delete(loops)
      for (const track of media.stream.getTracks()) track.stop()
      recorder.current = null
      setClipping(false)
      download(new Blob(chunks, { type }), `${fileName}-clip.webm`)
    }
    scene.clock.seek(range.from)
    scene.clock.play()
    media.start(1000)
    recorder.current = media
    setClipping(true)
    scene.onFrame.add(watch)
    scene.onClock.add(loops)
  }
  useEffect(() => () => void (recorder.current?.state === 'recording' && recorder.current.stop()), [])

  const pickPlayer = useCallback(
    (n: number) => {
      const seats = ([0, 1] as const).flatMap((crew) => [0, 1].map((seat) => scene.world.lineUp(crew, scene.clock.tick)[seat]?.id ?? -1))
      if (seats[n] >= 0) scene.setPlayer(seats[n])
    },
    [scene],
  )

  useEffect(() => {
    const { clock } = scene
    const setCamera = (mode: CameraMode) => scene.setCamera(mode, scene.playerId < 0 ? scene.observedId : scene.playerId)
    const byKey = new Map(cameras.map((c) => [`${/\d/.test(c.key) ? 'Digit' : 'Key'}${c.key}`, c.mode]))
    const typing = (e: KeyboardEvent) =>
      e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(e.target.type)) || e.target instanceof HTMLSelectElement

    // Tab shows the scoreboard: a tap opens or closes it, held down it goes when the key comes up, as in the game
    let tab: { at: number; before: Panel } | null = null
    const releaseTab = (always: boolean) => {
      if (tab && (always || performance.now() - tab.at > TAB_HOLD_MS)) setPanel(tab.before)
      tab = null
    }

    const down = (e: KeyboardEvent) => {
      // An open menu has the keys
      if (e.ctrlKey || e.metaKey || (e.target instanceof Element && e.target.closest('[role=menu]'))) return
      // Shift and Tab still goes through the buttons, for those who play without a mouse
      if (e.code === 'Tab' && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        if (e.repeat) return
        if (panelNow.current === 'stats') close()
        else {
          tab = { at: performance.now(), before: panelNow.current }
          setPanel('stats')
        }
        return
      }
      if (typing(e)) return
      const flying = SPECTATOR_KEYS.has(e.code) && !e.code.startsWith('Arrow')
      if (flying) {
        if (isSpectatorMoveKey(e.code) && scene.cameraMode !== 'free') scene.setCamera('free')
        scene.setKey(e.code, true)
        e.preventDefault()
        return
      }
      if (e.altKey) return
      // A focused button keeps Enter and space for itself
      const onButton = e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')
      if (onButton && (e.code === 'Space' || e.code === 'Enter')) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'range' && e.code.startsWith('Arrow')) return
      const mode = byKey.get(e.code)
      if (mode) setCamera(mode)
      else if (e.key === '?') toggle('help')
      else if (/^Digit[1-4]$/.test(e.code)) pickPlayer(Number(e.code.slice(5)) - 1)
      else {
        switch (e.code) {
          case 'Space': clock.toggle(); break
          case 'Comma': clock.step(-1); break
          case 'Period': clock.step(1); break
          case 'ArrowLeft': scene.seekSeconds(-5); break
          case 'ArrowRight': scene.seekSeconds(5); break
          case 'ArrowUp': clock.shiftSpeed(1); break
          case 'ArrowDown': clock.shiftSpeed(-1); break
          case 'Digit0': clock.setSpeed(1); break
          case 'BracketLeft': scene.seekRound(-1); break
          case 'BracketRight': scene.seekRound(1); break
          case 'KeyN': scene.seekKill(1); break
          case 'KeyP': scene.seekKill(-1); break
          case 'KeyR': scene.instantReplay(); break
          case 'KeyL': scene.toggleLoop(); break
          case 'KeyM': toggle('missiles'); break
          case 'KeyJ': toggle('stats'); break
          case 'KeyX': updateSettings({ xray: !getSettings().xray }); break
          case 'KeyH': showHud(hudModes[(hudModes.findIndex((m) => m.mode === hudNow.current) + 1) % hudModes.length].mode); break
          case 'KeyZ': scene.inspectLaunch(); break
          case 'Minus': scene.changeFlySpeed(0.7); break
          case 'Equal': scene.changeFlySpeed(1.4); break
          case 'Enter': toggleFullscreen(); break
          case 'Escape':
            if (document.querySelector('[data-replay-panel]')) close()
            else if (hudNow.current !== 'full') showHud('full')
            else scene.selectLaunch(null)
            break
          default: return
        }
      }
      e.preventDefault()
    }
    const up = (e: KeyboardEvent) => {
      scene.setKey(e.code, false)
      if (e.code === 'Tab') releaseTab(false)
      if (e.code === 'AltLeft' || e.code === 'AltRight') e.preventDefault()
    }
    const blur = () => {
      scene.clearKeys()
      releaseTab(true)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [scene, pickPlayer, toggleFullscreen, showHud, close, toggle])

  useEffect(() => {
    // The game's TV effect: black becomes 0.16 and white 0.75. On the very frame the picture changes, which the HUD's state
    // is up to a twelfth of a second behind
    const frame = () => {
      const filter = scene.view.tv && settings.tvFilter ? 'grayscale(1) contrast(0.65) brightness(0.91)' : ''
      if (filter !== shown) scene.canvas.style.filter = shown = filter
    }
    let shown: string | null = null
    frame()
    scene.onFrame.add(frame)
    return () => void scene.onFrame.delete(frame)
  }, [scene, settings.tvFilter])

  const away = settings.autoHide && idle && playing && !panel && !menu
  // Name plates and buttons do not take the canvas' drags: only the parts that need the pointer have it
  return (
    <div className={cn('pointer-events-none absolute inset-0 flex flex-col', away && 'cursor-none')} data-observed={player}>
      {hud !== 'none' && (settings.gameHud || hud === 'game') && <GameHud above={controls} onShow={setGameHud} />}
      {hudChanges > 0 && <HudModeNote key={hudChanges} mode={hud} />}
      {hud === 'full' && (
        <>
          <div className="absolute inset-x-0 top-0 flex justify-center">
            <div className="flex flex-col items-center">
              <Scoreboard />
              <RoundBanner />
            </div>
          </div>

          <div className="absolute top-3 left-3 flex flex-col gap-2 max-sm:top-[74px]">
            <div className="flex items-center gap-2">
              <button type="button" className="replay-btn pointer-events-auto bg-[var(--plate)]" onClick={() => void navigate({ to: '/replays' })} aria-label="Back to the replays" title="Back to the replays">
                <ArrowLeft />
              </button>
              <span className="text-[13px] font-medium text-white/85 [text-shadow:0_1px_3px_#000] max-xl:hidden">{mapTitle(replay.head.map)}</span>
            </div>
            <MoreRecorded id={id} onReload={onReload} />
            {settings.minimap && <Minimap className="pointer-events-auto replay-minimap cursor-pointer rounded-md ring-1 ring-white/12" />}
          </div>

          <div className="absolute top-3 right-3 flex max-w-[46vw] flex-col items-end gap-2 max-[1500px]:top-14 max-sm:top-[74px]">{settings.killFeed && <KillFeed />}</div>

          <div className="mt-auto" />
          <div className="relative flex items-end justify-between gap-3 px-3 pb-2" style={gameHud ? { marginBottom: gameHudBars } : undefined}>
            <div className="flex flex-col gap-2">
              {settings.chat && <div className="replay-tall max-sm:mb-14"><Chat /></div>}
              {settings.crewPanels && <div className="replay-tall max-sm:hidden"><CrewPanel index={0} /></div>}
            </div>
            {/* Between the game's bars, where nothing of its HUD is */}
            <div className={gameHud ? cn('replay-tall absolute top-full left-1/2 flex -translate-x-1/2 items-center justify-center transition-opacity duration-300 max-sm:hidden', away && 'opacity-0') : 'absolute bottom-2 left-1/2 -translate-x-1/2'} style={gameHud ? gameHudGap : undefined}>
              <Observed compact={gameHud} />
            </div>
            {settings.crewPanels && <div className="replay-tall max-sm:hidden"><CrewPanel index={1} /></div>}
          </div>

          {/* Positioned, or the game's HUD is painted over it */}
          <div ref={controls} className={cn('relative transition-[opacity,margin] duration-300', away && 'pointer-events-none opacity-0 [&_*]:!pointer-events-none')}>
            <Controls
              panel={panel}
              onPanel={toggle}
              onShare={() => void share()}
              onScreenshot={() => void screenshot()}
              onClip={clip}
              clipping={clipping}
              onFullscreen={toggleFullscreen}
              fullscreen={fullscreen}
              onMenu={setMenu}
            />
          </div>

          {(panel === 'missiles' || panel === 'view') && (
            <div data-replay-panel className="absolute top-14 right-3 bottom-[270px] max-[1500px]:top-24 flex flex-col items-end max-sm:inset-x-2 max-sm:top-auto max-sm:bottom-[146px] max-sm:max-h-[52svh]">
              {panel === 'missiles' ? <MissilePanel onClose={close} /> : <ViewPanel onClose={close} />}
            </div>
          )}
        </>
      )}
      {/* Without the HUD too */}
      {(panel === 'stats' || (panel === 'help' && hud === 'full')) && (
        <div data-replay-panel className="absolute inset-x-3 top-[88px] bottom-[130px] flex items-center justify-center">{panel === 'stats' ? <StatsPanel onClose={close} /> : <HelpPanel onClose={close} />}</div>
      )}
    </div>
  )
}
