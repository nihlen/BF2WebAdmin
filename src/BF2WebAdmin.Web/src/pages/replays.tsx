import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { Download, FolderOpen, Play, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ApiError, errorMessage } from '@/api/client'
import { useConfirm } from '@/components/confirm-dialog'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { useServers } from '@/hooks/use-servers'
import { formatDayTime, formatFull } from '@/lib/format'
import { minimapUrl, smallMinimapUrl } from '@/lib/static-assets'
import { cn } from '@/lib/utils'
import { LOCAL_ID, replayFileUrl, type ReplayFilter, replaysQuery, setLocalReplay, useDeleteReplay } from '@/replay/api'
import { formatBytes, formatTicks, mapTitle } from '@/replay/format-text'
import { scoreStart, shortName, summaryCrews } from '@/replay/match'
import { type ReplaySummary, TICK_RATE } from '@/replay/types'

const all = 'all'

/** The recorded matches: play, download or delete one, or play a file from this computer */
export function ReplaysPage() {
  const [filter, setFilter] = useState<ReplayFilter>({})
  const [player, setPlayer] = useState('')
  const [take, setTake] = useState(50)
  const replays = useQuery(replaysQuery(filter, take))
  const servers = useServers()
  const navigate = useNavigate()
  const [dropping, setDropping] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  // The player filter asks the server when the typing pauses
  useEffect(() => {
    const timer = setTimeout(() => setFilter((f) => (f.player === (player || undefined) ? f : { ...f, player: player || undefined })), 300)
    return () => clearTimeout(timer)
  }, [player])

  const open = (file: File | undefined) => {
    if (!file) return
    if (!/\.bf2r$/i.test(file.name)) {
      toast.error(`${file.name} is not a replay (.bf2r)`)
      return
    }
    setLocalReplay(file)
    void navigate({ to: '/replays/$replayId', params: { replayId: LOCAL_ID } })
  }

  // The maps to pick from: those in the list, kept while a filter narrows it
  const [maps, setMaps] = useState<string[]>([])
  useEffect(() => {
    const found = replays.data?.items.map((r) => r.map) ?? []
    setMaps((known) => (found.every((m) => known.includes(m)) ? known : [...new Set([...known, ...found])].sort()))
  }, [replays.data])

  const items = replays.data?.items ?? []
  const filtered = !!(filter.serverId || filter.map || filter.player)
  const missing = replays.error instanceof ApiError && replays.error.status === 404
  const serverItems = [{ value: all, label: 'Every server' }, ...(servers.data ?? []).map((s) => ({ value: s.id, label: s.name }))]
  const mapItems = [{ value: all, label: 'Every map' }, ...maps.map((m) => ({ value: m, label: mapTitle(m) }))]

  return (
    <div
      className={cn('relative min-h-[60svh] space-y-4', dropping && 'after:pointer-events-none after:absolute after:-inset-2 after:rounded-xl after:border-2 after:border-dashed after:border-primary')}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDropping(false)
        open(e.dataTransfer.files[0])
      }}
    >
      <title>BF2 Web Admin - Replays</title>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold sm:text-2xl">Replays</h1>
          <p className="text-sm text-muted-foreground">Recorded matches, played back in 3D from any camera.</p>
        </div>
        <input ref={input} type="file" accept=".bf2r" className="hidden" onChange={(e) => open(e.target.files?.[0])} />
        <Button variant="outline" onClick={() => input.current?.click()} title="Play a .bf2r file from this computer, or drop one on this page">
          <FolderOpen data-icon="inline-start" />
          Open a file
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Select items={serverItems} value={filter.serverId ?? all} onValueChange={(v) => setFilter((f) => ({ ...f, serverId: v && v !== all ? v : undefined }))}>
          <SelectTrigger className="w-52 max-sm:w-full" aria-label="Server"><SelectValue /></SelectTrigger>
          <SelectContent>{serverItems.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select items={mapItems} value={filter.map ?? all} onValueChange={(v) => setFilter((f) => ({ ...f, map: v && v !== all ? v : undefined }))}>
          <SelectTrigger className="w-44 max-sm:w-[calc(50%-4px)]" aria-label="Map"><SelectValue /></SelectTrigger>
          <SelectContent>{mapItems.map((i) => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}</SelectContent>
        </Select>
        <Input className="w-48 max-sm:w-[calc(50%-4px)]" type="search" placeholder="Player" aria-label="Player" value={player} onChange={(e) => setPlayer(e.target.value)} />
      </div>

      {replays.isPending ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[76px]" />)}</div>
      ) : replays.isError ? (
        <p className="text-sm text-muted-foreground">{missing ? 'This WebAdmin does not record replays yet. A .bf2r file can still be opened.' : errorMessage(replays.error)}</p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-12 text-center">
          <p className="font-medium">{filtered ? 'No replay matches the filters' : 'No replays yet'}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {filtered ? 'Pick another server, map or player.' : "A match is recorded by itself. Anything else can be recorded with Record on the server's page."}
          </p>
        </div>
      ) : (
        <>
          <ul className="divide-y overflow-hidden rounded-xl border">
            {items.map((r) => <ReplayRow key={r.id} replay={r} />)}
          </ul>
          {replays.data.total > items.length && (
            <Button variant="outline" onClick={() => setTake((n) => n + 50)}>
              Show more ({replays.data.total - items.length} left)
            </Button>
          )}
        </>
      )}
    </div>
  )
}

