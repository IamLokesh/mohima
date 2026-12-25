import {
  Box3, Color, DynamicDrawUsage, Euler, Group, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, Quaternion, Sphere, SphereGeometry, Vector3,
  type BufferGeometry, type Object3D, type Scene
} from 'three'
import {
  assets, finishes, instanceComponents, resolveAsset,
  type Component, type Entity, type Geometry, type World
} from '@world/core'
import { Surfaces } from './surfaces'
import { geometryFor, retainTextures } from './geometry'

type Batch = {
  mesh:InstancedMesh, rows:Row[], geometry:BufferGeometry, material:MeshStandardMaterial
}
type Row = {
  batch:Batch, index:number, matrix:Matrix4, color:Color, bounds:Box3,
  uid:string, path:string[]
}
type Entry = { entity:Entity, matrix:Matrix4, rows:Row[] }
export const layers = new WeakMap<Object3D,Batches>()
export const overlayScene = new WeakMap<Mesh,Scene>()

export function batched(e:Entity) {
  return !!e.assetId || !!assets[e.kind].parts.length && !(e.kind === 'candle' && e.tags.includes('lit'))
}

function transform(p:Pick<Component,'position'|'rotation'|'scale'>) {
  return new Matrix4().compose(new Vector3(...p.position ?? [0,0,0]),
    new Quaternion().setFromEuler(new Euler(...p.rotation ?? [0,0,0])),new Vector3(...p.scale ?? [1,1,1]))
}

function instanceMesh(batch:Pick<Batch,'geometry'|'material'>, capacity:number) {
  const mesh = new InstancedMesh(batch.geometry,batch.material,capacity)
  mesh.castShadow = mesh.receiveShadow = true
  mesh.instanceMatrix.setUsage(DynamicDrawUsage)
  mesh.setColorAt(0,new Color())
  mesh.instanceColor!.setUsage(DynamicDrawUsage)
  return mesh
}

function write(mesh:InstancedMesh, row:Row, index:number) {
  mesh.setMatrixAt(index,row.matrix)
  mesh.setColorAt(index,row.color)
}

function sweep<T extends { dispose():void }>(cache:Map<string,T>, used:Set<T>) {
  for (const [key,item] of cache) if (!used.has(item)) {
    cache.delete(key)
    item.dispose()
  }
}

export class Batches {
  readonly root = new Group()
  private entries = new Map<string,Entry>()
  private groups = new Map<string,Batch>()
  private geometries = new Map<string,BufferGeometry>()
  private surfaces = new Surfaces()
  private materials = new Map<string,MeshStandardMaterial>()
  private dirty = new Map<Batch,{first:number,last:number}>()
  private definitions?:World['definitions']
  private resources?:World['resources']
  private meshKeys=new WeakMap<Geometry,string>()
  private release = retainTextures()
  private scene:Scene

  constructor(scene:Scene) {
    this.scene = scene
    layers.set(scene,this)
    scene.add(this.root)
  }

  private batch(shape:Geometry|'round', key:string, finish:()=>ConstructorParameters<typeof MeshStandardMaterial>[0], matrix:Matrix4) {
    let geometryKey=shape==='round' ? 'round' : this.meshKeys.get(shape)
    if (!geometryKey) {
      geometryKey=JSON.stringify(shape)
      if (shape!=='round') this.meshKeys.set(shape,geometryKey)
    }
    const cell = matrix.elements.slice(12,15).map(x => Math.round(x/16))
    let geometry = this.geometries.get(geometryKey)
    if (!geometry) {
      geometry = shape === 'round' ? new SphereGeometry(.5,32,24) : geometryFor(shape,this.resources)
      geometry.computeBoundingBox()
      this.geometries.set(geometryKey,geometry)
    }
    const id = JSON.stringify([cell,geometry.id,key])
    const existing = this.groups.get(id)
    if (existing) return existing
    let material = this.materials.get(key)
    if (!material) {
      material = new MeshStandardMaterial(finish())
      this.materials.set(key,material)
    }
    const mesh = instanceMesh({geometry,material},1)
    const batch:Batch = {geometry,material,mesh,rows:[]}
    this.groups.set(id,batch)
    this.root.add(mesh)
    return batch
  }

  private mark(batch:Batch, index:number) {
    const span = this.dirty.get(batch)
    if (!span) this.dirty.set(batch,{first:index,last:index})
    else {
      span.first = Math.min(span.first,index)
      span.last = Math.max(span.last,index)
    }
  }

