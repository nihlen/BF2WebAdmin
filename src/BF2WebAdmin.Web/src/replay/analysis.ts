import { DoubleSide, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, type Object3D, SphereGeometry, Vector3 } from 'three'
import { vecToWorld } from '@/viewer/coords'
import { facesNear, findPart, HitboxModel, type HitboxSet, partMesh } from '@/viewer/hitboxes'
import { missilePose } from './cameras'
import { CURRENT_COLOR, HIT_COLOR, IMPACT_COLOR, PARTS_COLOR, PATH_COLOR, SWEEP_COLOR, TESTED_COLOR } from './colors'
import type { Models } from './helis'
import { isHeli, type Launch, ridersOf } from './match'
import { Ribbon } from './ribbon'
import { sampleRotation } from './track'
import { makePose, type ReplayWorld } from './world'

// One TV missile's hit/miss analysis in the scene: its path, the sweep the engine tested this tick, and for each moving
// target the helicopter where it was (red) and where lag compensation had it when the server tested the hull (blue), with
// the parts that are not rewound (orange). The scene's tick T shows the state after tick T - 1: the sweep that ends at
// the missile now, tested against the blue pose sampled before it.

type Target = {
  root: number
  index: number
  current: HitboxModel | null
  tested: HitboxModel | null
  currentGhost: Object3D
  testedGhost: Object3D
  link: Ribbon
}

/** A see-through copy of a model: one flat colour, sharing its geometry */
export function makeGhost(source: Object3D, color: string, opacity: number) {
  const ghost = source.clone(true)
  const material = new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.45, transparent: true, opacity, depthWrite: false })
  const hidden: Object3D[] = []
  ghost.traverse((o) => {
    // A turning rotor's blur is a square card with a round picture: in one flat colour it is a big square
    if (o.name.endsWith('_blur')) hidden.push(o)
    const mesh = o as Mesh
    if (!mesh.isMesh) {
      if ((o as { isSprite?: boolean }).isSprite || (o as { isPoints?: boolean }).isPoints) hidden.push(o)
      return
    }
    const old = mesh.material as { depthWrite?: boolean; opacity?: number; transparent?: boolean; map?: { name?: string } }
    // Rotor discs, shadows and the like are transparent helpers, not the machine
    if (!Array.isArray(mesh.material) && old.transparent && (old.opacity ?? 1) < 0.5) hidden.push(mesh)
    mesh.material = material
    mesh.castShadow = mesh.receiveShadow = false
    mesh.userData = { ...mesh.userData, sharedGeometry: true }
    mesh.renderOrder = 2
  })
  for (const o of hidden) o.visible = false
  ghost.visible = true
  ghost.userData.ghostMaterial = material
  return ghost
}

export class MissileAnalysis {
  readonly launch: Launch
  readonly group = new Group()
  private readonly world: ReplayWorld
  private readonly targets: Target[] = []
  private readonly path: Ribbon
  private readonly flown: Ribbon
  private readonly sweep: Ribbon
  private readonly dot: Mesh<SphereGeometry, MeshBasicMaterial>
  private readonly closest: Ribbon
  private readonly missile: Object3D
  private readonly markers: { object: Object3D; from: number }[] = []
  private readonly points: Vector3[] = []

