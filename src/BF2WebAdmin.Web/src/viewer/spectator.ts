import { Euler, Vector3, type PerspectiveCamera } from 'three'
import { Drag } from './drag'
import { BACK, BOOST, DOWN, FORWARD, LEFT, RIGHT, SLOW, UP } from './keys'

const _euler = new Euler(0, 0, 0, 'YXZ')
const _dir = new Vector3()
const _move = new Vector3()

/**
 * Free flying camera like the BF2 spectator: drag to look around, WASD/arrows to fly where you look,
 * Q/E down/up, Shift to go faster, Alt slower, and the mouse wheel to move forward and back.
 */
export class SpectatorControls {
  enabled = false
  /** m/s; the viewer lowers it while a missile replay is shown, to look closely */
  speed = 60
  boostFactor = 4
  slowFactor = 0.25
  /** Lowest camera height (the sea level) */
  minHeight = -Infinity
  /** Radians the view turns for a pixel of the mouse */
  lookSpeed = 0.004
  /** The view follows the mouse in about this many ms, over the steps of the mouse; 0 at once */
  smoothing = 0
  /** The mouse buttons that look around when dragged (the map builder leaves the left one to selecting) */
  lookButtons: number[] = [0, 2]
  /** Which keys (KeyboardEvent.code) fly which way */
  keyMap = { forward: FORWARD, back: BACK, left: LEFT, right: RIGHT, up: UP, down: DOWN }
  /** Keys that fly only while the view is dragged: the map builder's W and E also pick its tools, as in HeliGame */
  whileLooking = new Set<string>()

  private readonly keys = new Set<string>()
  private readonly velocity = new Vector3()
  private yaw = 0
  private pitch = 0
  private shownYaw = 0
  private shownPitch = 0
  private dragging = false
  private readonly drag: Drag

  private readonly camera: PerspectiveCamera
  private readonly dom: HTMLElement

  /** With `lock` a drag goes on where the screen ends (see Drag) */
  constructor(camera: PerspectiveCamera, dom: HTMLElement, lock = false) {
    this.camera = camera
    this.dom = dom
    this.drag = new Drag(dom, lock)
    dom.addEventListener('pointerdown', this.onPointerDown)
    dom.addEventListener('pointermove', this.onPointerMove)
    dom.addEventListener('pointerup', this.onPointerUp)
    dom.addEventListener('pointercancel', this.onPointerUp)
    dom.addEventListener('wheel', this.onWheel, { passive: false })
    dom.addEventListener('contextmenu', this.onContextMenu)
  }

  /** Takes over the camera's current view direction (after another mode or a scripted move) */
  syncFromCamera() {
    _euler.setFromQuaternion(this.camera.quaternion, 'YXZ')
    this.yaw = this.shownYaw = _euler.y
    this.pitch = this.shownPitch = _euler.x
    this.velocity.set(0, 0, 0)
  }

  /** Whether the view is being dragged */
  get looking() {
    return this.dragging
  }

  /** Whether the camera is being dragged or flown */
  get moving() {
    return this.enabled && (this.dragging || this.velocity.lengthSq() > 1)
  }

  setKey(code: string, down: boolean) {
    if (down) this.keys.add(code)
    else this.keys.delete(code)
  }

  clearKeys() {
    this.keys.clear()
  }

  update(dtMs: number) {
    if (!this.enabled) return
    const pressed = (codes: string[]) => (codes.some((c) => this.keys.has(c) && (this.dragging || !this.whileLooking.has(c))) ? 1 : 0)

    const k = this.keyMap
    _move.set(pressed(k.right) - pressed(k.left), pressed(k.up) - pressed(k.down), pressed(k.back) - pressed(k.forward))
    const speed = this.speed * this.modifier()
    const target = new Vector3()
    if (_move.lengthSq() > 0) {
      // Forward/back and strafe follow the view (like BF2), up/down is always vertical
      _dir.set(_move.x, 0, _move.z).applyQuaternion(this.camera.quaternion)
      target
        .copy(_dir)
        .add(new Vector3(0, _move.y, 0))
        .normalize()
        .multiplyScalar(speed)
    }
    // Ease in and out instead of starting and stopping instantly
    this.velocity.lerp(target, 1 - Math.exp(-dtMs / 90))
    this.camera.position.addScaledVector(this.velocity, dtMs / 1000)
    this.camera.position.y = Math.max(this.camera.position.y, this.minHeight)

    const share = this.smoothing > 0 ? 1 - Math.exp(-dtMs / this.smoothing) : 1
    this.shownYaw += (this.yaw - this.shownYaw) * share
    this.shownPitch += (this.pitch - this.shownPitch) * share
    _euler.set(this.shownPitch, this.shownYaw, 0, 'YXZ')
    this.camera.quaternion.setFromEuler(_euler)
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.enabled || !this.lookButtons.includes(e.button)) return
    this.dragging = true
    this.drag.start(e)
    this.dom.setPointerCapture(e.pointerId)
  }

  private onPointerMove = (e: PointerEvent) => {
    if (!this.enabled || !this.dragging) return
    const { x, y } = this.drag.step(e)
    this.yaw -= x * this.lookSpeed
    this.pitch = Math.min(Math.max(this.pitch - y * this.lookSpeed, -Math.PI / 2 + 0.01), Math.PI / 2 - 0.01)
  }

  private onPointerUp = (e: PointerEvent) => {
    if (!this.dragging) return
    this.dragging = false
    this.drag.end()
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId)
  }

  private onWheel = (e: WheelEvent) => {
    if (!this.enabled) return
    e.preventDefault()
    // A quarter of a second of flight per notch: 15 m at the normal speed
    _dir.set(0, 0, -1).applyQuaternion(this.camera.quaternion)
    this.camera.position.addScaledVector(_dir, -Math.sign(e.deltaY) * this.speed * 0.25 * this.modifier())
    this.camera.position.y = Math.max(this.camera.position.y, this.minHeight)
  }

  /** Shift: faster, Alt: slower */
  private modifier() {
    const held = (codes: string[]) => codes.some((c) => this.keys.has(c))
    return (held(BOOST) ? this.boostFactor : 1) * (held(SLOW) ? this.slowFactor : 1)
  }

  private onContextMenu = (e: Event) => {
    if (this.enabled) e.preventDefault()
  }

  dispose() {
    this.drag.dispose()
    this.dom.removeEventListener('pointerdown', this.onPointerDown)
    this.dom.removeEventListener('pointermove', this.onPointerMove)
    this.dom.removeEventListener('pointerup', this.onPointerUp)
    this.dom.removeEventListener('pointercancel', this.onPointerUp)
    this.dom.removeEventListener('wheel', this.onWheel)
    this.dom.removeEventListener('contextmenu', this.onContextMenu)
  }
}
