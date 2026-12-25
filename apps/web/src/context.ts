import { resolveAsset } from '@world/core'
import { assets, instanceComponents, type Entity, type World } from '@world/core'
import { Box3, Euler, Matrix4, Quaternion, Vector3 } from 'three'

const indices = new WeakMap<World,Map<string,Entity>>()
function index(world:World) {
  let entities = indices.get(world)
  if (!entities) {
    entities = new Map(world.entities.map(e => [e.uid,e]))
    indices.set(world,entities)
  }
  return entities
}

const spatial = new WeakMap<World,{ entity:Entity, order:number, position:Vector3 }[]>()

// Sweep a sorted axis, then test the exact sphere and restore document order.
export function nearby(world:World, near:number[], radius:number) {
  let points = spatial.get(world)
  if (!points) {
    points = world.entities.map((entity,order) => ({
      entity,order,position:new Vector3().setFromMatrixPosition(entityMatrix(world,entity))
    })).sort((a,b) => a.position.x-b.position.x)
    spatial.set(world,points)
  }
  const center = new Vector3(...near)
  let left = 0
  let right = points.length
  while (left < right) {
    const mid = (left+right) >>> 1
    if (points[mid].position.x < center.x-radius) left = mid+1
    else right = mid
  }
  const matches = []
  for (let i=left;i<points.length && points[i].position.x <= center.x+radius;i++) {
    if (points[i].position.distanceTo(center) <= radius) matches.push(points[i])
  }
  return matches.sort((a,b) => a.order-b.order).map(p => p.entity)
}

export function ancestry(world:World, entity:Entity) {
  const ancestors:Entity[] = []
  let parent = entity.parent
  while (parent !== null) {
    const ancestor = index(world).get(parent)!
    ancestors.unshift(ancestor)
    parent = ancestor.parent
  }
  return ancestors
}

function entityMatrix(world:World, entity:Entity) {
  const matrix = new Matrix4()
  for (const e of [...ancestry(world,entity),entity]) {
    matrix.multiply(new Matrix4().compose(new Vector3(...e.position),
      new Quaternion().setFromEuler(new Euler(...e.rotation)),new Vector3(...e.scale)))
  }
  return matrix
}

export function describe(world:World, entity:Entity) {
  const matrix = entityMatrix(world,entity)
  const [x,y,z] = entity.dimensions
  const bottom = -assets[entity.kind].pivot*y
  const bounds = new Box3(new Vector3(-x/2,bottom,-z/2),new Vector3(x/2,bottom+y,z/2)).applyMatrix4(matrix)
  return { ...entity,worldPosition:new Vector3().applyMatrix4(matrix).toArray(),
    worldBounds:{ min:bounds.min.toArray(),max:bounds.max.toArray() } }
}

export function describeComponent(world:World, owner:Entity, componentId:string) {
  const asset = resolveAsset(world.definitions,owner.assetId!)
  const parts = instanceComponents(asset,owner.componentOverrides)
  const component = parts.find(c => c.id === componentId)!
  const path = [component]
  while (path[0].parent) path.unshift(parts.find(c => c.id === path[0].parent)!)
  const matrix = entityMatrix(world,owner)
  matrix.scale(new Vector3(...owner.dimensions).divide(new Vector3(...asset.dimensions)))
  let color:string|undefined
  for (const part of path) {
    color = part.color ?? color
    matrix.multiply(new Matrix4().compose(new Vector3(...part.position ?? [0,0,0]),
      new Quaternion().setFromEuler(new Euler(...part.rotation ?? [0,0,0])),new Vector3(...part.scale ?? [1,1,1])))
  }
  return { uid:owner.uid,assetId:asset.id,componentId,path:path.map(p => p.id),component,
    override:owner.componentOverrides?.find(c => c.id === componentId) ?? null,
    colorOverride:color,worldPosition:new Vector3().applyMatrix4(matrix).toArray() }
}

export function editorContext(world: World, selectedUids: readonly string[], componentId?:string) {
  const activeLocation = describe(world,world.entities.find(e => e.kind === 'room')!)
  const selectedEntities = selectedUids.map(uid => {
    const entity = world.entities.find(e => e.uid === uid)!
    return { ...describe(world,entity), ancestors:ancestry(world,entity).map(e => describe(world,e)) }
  })
  const selectedComponent = componentId ? describeComponent(world,selectedEntities[0],componentId) : null
  return { activeLocation, selectedUids, selectedEntities, selectedComponent, needsClarification: !selectedUids.length }
}