  constructor(launch: Launch, world: ReplayWorld, models: Models, hitboxes: HitboxSet) {
    this.launch = launch
    this.world = world
    const trace = launch.trace
    const source = trace ?? launch.track
    const n = trace ? trace.length : (launch.track?.ticks.length ?? 0)
    for (let i = 0; i < n; i++) this.points.push(vecToWorld([source!.pos[i * 3], source!.pos[i * 3 + 1], source!.pos[i * 3 + 2]]))
    this.path = new Ribbon(PATH_COLOR, Math.max(n, 2), { opacity: 0.35, width: 2 })
    this.path.setPoints(this.points)
    this.flown = new Ribbon(PATH_COLOR, n + 1, { opacity: 0.95, width: 3.5 })
    this.sweep = new Ribbon(SWEEP_COLOR, 2, { opacity: 1, width: 6, depthTest: false, order: 11 })
    this.closest = new Ribbon('#ffffff', 2, { opacity: 0.85, width: 2, dash: 14, depthTest: false, order: 11 })
    this.dot = new Mesh(new SphereGeometry(0.12, 14, 10), new MeshBasicMaterial({ color: SWEEP_COLOR, depthTest: false, transparent: true, toneMapped: false }))
    this.dot.renderOrder = 12
    this.missile = models.missile()
    this.group.add(this.missile, this.path.mesh, this.flown.mesh, this.sweep.mesh, this.closest.mesh, this.dot)

    trace?.targets.forEach((target, index) => {
      // Someone is in it, hovering or not: a parked helicopter near the path is a target too
      if (!isHeli(target.template) || !ridersOf(world.replay, target.root, trace.firstTick).length) return
      // The shooter's own helicopter is a target near the launch: it says nothing
      const shooter = world.playerAt(launch.owner, launch.start)
      if (shooter?.root === target.root) return
      const hitbox = hitboxes.get(target.template.toLowerCase())
      const current = hitbox ? new HitboxModel(hitbox, CURRENT_COLOR, PARTS_COLOR, 0.34) : null
      const tested = hitbox ? new HitboxModel(hitbox, TESTED_COLOR, null, 0.5) : null
      const model = models.heli(target.template)
      const currentGhost = makeGhost(model.group, CURRENT_COLOR, hitbox ? 0.13 : 0.4)
      const testedGhost = makeGhost(model.group, TESTED_COLOR, hitbox ? 0.1 : 0.4)
      model.dispose()
      const link = new Ribbon('#ffffff', 2, { opacity: 0.7, width: 1.5 })
      this.group.add(currentGhost, testedGhost, link.mesh)
      if (current) this.group.add(current.hull, current.parts)
      if (tested) this.group.add(tested.hull)
      this.targets.push({ root: target.root, index, current, tested, currentGhost, testedGhost, link })
    })

    for (const c of trace?.collisions ?? []) {
      const from = c.tick + 1
      const onTarget = c.kind === 'object' && trace!.targets.some((t) => t.root === c.root) && isHeli(c.rootTemplate)
      const color = onTarget ? HIT_COLOR : IMPACT_COLOR
      const point = vecToWorld(c.p)
      const ball = new Mesh(new SphereGeometry(0.22, 14, 10), new MeshBasicMaterial({ color, depthTest: false, transparent: true, toneMapped: false }))
      const shell = new Mesh(new SphereGeometry(0.9, 14, 8), new MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false, toneMapped: false }))
      ball.position.copy(point)
      shell.position.copy(point)
      ball.renderOrder = shell.renderOrder = 12
      this.group.add(ball, shell)
      this.markers.push({ object: ball, from }, { object: shell, from })
      const hitbox = onTarget && c.player < 0 ? hitboxes.get(c.rootTemplate.toLowerCase()) : undefined
      const part = hitbox ? findPart(hitbox, c.rootTemplate, c.part) : undefined
      if (!part) continue
      // The part touched: the patch of the hull around the point where it was tested, or a small part whole, now
      const pose = makePose()
      const isHull = part === hitbox!.hull
      const target = trace!.targets.findIndex((t) => t.root === c.root)
      const k = Math.min(Math.max(c.tick - trace!.firstTick, 0), trace!.length - 1)
      if (isHull && c.rewound) this.testedPose(target, k, pose)
      else world.vehiclePose(c.root, from, pose)
      const holder = new Group()
      holder.position.copy(pose.position)
      holder.quaternion.copy(pose.quaternion)
      if (isHull) {
        holder.updateMatrixWorld(true)
        const face = facesNear(part, holder.worldToLocal(point.clone()), 0.7, HIT_COLOR)
        if (face) holder.add(face)
      } else {
        const mesh = partMesh(part, HIT_COLOR, 0.85)
        mesh.position.copy(part.position)
        mesh.quaternion.copy(part.quaternion)
        ;(mesh.material as MeshLambertMaterial).side = DoubleSide
        holder.add(mesh)
      }
      holder.traverse((o) => (o as Mesh).isMesh && (o.renderOrder = 7))
      this.group.add(holder)
      this.markers.push({ object: holder, from })
    }
  }

  /** The vehicles this analysis draws itself, at tick */
  hides(root: number, tick: number) {
    return this.launch.trace !== null && tick >= this.launch.start && tick <= this.launch.end + 1 && this.targets.some((t) => t.root === root)
  }

  private testedPose(index: number, k: number, out: ReturnType<typeof makePose>, u = 0) {
    const trace = this.launch.trace!
    const target = trace.targets[index]
    const a = Math.min(Math.max(k, 0), trace.length - 1)
    const b = Math.min(a + 1, trace.length - 1)
    vecToWorld([target.testedPos[a * 3], target.testedPos[a * 3 + 1], target.testedPos[a * 3 + 2]], out.position)
    if (u > 0) out.position.lerp(vecToWorld([target.testedPos[b * 3], target.testedPos[b * 3 + 1], target.testedPos[b * 3 + 2]], _v), u)
    sampleRotation(this.rotationTicks, target.testedRot, a, a + u, out.quaternion, _pose.quaternion)
    return out
  }

  private get rotationTicks() {
    return (this.ticks ??= Int32Array.from({ length: this.launch.trace!.length }, (_, i) => i))
  }
  private ticks: Int32Array | null = null

  update(tick: number) {
    const { launch } = this
    const inFlight = tick >= launch.start && tick <= launch.end + 0.5
    const missile = missilePose(launch, tick, this.world, makePose())
    const first = launch.trace?.firstTick ?? launch.start
    const x = Math.min(tick, launch.end) - first
    const k = Math.min(Math.max(Math.floor(x), 0), Math.max(this.points.length - 1, 0))
    const flown = this.points.slice(0, k + 1)
    if (x > k) flown.push(missile.position.clone())
    this.flown.setPoints(tick >= launch.start ? flown : [])
    this.dot.visible = inFlight
    this.dot.position.copy(missile.position)
    this.missile.visible = inFlight
    this.missile.position.copy(missile.position)
    this.missile.quaternion.copy(missile.quaternion)
    this.sweep.mesh.visible = inFlight && x > 0.01
    if (this.sweep.mesh.visible) this.sweep.setPoints([missilePose(launch, tick - 1, this.world, makePose()).position, missile.position])

    const { closest } = launch
    this.closest.mesh.visible = false
    for (const t of this.targets) {
      const live = this.world.vehiclePose(t.root, tick, _pose2)
      const visible = tick >= launch.start - 1 && tick <= launch.end + 1
      t.currentGhost.visible = visible && !!live
      if (t.current) t.current.hull.visible = t.current.parts.visible = visible && !!live
      const testedVisible = inFlight && x >= 0
      t.testedGhost.visible = testedVisible
      if (t.tested) t.tested.hull.visible = testedVisible
      t.link.mesh.visible = testedVisible && !!live
      if (live) {
        for (const o of [t.currentGhost, t.current?.hull, t.current?.parts]) {
          o?.position.copy(_pose2.position)
          o?.quaternion.copy(_pose2.quaternion)
        }
      }
      if (testedVisible) {
        const y = Math.max(x - 1, 0)
        const pose = this.testedPose(t.index, Math.floor(y), makePose(), y - Math.floor(y))
        for (const o of [t.testedGhost, t.tested?.hull]) {
          o?.position.copy(pose.position)
          o?.quaternion.copy(pose.quaternion)
        }
        if (live) t.link.setPoints([_pose2.position, pose.position])
        if (closest && closest.target === t.index && Math.abs(tick - closest.tick) < 6) {
          this.closest.mesh.visible = true
          this.closest.setPoints(closest.point ? [missilePose(launch, closest.tick, this.world, makePose()).position, _v.fromArray(closest.point).clone()] : [missile.position, pose.position])
        }
      }
    }
    for (const m of this.markers) m.object.visible = tick >= m.from
  }

  dispose() {
    this.group.removeFromParent()
    // Its geometry and materials are the models' own
    this.missile.removeFromParent()
    for (const r of [this.path, this.flown, this.sweep, this.closest, ...this.targets.map((t) => t.link)]) r.dispose()
    this.group.traverse((o) => {
      const mesh = o as Mesh
      if (!mesh.isMesh) return
      if (!mesh.userData.sharedGeometry) mesh.geometry.dispose()
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose()
    })
  }
}

const _v = new Vector3()
const _pose = makePose()
const _pose2 = makePose()

/** The trace's lag at tick, ms */
export function lagAt(launch: Launch, tick: number) {
  const trace = launch.trace
  if (!trace) return 0
  return trace.lag[Math.min(Math.max(Math.floor(tick - trace.firstTick), 0), trace.length - 1)] ?? 0
}
