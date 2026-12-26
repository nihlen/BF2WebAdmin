import { useNavigate, useParams } from '@tanstack/react-router'
import { useState } from 'react'
import { LOCAL_ID, openReplay, useGrowingReplay } from '@/replay/api'
import { formatTicks } from '@/replay/format-text'
import { useScene } from '@/replay/hud/context'
import { ReplayPlayer, stateUrl } from '@/replay/player'
import { TICK_RATE } from '@/replay/types'

/** The replay player (src/replay/player.tsx), with nothing of the admin UI around it */
export function ReplayPage() {
  const { replayId: id } = useParams({ strict: false }) as { replayId: string }
  const navigate = useNavigate()
  // Another replay, or the same one grown, is another player: everything of the old one goes
  const [loads, setLoads] = useState(0)
  return (
    <ReplayPlayer
      key={`${id} ${loads}`}
      open={(signal, onProgress) => openReplay(id, signal, onProgress)}
      site="BF2 Web Admin"
      back={{ label: 'Back to the replays', go: () => void navigate({ to: '/replays' }) }}
      linked={id !== LOCAL_ID}
      corner={<MoreRecorded id={id} onReload={() => setLoads((n) => n + 1)} />}
    />
  )
}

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