function ReplayRow({ replay }: { replay: ReplaySummary }) {
  const { confirm, dialog } = useConfirm()
  const remove = useDeleteReplay()
  const crews = summaryCrews(replay)
  const recording = !replay.endedAt
  // Without rounds nobody knows who played whom
  const plain = !crews[0].players.length && !crews[1].players.length
  const scoreFrom = scoreStart(replay.rounds)
  const names = plain ? replay.players.map((p) => shortName(p.name)).join(', ') || 'Nobody' : `${crews[0].name} vs ${crews[1].name}`
  const side = (crew: (typeof crews)[number], className?: string) => (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      <span className="h-8 w-1 shrink-0 rounded-sm" style={{ background: crew.team === 2 ? '#4c9dff' : '#ff5a52' }} />
      <span className="min-w-0">
        <span className={cn('block truncate font-medium', crew.won && 'font-semibold')}>{crew.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{crew.players.map(shortName).join(', ')}</span>
      </span>
    </span>
  )

  return (
    <li className="group relative flex items-center gap-4 px-3 py-2.5 hover:bg-muted/50 max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-2">
      <span className="relative h-14 w-24 shrink-0 overflow-hidden rounded-md bg-muted max-md:h-12 max-md:w-16">
        <img
          src={smallMinimapUrl(replay.map)}
          alt=""
          loading="lazy"
          className="absolute inset-0 size-full scale-[1.7] object-cover opacity-70"
          onError={({ currentTarget: image }) => {
            const large = minimapUrl(replay.map)
            if (image.src.endsWith('.webp')) image.src = large
            else image.style.visibility = 'hidden'
          }}
        />
        <Play className="absolute inset-0 m-auto size-5 fill-white text-white opacity-0 transition-opacity group-hover:opacity-100" />
      </span>
      <Link to="/replays/$replayId" params={{ replayId: replay.id }} aria-label={`Play ${names}, ${mapTitle(replay.map)}`} className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset max-md:min-w-[230px] md:max-w-xl">
        {plain ? (
          <span className="col-span-3 min-w-0">
            <span className="line-clamp-2 font-medium" title={names}>{names}</span>
            <span className="block text-xs text-muted-foreground">No rounds</span>
          </span>
        ) : (
          <>
            {side(crews[0])}
            <span className="text-center text-lg leading-tight font-semibold whitespace-nowrap tabular-nums">
              {crews[0].score} : {crews[1].score}
              {scoreFrom > 0 && <span className="block text-[11px] font-normal text-muted-foreground">from round {scoreFrom}</span>}
            </span>
            {side(crews[1])}
          </>
        )}
      </Link>
      <span className="w-44 shrink-0 text-sm max-lg:w-36 max-md:w-auto max-md:flex-1">
        <span className="block font-medium">{mapTitle(replay.map)}</span>
        <span className="block truncate text-xs text-muted-foreground" title={replay.serverName}>{replay.serverName}</span>
      </span>
      <span className="ml-auto shrink-0 text-right text-sm tabular-nums md:w-40">
        {recording ? (
          <span className="flex items-center justify-end gap-1.5 font-medium text-red-400">
            <span className="size-2 animate-pulse rounded-full bg-current" />
            Recording
          </span>
        ) : (
          <span className="block" title={formatFull(replay.startedAt)}>{formatDayTime(replay.startedAt)}</span>
        )}
        <span className="block text-xs text-muted-foreground">
          {formatTicks(replay.durationSeconds * TICK_RATE)}, {formatBytes(replay.sizeBytes)}
          {replay.trigger === 'manual' && ', by hand'}
        </span>
      </span>
      <span className="relative z-[1] flex shrink-0 gap-1">
        <a href={replayFileUrl(replay.id)} download={`${replay.map}-${replay.id}.bf2r`} className={buttonVariants({ variant: 'ghost', size: 'icon' })} aria-label={`Download ${names}`} title="Download the file">
          <Download />
        </a>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Delete ${names}`}
          title={recording ? 'Stop the recording first' : 'Delete'}
          disabled={recording || remove.isPending}
          onClick={() =>
            confirm({
              title: 'Delete this replay?',
              description: `${names} on ${mapTitle(replay.map)}, ${formatFull(replay.startedAt)}. The file is deleted and cannot be brought back.`,
              confirmLabel: 'Delete replay',
              destructive: true,
              onConfirm: () => remove.mutate(replay.id, { onSuccess: () => toast.success('Replay deleted') }),
            })
          }
        >
          <Trash2 />
        </Button>
      </span>
      {dialog}
    </li>
  )
}
