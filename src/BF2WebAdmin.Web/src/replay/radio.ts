import { indexAt } from './track.ts'
import { type Replay, TICK_RATE } from './types.ts'

// What players say with the game's radio menu: only the click reaches the server, so when the menu was opened is a guess.

/** The messages by the recording's names (ReplayRecorder.RadioMessage); others are left out */
const messages: Record<string, string> = {
  spotted: 'Spotted', roger: 'Roger that', negative: 'Negative', thanks: 'Thank you', sorry: 'Sorry', backup: 'Need backup', getIn: 'Get in', ammo: 'Need ammo', repair: 'Need repairs', bailOut: 'Bail out',
  go: 'Go, go, go', pickup: 'Pick me up', medic: 'Need a medic', follow: 'Follow me',
}

/** How long a message stays at a helicopter's name */
const SHOWN_TICKS = 2.5 * TICK_RATE

// The menu fades in and out in 0.1 s. Someone who presses Q and clicks at once has it open for about as long again: another
// line than the one in the middle takes them longer
const FADE_TICKS = 0.1 * TICK_RATE
const HELD_TICKS = 0.11 * TICK_RATE
const HELD_ASIDE_TICKS = 0.25 * TICK_RATE

export type RoseState = {
  /** 0 closed to 1 open */
  open: number
  /** The message under the pointer */
  lit: string
}

type Said = { ticks: number[]; say: string[] }

export class Radio {
  private readonly players = new Map<number, Said>()

  constructor(replay: Replay) {
    for (const e of replay.events) {
      if (e.k !== 'radio' || !Object.hasOwn(messages, e.say)) continue
      let said = this.players.get(e.player)
      if (!said) this.players.set(e.player, (said = { ticks: [], say: [] }))
      said.ticks.push(e.t)
      said.say.push(e.say)
    }
  }

  /** What a player just said, in words; null nothing */
  text(player: number, tick: number) {
    const said = this.players.get(player)
    if (!said) return null
    const i = indexAt(said.ticks, tick)
    return i >= 0 && tick - said.ticks[i] < SHOWN_TICKS ? messages[said.say[i]] : null
  }

  /** The radio menu in a player's own picture around one of their clicks; null while it is closed */
  rose(player: number, tick: number): RoseState | null {
    const said = this.players.get(player)
    if (!said) return null
    // The click it closes after, else the next one
    let i = indexAt(said.ticks, tick)
    if (i < 0 || tick >= said.ticks[i] + FADE_TICKS) i++
    if (i >= said.ticks.length) return null
    const click = said.ticks[i]
    const say = said.say[i]
    const opened = click - (say === 'spotted' ? HELD_TICKS : HELD_ASIDE_TICKS)
    const open = tick > click ? 1 - (tick - click) / FADE_TICKS : tick < opened ? 1 - (opened - tick) / FADE_TICKS : 1
    if (open <= 0) return null
    // The pointer starts in the middle, on "Spotted"
    return { open, lit: tick < (opened + click) / 2 ? 'spotted' : say }
  }
}
