import { TICK_RATE } from './types.ts'

// The player's clock: the tick shown, the speed, and everything that moves the tick by itself (dead time, an A-B loop,
// slow motion around kills, an instant replay). No rendering and no wall clock of its own, so it can be tested.

export const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4, 8]

/** This close to the live point is on it, in ticks: a drag to the timeline's end, or five seconds forward */
const AT_LIVE = 2 * TICK_RATE

export type Interval = { from: number; to: number }

export type ClockEvent = 'seek' | 'play' | 'pause' | 'speed' | 'end' | 'skip' | 'loop' | 'replayEnd' | 'live'

export class PlaybackClock {
  tick: number
  playing = false
  speed = 1
  readonly start: number
  end: number
  /** Jump over the time between rounds while playing */
  skipDead = true
  dead: Interval[] = []
  /** Play kills in slow motion */
  autoSlow = false
  slow: Interval[] = []
  slowSpeed = 0.3
  loop: Interval | null = null
  /** The recording still runs: `end` is the live point, which moves on (live.ts) */
  live = false
  /** It plays at the live point, and with it */
  following = false
  /** Set by instantReplay: at `to` the tick and speed go back to what they were */
  private replay: { to: number; back: number; speed: number; following: boolean } | null = null
  /** A pause already planned at a tick (a selected missile's impact), taken once */
  stopAt: number | null = null

  onEvent: (event: ClockEvent) => void = () => {}

  constructor(start: number, end: number) {
    this.start = start
    this.end = Math.max(end, start + 1)
    this.tick = start
  }

  get replaying() {
    return this.replay !== null
  }

  /** The speed that was set, also during an instant replay */
  get normalSpeed() {
    return this.replay?.speed ?? this.speed
  }

  /** The speed in effect: slower around a kill with autoSlow */
  get effectiveSpeed() {
    if (this.following) return 1
    if (this.autoSlow && !this.replay && this.speed <= 1 && this.slow.some((s) => this.tick >= s.from && this.tick < s.to)) return Math.min(this.speed, this.slowSpeed)
    return this.speed
  }

  play() {
    if (this.live && !this.loop && this.tick >= this.end - AT_LIVE) this.join()
    else if (this.tick >= this.end) this.tick = this.loop?.from ?? this.start
    this.playing = true
    this.onEvent('play')
  }

  pause() {
    this.playing = this.following = false
    this.onEvent('pause')
  }

  private join() {
    this.following = true
    this.speed = 1
    this.tick = this.end
  }

  /** To the live point, and on with it */
  goLive() {
    if (!this.live) return
    this.loop = this.replay = this.stopAt = null
    this.join()
    this.playing = true
    this.onEvent('live')
  }

  /** The live point has moved, or the recording is over (live: false) and this is its end */
  setEnd(end: number, live: boolean) {
    this.end = Math.max(end, this.start + 1)
    this.live = live
    if (this.following) this.tick = this.end
    if (!live) this.following = false
  }

  toggle() {
    if (this.playing) this.pause()
    else this.play()
  }

  setSpeed(speed: number) {
    // Nothing is faster than live, and slower falls behind it
    if (this.following && speed < 1) this.following = false
    this.speed = this.following ? 1 : speed
    if (this.replay) this.replay = null
    this.onEvent('speed')
  }

  /** The next faster (1) or slower (-1) of SPEEDS */
  shiftSpeed(direction: 1 | -1) {
    const i = SPEEDS.findIndex((s) => s >= this.speed - 1e-6)
    const next = SPEEDS[Math.min(Math.max((i < 0 ? SPEEDS.length - 1 : i) + direction, 0), SPEEDS.length - 1)]
    this.setSpeed(next)
  }

  seek(tick: number) {
    const forward = tick > this.tick
    this.tick = Math.min(Math.max(tick, this.start), this.end)
    this.replay = null
    if (this.stopAt !== null && this.tick >= this.stopAt) this.stopAt = null
    // A seek out of the loop leaves it
    if (this.loop && (this.tick < this.loop.from || this.tick > this.loop.to)) this.loop = null
    this.following = false
    if (this.live && this.playing && forward && !this.loop && this.tick >= this.end - AT_LIVE) this.join()
    this.onEvent('seek')
  }

  /** Whole ticks forward or back, and pauses */
  step(ticks: number) {
    this.playing = false
    this.seek(ticks > 0 ? Math.floor(this.tick + 1e-6) + ticks : Math.ceil(this.tick - 1e-6) + ticks)
  }

  /** Plays [from, to] in slow motion, then goes back to where it was */
  instantReplay(from: number, to: number, speed: number) {
    const back = this.replay?.back ?? this.tick
    const before = this.replay?.speed ?? this.speed
    this.tick = Math.max(from, this.start)
    this.loop = null
    this.replay = { to: Math.min(to, this.end), back: Math.max(back, to), speed: before, following: this.following || (this.replay?.following ?? false) }
    this.following = false
    this.speed = speed
    this.playing = true
    this.onEvent('seek')
  }

  advance(dtMs: number) {
    if (!this.playing) return
    if (this.following) {
      this.tick = this.end
      return
    }
    const before = this.tick
    this.tick += (dtMs / 1000) * TICK_RATE * this.effectiveSpeed
    if (this.stopAt !== null && before < this.stopAt && this.tick >= this.stopAt) {
      this.tick = this.stopAt
      this.stopAt = null
      this.playing = false
      this.onEvent('pause')
      return
    }
    if (this.replay && this.tick >= this.replay.to) {
      const { back, speed, following } = this.replay
      this.replay = null
      this.speed = speed
      this.tick = Math.min(back, this.end)
      if (following && this.live) this.join()
      this.onEvent('replayEnd')
      return
    }
    if (this.loop && this.tick >= this.loop.to) {
      this.tick = this.loop.from
      this.onEvent('loop')
      return
    }
    if (this.skipDead && !this.loop && !this.replay) {
      // Entered while playing: a seek into dead time stays there, to look around
      const gap = this.dead.find((d) => before <= d.from + 1 && this.tick > d.from && this.tick < d.to)
      if (gap) {
        this.tick = Math.min(gap.to, this.end)
        this.onEvent('skip')
      }
    }
    if (this.live && this.tick >= this.end) {
      this.join()
      this.onEvent('live')
    } else if (this.tick >= this.end) {
      this.tick = this.end
      this.playing = false
      this.onEvent('end')
    }
  }
}
