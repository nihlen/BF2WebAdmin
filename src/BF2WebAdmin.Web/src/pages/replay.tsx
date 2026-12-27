import { useNavigate, useParams } from '@tanstack/react-router'
import { LOCAL_ID, openReplay } from '@/replay/api'
import { ReplayPlayer } from '@/replay/player'

/** The replay player (src/replay/player.tsx), with nothing of the admin UI around it */
export function ReplayPage() {
  const { replayId: id } = useParams({ strict: false }) as { replayId: string }
  const navigate = useNavigate()
  return (
    <ReplayPlayer
      // Another replay is another player: everything of the old one goes
      key={id}
      open={(signal, onProgress) => openReplay(id, signal, onProgress)}
      site="BF2 Web Admin"
      back={{ label: 'Back to the replays', go: () => void navigate({ to: '/replays' }) }}
      linked={id !== LOCAL_ID}
    />
  )
}
