import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import type { Replay, ReplaySummary } from './types'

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

/** A recording that still runs, for its new minutes: its summary every 10 seconds until it has ended */
export const useGrowingReplay = (id: string, growing: boolean) =>
  useQuery({
    queryKey: ['replay', id],
    queryFn: () => json<ReplaySummary>(`/api/replays/${encodeURIComponent(id)}`),
    enabled: growing && id !== LOCAL_ID && !isMockId(id),
    retry: false,
    refetchInterval: (q) => (q.state.data?.endedAt ? false : 10_000),
  })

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

async function download(url: string, signal: AbortSignal, onProgress: (share: number) => void) {
  const response = await request(url, { signal })
  const total = Number(response.headers.get('content-length')) || 0
  if (!response.body) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array[] = []
  let length = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    length += value.length
    // Compressed on the way, more comes out than the header says
    if (total) onProgress(Math.min(length / total, 1))
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

export class NoLocalReplayError extends Error {}

/** Loads and decodes a replay. The first half of the progress is the download, the second the decoding */
export async function openReplay(id: string, signal: AbortSignal, onProgress: (share: number) => void): Promise<Replay> {
  if (isMockId(id)) {
    const { createMockReplay } = await import('./mock')
    onProgress(1)
    const replay = createMockReplay()
    // mock-<map>: the same match on another map
    if (id.startsWith('mock-') && !/^mock-\d+$/.test(id)) replay.head.map = id.slice(5)
    return replay
  }
  let bytes: Uint8Array
  if (id === LOCAL_ID) {
    if (!localFile) throw new NoLocalReplayError('The file is no longer open')
    bytes = new Uint8Array(await localFile.arrayBuffer())
  } else bytes = await download(replayFileUrl(id), signal, (share) => onProgress(share * 0.6))
  signal.throwIfAborted()
  const { decodeReplay } = await import('./format')
  const replay = await decodeReplay(bytes, (share) => onProgress(0.6 + share * 0.4))
  signal.throwIfAborted()
  onProgress(1)
  return replay
}
