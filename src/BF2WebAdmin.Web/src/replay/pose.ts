// BF2 rotations as matrices, without three.js: the recorder's ReplayPose (BF2WebAdmin.Server/Replays/ReplaySegment.cs).

/** The right, up and forward vectors of [yaw, pitch, roll] in degrees, in BF2 world coordinates */
export type Frame = Float64Array

export function bf2ToLocalFrame(yaw: number, pitch: number, roll: number): Frame {
  const d = Math.PI / 180
  const sy = Math.sin(yaw * d)
  const cy = Math.cos(yaw * d)
  const sp = Math.sin(pitch * d)
  const cp = Math.cos(pitch * d)
  const sr = Math.sin(roll * d)
  const cr = Math.cos(roll * d)
  return Float64Array.of(
    cy * cr + sy * sp * sr, cp * sr, -sy * cr + cy * sp * sr,
    -cy * sr + sy * sp * cr, cp * cr, sy * sr + cy * sp * cr,
    sy * cp, -sp, cy * cp,
  )
}

/** A vector in the frame, in the world (in place) */
export function composeVector(f: Frame, v: number[]) {
  const [x, y, z] = v
  v[0] = f[0] * x + f[3] * y + f[6] * z
  v[1] = f[1] * x + f[4] * y + f[7] * z
  v[2] = f[2] * x + f[5] * y + f[8] * z
}

/** A point in the frame of an object at pos[at..], in the world (in place) */
export function composePosition(f: Frame, pos: ArrayLike<number>, at: number, v: number[]) {
  composeVector(f, v)
  v[0] += pos[at]
  v[1] += pos[at + 1]
  v[2] += pos[at + 2]
}
