import { Link } from '@tanstack/react-router'
import { Bookmark, ChevronDown, Circle, Play, Square } from 'lucide-react'
import { toast } from 'sonner'
import { useHubEvent } from '@/api/hub'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useRecording, useRecordingAction, useRecordingUpdate } from '@/replay/api'

/**
 * The server's match recording: Record starts one by hand; while one runs the button says so and its menu stops it,
 * sets a bookmark or plays what is there so far. Nothing shows on a WebAdmin without recordings.
 */
export function RecordingControl({ serverId }: { serverId: string }) {
  const recording = useRecording(serverId)
  const action = useRecordingAction(serverId)
  const update = useRecordingUpdate()
  useHubEvent('RecordingEvent', update)
  if (!recording.data) return null
  const { state, replayId, trigger, autoRecord } = recording.data

  if (state !== 'recording') {
    return (
      <Button
        variant="outline"
        disabled={action.isPending}
        title={state === 'armed' ? 'Waits for the match to start and records it. Click to record from now on' : autoRecord ? 'Matches are recorded by themselves. Click to record from now on' : 'Record from now on'}
        onClick={() => action.mutate({ action: 'start' }, { onSuccess: () => toast.success('Recording') })}
      >
        <Circle data-icon="inline-start" className={cn('text-red-500', state === 'armed' && 'fill-current')} />
        {state === 'armed' ? 'Record now' : 'Record'}
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" title={trigger === 'match' ? 'The match is being recorded' : 'Being recorded'} />}>
        <span data-icon="inline-start" className="size-2.5 animate-pulse rounded-full bg-red-500" />
        Recording
        <ChevronDown data-icon="inline-end" className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuItem onClick={() => action.mutate({ action: 'mark' }, { onSuccess: () => toast.success('Bookmark set') })}>
          <Bookmark />
          Set a bookmark
        </DropdownMenuItem>
        {replayId && (
          <DropdownMenuItem render={<Link to="/replays/$replayId" params={{ replayId }} />}>
            <Play />
            Watch it so far
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => action.mutate({ action: 'stop' }, { onSuccess: () => toast.success('Recording saved') })}>
          <Square />
          Stop recording
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
