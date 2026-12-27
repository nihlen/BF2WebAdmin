import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import type { LiveSource, LiveStatus } from './live'
import type { Opened } from './player'
import { prepare } from './prepare'
import { readLive, readReplay } from './read'
import type { ReplaySummary } from './types'

// The replays' web API (docs/replays.md) and the ways a replay is opened: from the server, or a file of the visitor's own.

export type ReplayFilter = { serverId?: string; map?: string; player?: string }
export type RecordingState = { state: 'idle' | 'armed' | 'recording'; replayId: string | null; startedAt: string | null; trigger: 'match' | 'manual' | null; autoRecord: boolean }

/** The made-up match of mock.ts, in the dev server only: /replays/mock, and in the list with ?mock */
const mockEnabled = import.meta.env.DEV
const isMockId = (id: string) => mockEnabled && id.startsWith('mock')
const listMocks = () => mockEnabled && new URLSearchParams(location.search).has('mock')

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { credentials: 'same-origin', ...init })
  if (!response.ok) {
    const text = await response.text()
    let body: unknown = text
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      // Plain text
    }
    throw new ApiError(response.status, body)
  }
  return response
}

async function json<T>(path: string, init?: RequestInit) {
  const response = await request(path, init)
  // Without the endpoint the server answers the app's page
  if (!response.headers.get('content-type')?.includes('json')) throw new ApiError(404, 'This server has no replays yet: update WebAdmin')
  return (await response.json()) as T
}

const pageSize = 50

export const replaysQuery = (filter: ReplayFilter, take = pageSize) =>
  queryOptions({
    queryKey: ['replays', filter, take],
    queryFn: async () => {
      if (listMocks()) {
        const { mockSummaries } = await import('./mock')
        const items = mockSummaries().filter((r) => (!filter.map || r.map === filter.map) && (!filter.player || r.players.some((p) => p.name.toLowerCase().includes(filter.player!.toLowerCase()))))
        return { items, total: items.length }
      }
      const query = new URLSearchParams({ skip: '0', take: `${take}` })
      for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value)
      return json<{ items: ReplaySummary[]; total: number }>(`/api/replays?${query}`)
    },
    retry: false,
    // A recording in progress grows
    refetchInterval: (q) => (q.state.data?.items.some((r) => !r.endedAt) ? 10_000 : false),
  })

export function useDeleteReplay() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => request(`/api/replays/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['replays'] }),
  })
}

export const replayFileUrl = (id: string) => `/api/replays/${encodeURIComponent(id)}/file`

const recordingQuery = (serverId: string) =>
  queryOptions({
    queryKey: ['recording', serverId],
    queryFn: () => json<RecordingState>(`/api/servers/${encodeURIComponent(serverId)}/recording`),
    retry: false,
    refetchInterval: (q) => (q.state.data ? 5_000 : false),
  })

export const useRecording = (serverId: string) => useQuery(recordingQuery(serverId))

/** Asks for a server's state again after the hub said it changed */
export function useRecordingUpdate() {
  const queryClient = useQueryClient()
  return (serverId: string) => {
    void queryClient.invalidateQueries({ queryKey: recordingQuery(serverId).queryKey })
    void queryClient.invalidateQueries({ queryKey: ['replays'] })
  }
}

export function useRecordingAction(serverId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: { action: 'start' | 'stop' | 'mark'; label?: string }) =>
      json<RecordingState>(`/api/servers/${encodeURIComponent(serverId)}/recording`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    onSuccess: (state) => {
      queryClient.setQueryData(recordingQuery(serverId).queryKey, state)
      void queryClient.invalidateQueries({ queryKey: ['replays'] })
    },
  })
}

// -------------------------------------------------------------------------------------------------------------------
// Opening

/** The id in the URL of a file opened from this computer: it lives in this page only */
export const LOCAL_ID = 'local'
let localFile: File | null = null
export const setLocalReplay = (file: File) => (localFile = file)

/** A running recording for the admins: without a delay, so about a minute behind the game */
const liveSource = (id: string): LiveSource => ({
  status: (signal) => json<LiveStatus>(`/api/replays/${encodeURIComponent(id)}/live`, { signal }),
  bytes: async (from, to, signal) => new Uint8Array(await (await request(replayFileUrl(id), { signal, headers: { Range: `bytes=${from}-${to - 1}` } })).arrayBuffer()),
})

/** Loads and decodes a replay */
export async function openReplay(id: string, signal: AbortSignal, onProgress: (share: number) => void): Promise<Opened> {
  if (isMockId(id)) {
    const { createMockReplay } = await import('./mock')
    onProgress(1)
    const replay = createMockReplay()
    // mock-<map>: the same match on another map
    if (id.startsWith('mock-') && !/^mock-\d+$/.test(id)) replay.head.map = id.slice(5)
    return prepare(replay)
  }
  if (id === LOCAL_ID) {
    if (!localFile) throw new Error('A file from your computer is only kept until the page is reloaded. Open it again.')
    return readReplay(new Response(localFile), signal, onProgress)
  }
  const summary = await json<ReplaySummary>(`/api/replays/${encodeURIComponent(id)}`, { signal })
  if (!summary.endedAt) return readLive(liveSource(id), signal, onProgress)
  return readReplay(await request(replayFileUrl(id), { signal }), signal, onProgress)
}
