import { LiveFeed, type LiveSource } from './live'
import type { Opened } from './player'
import { type Prepared, prepare } from './prepare'

async function download(response: Response, onProgress: (share: number) => void) {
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

/** Reads and decodes a replay's file. The first part of the progress is the download, the second the decoding */
export async function readReplay(response: Response, signal: AbortSignal, onProgress: (share: number) => void): Promise<Prepared> {
  const bytes = await download(response, (share) => onProgress(share * 0.6))
  signal.throwIfAborted()
  const { decodeReplay } = await import('./format')
  const replay = await decodeReplay(bytes, (share) => onProgress(0.6 + share * 0.4))
  signal.throwIfAborted()
  onProgress(1)
  return prepare(replay)
}

/** Opens a recording that still runs, and goes on with it while it is watched */
export async function readLive(source: LiveSource, signal: AbortSignal, onProgress: (share: number) => void): Promise<Opened> {
  const live = new LiveFeed(source)
  const prepared = await live.open(signal, onProgress)
  onProgress(1)
  return { ...prepared, live }
}