  private remove(row:Row) {
    const {batch,index} = row
    const last = batch.rows.pop()!
    if (last !== row) {
      batch.rows[index] = last
      last.index = index
    }
    this.mark(batch,index)
  }

  private update(world:World, entity:Entity, matrix:Matrix4, old?:Entry) {
    const rows:Row[] = []
    const put = (batch:Batch, pose:Matrix4, color:Color, path:string[]) => {
      const prior = old?.rows[rows.length]
      if (prior?.batch === batch) {
        prior.path = path
        if (!pose.equals(prior.matrix)) {
          prior.matrix = pose
          prior.bounds.copy(batch.geometry.boundingBox!).applyMatrix4(pose)
          this.mark(batch,prior.index)
        }
        if (!color.equals(prior.color)) {
          prior.color = color
          batch.mesh.setColorAt(prior.index,color)
          const attr = batch.mesh.instanceColor!
          attr.addUpdateRange(prior.index*3,3)
          attr.needsUpdate = true
        }
        rows.push(prior)
        return
      }
      if (prior) this.remove(prior)
      const row = { batch,index:batch.rows.length,matrix:pose,color,uid:entity.uid,path,
        bounds:batch.geometry.boundingBox!.clone().applyMatrix4(pose) }
      this.mark(batch,row.index)
      batch.rows.push(row)
      rows.push(row)
    }
    const base = matrix.clone()
    const size = new Vector3(...entity.dimensions)
    if (entity.assetId) {
      const asset = resolveAsset(world.definitions,entity.assetId)
      base.scale(size.divide(new Vector3(...asset.dimensions)))
      const parts = instanceComponents(asset,entity.componentOverrides)
      const children = new Map<string|undefined,typeof parts>()
      for (const p of parts) {
        if (!children.has(p.parent)) children.set(p.parent,[])
        children.get(p.parent)!.push(p)
      }
      const tint = new Color(entity.color)
      const visit = (parent:Matrix4,path:string[],override?:string) => {
        for (const p of children.get(path.at(-1)) ?? []) {
          const pose = transform(p).premultiply(parent)
          const ids = [...path,p.id]
          const paint = p.color ?? override
          if (p.geometry) {
            const baseSurface = asset.scopes.get(p.id)!.materials.find(m => m.id === p.material)!
            const surface = p.surface ? {...baseSurface,...p.surface} : baseSurface
            const key = JSON.stringify({...surface,id:undefined,color:undefined})
            const batch = this.batch(p.geometry,key,() => this.surfaces.finish(surface,this.resources),pose)
            put(batch,pose,paint ? new Color(paint) : new Color(surface.color).multiply(tint),ids)
          }
          visit(pose,ids,paint)
        }
      }
      visit(base,[])
    } else {
      const asset = assets[entity.kind]
      base.scale(size).multiply(new Matrix4().makeTranslation(0,-asset.pivot,0))
      const [roughness,metalness] = finishes[entity.material]
      for (const p of asset.parts) {
        const pose = transform({position:p.at,scale:p.size}).premultiply(base)
        const shape = p.shape === 'sphere' ? 'round' : {type:p.shape}
        put(this.batch(shape,entity.material,() => ({roughness,metalness}),pose),pose,new Color(p.accent ?? entity.color),[])
      }
    }
    for (const row of old?.rows.slice(rows.length) ?? []) this.remove(row)
    this.entries.set(entity.uid,{entity,matrix,rows})
  }

  private flush(batch:Batch, first:number, last:number) {
    const {rows} = batch
    if (!rows.length) return
    if (batch.mesh.instanceMatrix.count < rows.length || batch.mesh.instanceMatrix.count > 4*rows.length) {
      batch.mesh.removeFromParent()
      batch.mesh.dispose()
      batch.mesh = instanceMesh(batch,2**Math.ceil(Math.log2(rows.length)))
      this.root.add(batch.mesh)
      first = 0
      last = rows.length-1
    }
    const mesh = batch.mesh
    mesh.count = rows.length
    const end = Math.min(rows.length,last+1)
    for (let i=first;i<end;i++) write(mesh,rows[i],i)
    for (const attr of [mesh.instanceMatrix,mesh.instanceColor!]) {
      if (first >= rows.length) continue
      attr.addUpdateRange(first*attr.itemSize,(end-first)*attr.itemSize)
      attr.needsUpdate = true
    }
    const bounds = new Box3()
    for (const row of rows) bounds.union(row.bounds)
    mesh.boundingBox = bounds
    mesh.boundingSphere = bounds.getBoundingSphere(new Sphere())
    mesh.raycast = (ray,hits) => {
      if (!ray.ray.intersectsBox(bounds)) return
      for (const row of rows) {
        if (!ray.ray.intersectsBox(row.bounds)) continue
        const proxy = new Mesh(batch.geometry,batch.material)
        proxy.matrixWorld.copy(row.matrix)
        proxy.userData = {entityUid:row.uid,componentId:row.path.at(-1)}
        proxy.raycast(ray,hits)
      }
    }
  }

