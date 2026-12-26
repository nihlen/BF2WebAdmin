/** The time a browser still counts a click as the wish for a pointer lock is 5 s */
const LOCK_AFTER_MS = 4000
/** This near the screen's edge (share of it) the mouse soon has no room left */
const EDGE = 0.15

/**
 * How far the mouse goes while a button is held. A cursor stops at the edge of the screen: before it gets there, or when
 * the drag gets long, the pointer is locked, and then the mouse goes on for ever. Not from the start: Firefox shows a
 * notice for every lock
 */
export class Drag {
  private readonly dom: HTMLElement
  private readonly lockable: boolean
  private held = false
  private asked = false
  /** The lock is this drag's: other cameras listen on the same canvas */
  private mine = false
  private since = 0
  private x = 0
  private y = 0

  constructor(dom: HTMLElement, lockable: boolean) {
    this.dom = dom
    this.lockable = lockable
    if (lockable) document.addEventListener('pointerlockchange', this.release)
  }

  start(e: PointerEvent) {
    this.held = true
    this.asked = false
    this.since = e.timeStamp
    this.x = e.clientX
    this.y = e.clientY
  }

  /** Goes on from another place: one finger of two is up */
  from({ x, y }: { x: number; y: number }) {
    this.x = x
    this.y = y
  }

  /** CSS pixels since the last event */
  step(e: PointerEvent) {
    const locked = document.pointerLockElement === this.dom
    const step = { x: locked ? e.movementX : e.clientX - this.x, y: locked ? e.movementY : e.clientY - this.y }
    this.x = e.clientX
    this.y = e.clientY
    if (this.lockable && !this.asked && !locked && e.pointerType === 'mouse' && (step.x || step.y) && (e.timeStamp - this.since > LOCK_AFTER_MS || nearEdge(e))) {
      this.asked = this.mine = true
      // Refused: the drag ends at the edge, as without it. Old browsers return nothing
      void Promise.resolve(this.dom.requestPointerLock() as Promise<void> | undefined).catch(() => {})
    }
    return step
  }

  end() {
    this.held = false
    this.release()
  }

  /** Also when the lock comes after the button is up */
  private release = () => {
    if (this.held || !this.mine || document.pointerLockElement !== this.dom) return
    this.mine = false
    document.exitPointerLock()
  }

  dispose() {
    this.end()
    document.removeEventListener('pointerlockchange', this.release)
  }
}

function nearEdge(e: PointerEvent) {
  const s = screen as Screen & { availLeft?: number; availTop?: number }
  const x = (e.screenX - (s.availLeft ?? 0)) / s.availWidth
  const y = (e.screenY - (s.availTop ?? 0)) / s.availHeight
  return x < EDGE || x > 1 - EDGE || y < EDGE || y > 1 - EDGE
}
