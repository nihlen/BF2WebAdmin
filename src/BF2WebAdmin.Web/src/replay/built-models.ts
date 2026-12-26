import { Group, type Mesh, type Object3D } from 'three'
import { boundsBox, loadCatalog, loadTemplateModel } from '@/builder/templates'
import { type BuiltObject, builtMatrix, standsAt } from './built'

/**
 * The map builder's objects whose template is not in the map's arena build, or on a map without one: the builder's own
 * models (tools/builder-assets), and a box of its size for one without a model
 */
export class BuiltModels {
  readonly group = new Group()
  /** Those that stand there now, for raycasts */
  shown: Object3D[] = []
  private readonly placed: { object: BuiltObject; model: Object3D }[]

  private constructor(placed: BuiltModels['placed']) {
    this.placed = placed
    this.group.name = 'built'
    for (const { object, model } of placed) {
      model.matrixAutoUpdate = false
      builtMatrix(object, model.matrix)
      model.visible = false
      this.group.add(model)
    }
  }

  static async load(objects: BuiltObject[]) {
    if (!objects.length) return new BuiltModels([])
    const names = [...new Set(objects.map((o) => o.template))]
    const [catalog, ...models] = await Promise.all([loadCatalog(), ...names.map(loadTemplateModel)])
    const placed = objects.flatMap((object) => {
      const model = models[names.indexOf(object.template)]
      if (model) return [{ object, model: new Group().add(model.clone()) as Object3D }]
      const entry = catalog.find((c) => c.name === object.template)
      if (!entry) console.warn(`[replay] no model of the built object ${object.template}`)
      return entry ? [{ object, model: boundsBox(entry.min, entry.max, '#a29d94') as Object3D }] : []
    })
    return new BuiltModels(placed)
  }

  update(tick: number) {
    let changed = false
    for (const { object, model } of this.placed) {
      const stands = standsAt(object, tick)
      if (stands === model.visible) continue
      model.visible = stands
      changed = true
    }
    if (changed) this.shown = this.placed.filter((p) => p.model.visible).map((p) => p.model)
  }

  dispose() {
    this.group.removeFromParent()
    // The page keeps the models: this only takes them off the graphics card
    this.group.traverse((o) => {
      const mesh = o as Mesh
      mesh.geometry?.dispose()
      for (const m of mesh.material ? [mesh.material].flat() : []) m.dispose()
    })
  }
}
