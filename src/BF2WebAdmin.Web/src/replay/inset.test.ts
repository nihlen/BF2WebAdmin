import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type InsetRoom, insetBox, insetPlace, resizedBox } from './inset.ts'

const room: InsetRoom = { width: 1920, height: 1080, top: 44, bottom: 180 }
const inside = (b: ReturnType<typeof insetBox>, r: InsetRoom) => b.x >= 0 && b.y >= r.top && b.x + b.width <= r.width && b.y + b.height <= r.height - r.bottom

test('the second picture starts in the bottom right corner, over what is at the bottom', () => {
  assert.deepEqual(insetBox({ x: 1, y: 1, width: 0.3 }, room), { x: 1332, y: 564, width: 576, height: 324 })
})

test('it stays in its room on every screen, at every size', () => {
  for (const [width, height] of [[1920, 1080], [2560, 1440], [1366, 768], [390, 844], [844, 390], [3440, 1440]])
    for (const share of [0, 0.3, 1])
      for (const at of [0, 0.4, 1]) {
        const r = { width, height, top: 44, bottom: Math.min(180, height / 3) }
        assert.ok(inside(insetBox({ x: at, y: at, width: share }, r), r), `${width}x${height} ${share} ${at}`)
      }
})

test('where it was dragged to is where it is drawn, and near an edge it is at the edge', () => {
  const box = insetBox({ x: 0.37, y: 0.62, width: 0.25 }, room)
  assert.deepEqual(insetBox(insetPlace(box, room, false), room), box)
  const { x, y } = insetPlace({ ...box, x: 30, y: 1080 - 180 - box.height - 30 }, room, true)
  assert.deepEqual([x, y], [0, 1])
})

test('it goes on down to the edge, over what is at the bottom', () => {
  const low = insetBox({ x: 1, y: 2, width: 0.3 }, room)
  assert.equal(low.y + low.height, 1080 - 12)
  const between = insetBox({ x: 1, y: 1.4, width: 0.3 }, room)
  assert.deepEqual(insetBox(insetPlace(between, room, false), room), between)
  const placed = (y: number) => insetPlace({ ...low, y }, room, true).y
  assert.deepEqual([placed(low.y - 20), placed(low.y + 300), placed(564 + 20), placed(564 - 20)], [2, 2, 1, 1])
  // Nothing is at the bottom without a HUD
  const bare = { ...room, bottom: 0 }
  assert.deepEqual(insetBox({ x: 1, y: 2, width: 0.3 }, bare), insetBox({ x: 1, y: 1, width: 0.3 }, bare))
})

test('resizing keeps the opposite corner, and ends at the edges', () => {
  const box = insetBox({ x: 1, y: 1, width: 0.3 }, room)
  const larger = resizedBox(box, 700, true, true, room)
  assert.ok(Math.abs(larger.x + larger.width - (box.x + box.width)) < 1e-6 && Math.abs(larger.y + larger.height - (box.y + box.height)) < 1e-6)
  assert.equal(larger.width, 700)
  assert.ok(inside(resizedBox(insetBox({ x: 0.1, y: 0.1, width: 0.3 }, room), 5000, true, true, room), room))
  assert.ok(inside(resizedBox(insetBox({ x: 0.5, y: 0.9, width: 0.3 }, room), 5000, false, false, room), { ...room, bottom: 0 }))
})
