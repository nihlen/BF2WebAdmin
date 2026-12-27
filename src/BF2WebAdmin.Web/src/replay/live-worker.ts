import { ReplayDecoder } from './format.ts'
import { type Prepared, prepare } from './prepare.ts'

// Decodes a recording that still runs, a piece at a time, and works out the match again with each: a third of a second
// for a long one, which must not hold up the picture.

export type WorkerAnswer = { progress: number } | { prepared: Prepared } | { error: string }

const decoder = new ReplayDecoder()
const answer = (message: WorkerAnswer, transfer: Transferable[] = []) => self.postMessage(message, { transfer })

self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  try {
    await decoder.add(data, (progress) => answer({ progress }))
    const prepared = prepare(decoder.build())
    answer({ prepared }, tracksOf(prepared))
  } catch (e) {
    answer({ error: e instanceof Error ? e.message : String(e) })
  }
}

/** The buffers `build` made for this answer alone. The missiles' traces are the decoder's own: those are copied */
function tracksOf({ replay }: Prepared) {
  const buffers = new Set<ArrayBuffer>()
  for (const track of [...replay.vehicles, ...replay.playerTracks, ...replay.aims, ...replay.projectiles, ...replay.tvAims, replay.shots]) {
    for (const column of Object.values(track)) if (ArrayBuffer.isView(column)) buffers.add(column.buffer as ArrayBuffer)
  }
  return [...buffers]
}
