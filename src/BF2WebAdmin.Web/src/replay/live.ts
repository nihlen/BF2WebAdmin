import type { WorkerAnswer } from './live-worker.ts'
import type { Prepared } from './prepare.ts'
import { TICK_RATE } from './types.ts'

// A recording that still runs, watched like a live stream (docs/replays.md, "Watching live"). The server gives the file as
// far as it is old enough, a minute at a time. The live point moves with the clock on the wall, so far behind that the
// next minute is there before it is needed.

/** What the server says of a running recording (ReplayLive in WebAdmin's ReplayStore.cs) */
export type LiveStatus = {
  /** The file so far; 0 while nothing may be shown yet */
  sizeBytes: number
  endTick: number
  /** How long ago endTick was */
  ageSeconds: number
  behindSeconds: number
  nextSeconds: number
  /** The recording is over and this is all of it */
  ended: boolean
}

export type LiveSource = {
  status: (signal: AbortSignal) => Promise<LiveStatus>
  /** The file's bytes in [from, to) */
  bytes: (from: number, to: number, signal: AbortSignal) => Promise<Uint8Array>
}

/** A correction of less than this many seconds is spread out: the picture keeps its pace */
const JUMP_SECONDS = 4
const SLEW = 0.05

/** Where the live point is: a tick that moves on with the time */
export class LiveEdge {
  /** The tick at time 0 of the page's clock, as shown and as last heard */
  private offset = NaN
  private target = NaN
  private last = 0
  private at = 0
  /** The last tick there is */
  private end = 0
  private early = false
  /** There will be no more */
  ended = false

  /** `now` in ms, when the status was true */
  update(status: LiveStatus, now: number) {
    this.target = status.endTick + (status.ageSeconds - status.behindSeconds) * TICK_RATE - (now / 1000) * TICK_RATE
    if (!(Math.abs(this.target - this.offset) < JUMP_SECONDS * TICK_RATE)) this.offset = this.target
  }

  /** What has been decoded */
  has(start: number, end: number) {
    this.at = Math.max(this.at, start)
    this.end = end
  }

  /** The tick at `now`. It never goes back */
  tickAt(now: number) {
    const step = Math.max(now - this.last, 0) * 0.001 * TICK_RATE * SLEW
    this.last = now
    this.offset += Math.min(Math.max(this.target - this.offset, -step), step)
    const live = this.offset + (now / 1000) * TICK_RATE
    this.early = live < this.at
    this.at = Math.max(this.at, Math.min(live, this.end))
    return this.at
  }

  /** It stands still: the next piece is late, or the recording has only just begun */
  get waiting() {
    return !this.ended && (this.early || this.at >= this.end)
  }

  get over() {
    return this.ended && this.at >= this.end
  }
}

export type Decode = { add: (bytes: Uint8Array, onProgress: (share: number) => void) => Promise<Prepared>; dispose: () => void }

function workerDecoder(): Decode {
  const worker = new Worker(new URL('./live-worker.ts', import.meta.url), { type: 'module' })
  return {
    add: (bytes, onProgress) =>
      new Promise((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => {
          if ('progress' in data) onProgress(data.progress)
          else if ('prepared' in data) resolve(data.prepared)
          else reject(new Error(data.error))
        }
        worker.onerror = (e) => reject(new Error(e.message || 'The recording could not be read'))
        worker.postMessage(bytes, [bytes.buffer as ArrayBuffer])
      }),
    dispose: () => worker.terminate(),
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

export class LiveFeed {
  readonly edge = new LiveEdge()
  private readonly source: LiveSource
  private readonly makeDecoder: () => Decode
  private decoder: Decode | null = null
  private readonly pace: number
  private read = 0
  private next = 0

  /** pace: the shortest time between two questions, in ms */
  constructor(source: LiveSource, makeDecoder = workerDecoder, pace = 2_000) {
    this.source = source
    this.pace = pace
    this.makeDecoder = makeDecoder
  }

  /** The recording so far. Waits for its first minute when there is none yet */
  async open(signal: AbortSignal, onProgress: (share: number) => void): Promise<Prepared> {
    this.decoder = this.makeDecoder()
    signal.addEventListener('abort', () => this.decoder?.dispose())
    for (;;) {
      const prepared = await this.poll(signal, onProgress)
      signal.throwIfAborted()
      if (prepared) return prepared
      await sleep(this.next, signal)
    }
  }

  /** Goes on until the recording is over: `onGrown` gets it with each new piece */
  async follow(signal: AbortSignal, onGrown: (prepared: Prepared) => Promise<void>) {
    let failed = 0
    while (!signal.aborted && !this.complete) {
      await sleep(failed ? Math.min(2.5 * this.pace * failed, 30_000) : this.next, signal)
      if (signal.aborted) return
      try {
        const prepared = await this.poll(signal, () => {})
        if (prepared && !signal.aborted) await onGrown(prepared)
        failed = 0
      } catch (e) {
        if (signal.aborted) return
        // The server restarts, or the network is away: what there is can still be watched
        console.warn('[replay] the live recording could not be read', e)
        failed++
      }
    }
    this.decoder?.dispose()
  }

  private complete = false

  private async poll(signal: AbortSignal, onProgress: (share: number) => void) {
    const status = await this.source.status(signal)
    const now = performance.now()
    // Not all viewers at once
    this.next = this.pace && Math.max(status.nextSeconds * 1000 + 500 + Math.random() * 1500, this.pace)
    if (status.sizeBytes > 0) this.edge.update(status, now)
    if (status.sizeBytes <= this.read) {
      if (status.ended && this.read > 0) this.finish()
      return null
    }
    const bytes = await this.source.bytes(this.read, status.sizeBytes, signal)
    signal.throwIfAborted()
    const { length } = bytes
    if (length !== status.sizeBytes - this.read) throw new Error('The recording arrived cut off')
    const prepared = await this.decoder!.add(bytes, onProgress)
    // Only now: a piece that did not arrive is asked for again
    this.read += length
    this.edge.has(prepared.replay.startTick, prepared.replay.endTick)
    if (status.ended) this.finish()
    return prepared
  }

  private finish() {
    this.complete = true
    this.edge.ended = true
  }
}