  sync(world:World) {
    if (this.resources!==world.resources) {
      // A new world or undo can bind an existing resource ID to different bytes.
      if (this.resources?.some(r=>world.resources?.some(n=>n.id===r.id && n!==r))) this.clear()
      this.resources=world.resources
    }
    const entities = new Map(world.entities.map(e => [e.uid,e]))
    const poses = new Map<string,Matrix4>()
    function pose(e:Entity):Matrix4 {
      const cached = poses.get(e.uid)
      if (cached) return cached
      const matrix = transform(e)
      if (e.parent) matrix.premultiply(pose(entities.get(e.parent)!))
      poses.set(e.uid,matrix)
      return matrix
    }
    for (const [uid,entry] of this.entries) {
      const e = entities.get(uid)
      if (!e || !batched(e)) {
        for (const row of entry.rows) this.remove(row)
        this.entries.delete(uid)
      }
    }
    const changed = new Set<string>()
    if (world.definitions !== this.definitions) {
      for (const d of world.definitions) if (!this.definitions?.includes(d)) changed.add(d.id)
      // Follow reverse edges even when the enclosing definition retained identity.
      let size
      do {
        size = changed.size
        for (const d of world.definitions) {
          if (d.components.some(p => p.assetId && changed.has(p.assetId))) changed.add(d.id)
        }
      } while (size !== changed.size)
    }
    for (const e of world.entities) if (batched(e)) {
      const old = this.entries.get(e.uid)
      const matrix = pose(e)
      if (old?.entity === e && old.matrix.equals(matrix) && (!e.assetId || !changed.has(e.assetId))) continue
      this.update(world,e,matrix,old)
    }
    this.definitions = world.definitions
    if (!this.dirty.size) return
    for (const [batch,span] of this.dirty) this.flush(batch,span.first,span.last)
    this.dirty.clear()
    for (const [id,batch] of this.groups) if (!batch.rows.length) {
      this.groups.delete(id)
      batch.mesh.removeFromParent()
      batch.mesh.dispose()
    }
    const active = [...this.groups.values()]
    sweep(this.geometries,new Set(active.map(b => b.geometry)))
    sweep(this.materials,new Set(active.map(b => b.material)))
    this.surfaces.sweep(this.materials.values())
  }

  selection(uid:string, component?:string) {
    const entry = this.entries.get(uid)
    if (!entry) return
    const root = new Group()
    for (const row of entry.rows) if (!component || row.path.includes(component)) {
      const part = new Mesh(row.batch.geometry,row.batch.material)
      part.matrixAutoUpdate = false
      part.matrix.copy(row.matrix)
      overlayScene.set(part,this.scene)
      root.add(part)
    }
    return root.children.length ? root : undefined
  }

  snapshot(scene:Scene, ids:Set<string>, parts:string[], isolated:boolean, release:(()=>void)[]) {
    const bounds = new Box3()
    for (const batch of this.groups.values()) {
      const matches = batch.rows.filter(row => ids.has(row.uid) && (!parts.length || parts.some(id => row.path.includes(id))))
      for (const row of matches) bounds.union(row.bounds)
      const rows = isolated ? matches : batch.rows
      if (!rows.length) continue
      const mesh = instanceMesh(batch,rows.length)
      rows.forEach((row,i) => write(mesh,row,i))
      scene.add(mesh)
      release.push(() => mesh.dispose())
    }
    return bounds
  }

  private clear() {
    this.dirty.clear()
    for (const batch of this.groups.values()) batch.mesh.dispose()
    sweep(this.geometries,new Set())
    sweep(this.materials,new Set())
    this.entries.clear()
    this.groups.clear()
    this.root.clear()
    this.surfaces.sweep()
  }

  dispose() {
    layers.delete(this.scene)
    this.root.removeFromParent()
    this.clear()
    this.release()
  }
}
