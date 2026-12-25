import { pipeline } from './cinema'
import { fitSiteShadows } from './siteLighting'
import { batched, Batches, layers } from './batches'
import { regionBounds, TerrainLayer } from './terrain'
import { regionById, subtree, resolveAsset } from '@world/core'
import type { Expanded, World } from '@world/core'
import {
  Box3, Camera, Color, DirectionalLight, Group, Light, Mesh, MeshStandardMaterial,
  Object3D, OrthographicCamera, PerspectiveCamera, Ray, Scene, Vector3, WebGLRenderer
} from 'three'
import { Surfaces } from './surfaces'
import { geometryFor } from './geometry'
import { ownGeometry } from './picking'
import type { CaptureRequest } from './operations'

type View = NonNullable<CaptureRequest['view']>
type Source = { scene:Scene, camera:Camera, gl:WebGLRenderer, world:World, uids:readonly string[], componentId?:string }
export type Capture = (request:CaptureRequest, world:World, selected:readonly string[], componentId?:string, proposal?:World) => {
  image:string, view:View, width:number, height:number, isolated:boolean,
  regionUid?:string, stats?:{calls:number,triangles:number,renderMs:number}, entityUids:string[], targetUids:string[], componentIds:string[], assetId?:string
}

export function frame(bounds:Box3, view:View, current:Camera) {
  if (bounds.isEmpty()) throw Error('No geometry to frame')
  const center = bounds.getCenter(new Vector3())
  const direction = view === 'current' ? current.clone().getWorldDirection(new Vector3()).negate() : new Vector3(...({
    front:[0,0,1], rear:[0,0,-1], side:[1,0,0], top:[0,1,0], perspective:[.75,.55,1]
  }[view])).normalize()
  const radius = Math.max(.001,bounds.getSize(new Vector3()).length()/2)
  const lens = view === 'perspective' || view === 'current' && current instanceof PerspectiveCamera
    ? new PerspectiveCamera(view === 'current' && current instanceof PerspectiveCamera ? current.getEffectiveFOV() : 38,1)
    : new OrthographicCamera()
  if (view === 'top') lens.up.set(0,0,-1)
  lens.position.copy(center).addScaledVector(direction,3*radius)
  lens.lookAt(center)
  lens.updateMatrixWorld()
  const projected = bounds.clone().applyMatrix4(lens.matrixWorldInverse)
  const size = projected.getSize(new Vector3())
  const half = Math.max(.0001,size.x,size.y)*.58
  const distance = lens instanceof PerspectiveCamera
    ? size.z/2 + half/Math.tan(lens.fov*Math.PI/360) + .01*radius : 3*radius
  if (lens instanceof OrthographicCamera) {
    lens.left = lens.bottom = -half
    lens.right = lens.top = half
  }
  lens.position.copy(center).addScaledVector(direction,distance)
  lens.near = radius*.001
  lens.far = distance+radius*2
  lens.updateProjectionMatrix()
  lens.updateMatrixWorld()
  return lens
}

function preview(asset:Expanded, world:World, release:(()=>void)[]) {
  const root = new Group()
  const pool = new Surfaces()
  release.push(() => pool.sweep())
  const nodes = new Map(asset.components.map(p => [p.id,new Group()]))
  for (const p of asset.components) {
    const node = nodes.get(p.id)!
    node.userData.componentId = p.id
    if (p.position) node.position.fromArray(p.position)
    if (p.rotation) node.rotation.set(...p.rotation)
    if (p.scale) node.scale.fromArray(p.scale)
    const parent = p.parent ? nodes.get(p.parent)! : root
    parent.add(node)
    if (!p.geometry) continue
    const surface = asset.scopes.get(p.id)!.materials.find(m => m.id === p.material)!
    const geometry = geometryFor(p.geometry,world.resources)
    const material = new MeshStandardMaterial({ ...pool.finish(surface,world.resources),color:surface.color })
    release.push(() => geometry.dispose(),() => material.dispose())
    const mesh = new Mesh(geometry,material)
    mesh.castShadow = mesh.receiveShadow = true
    node.add(mesh)
  }
  return root
}

function lookup(root:Object3D, key:'entityUid'|'componentId', ids:string[]) {
  const nodes = new Map<string,Object3D>()
  function visit(node:Object3D) {
    // A child entity can reuse the same definition and component IDs.
    if (key === 'componentId' && node !== root && node.userData.entityUid) return
    if (node.userData[key]) nodes.set(node.userData[key],node)
    node.children.forEach(visit)
  }
  visit(root)
  return ids.map(id => {
    const found = nodes.get(id)
    if (!found) throw Error('Unknown capture target '+id)
    return found
  })
}

function removeMarkers(scene:Scene) {
  const markers:Object3D[] = []
  scene.traverse(node => {
    if (node.userData.selectionMarker) markers.push(node)
  })
  markers.forEach(node => node.removeFromParent())
}

function cutaway(scene:Scene, camera:Camera, center:Vector3, release:(()=>void)[]) {
  const ray = center.clone().sub(camera.position)
  const distance = ray.length()
  const sight = new Ray(camera.position,ray.normalize())
  scene.traverse(node => {
    if (!node.userData.structure) return
    const box = new Box3().setFromObject(node)
    const hit = sight.intersectBox(box,new Vector3())
    node.visible = !box.containsPoint(camera.position) && (!hit || hit.distanceTo(camera.position) >= distance)
    if (!node.visible) return
    node.traverse(part => {
      if (!(part instanceof Mesh) || part.material.opacity === 1) return
      const material = part.material.clone()
      material.opacity = 1
      material.transparent = false
      material.depthWrite = true
      part.material = material
      release.push(() => material.dispose())
    })
  })
}

export function prepare(source:Pick<Source,'scene'|'camera'|'world'>, request:CaptureRequest, selected:readonly string[], release:(()=>void)[], proposal?:World) {
  const view = request.view ?? 'current'
  const targetUids = request.selected ? [...selected] : request.uids ?? []
  const componentIds = request.componentIds ?? []
  const isolated = Boolean(request.assetId || request.isolate)
  if (request.selected && !targetUids.length) throw Error('Empty selection')
  if (componentIds.length && !request.assetId && targetUids.length !== 1) throw Error('Specify one instance for components')
  if (isolated && !request.assetId && !targetUids.length) throw Error('Specify an isolation target')
  const liveLayer = layers.get(source.scene)
  let layer = liveLayer
  if (proposal) {
    source = {...source,world:proposal}
    const temporary = new Batches(new Scene())
    release.push(()=>temporary.dispose())
    temporary.sync(proposal)
    layer = temporary
  }
  const t = source.world.terrain
  if (request.regionUid && !t) throw Error('No terrain')
  const region = t && request.regionUid ? regionById(t,request.regionUid) : undefined
  const exact = view === 'current' && !isolated && !targetUids.length && !region
  const scene = source.scene.clone(false)
  for (const child of source.scene.children) if (child !== liveLayer?.root && (exact || !child.userData.terrainLayer)) scene.add(child.clone())
  if (t && !isolated) for (const child of scene.children) {
    if (child instanceof DirectionalLight && !child.userData.lightId) fitSiteShadows(child,source.world)
  }
  if (proposal) {
    // Transform-only ancestors of non-batched children (e.g. lit candles)
    // must follow a relocated assembly in the preview too.
    const owners = new Map(proposal.entities.map(e=>[e.uid,e]))
    scene.traverse(node=>{
      const owner = owners.get(node.userData.entityUid)
      if (owner?.assetId && node.parent?.userData.entityUid === owner.parent) {
        node.position.fromArray(owner.position)
        node.rotation.set(...owner.rotation)
      }
    })
  }
  const included = new Set<string>()
  let ordinary = targetUids
  if (layer && !request.assetId) {
    const entities = new Map(source.world.entities.map(e => [e.uid,e]))
    for (const uid of targetUids) {
      const e = entities.get(uid)
      if (!e) throw Error('Unknown capture target '+uid)
      if (componentIds.length) {
        if (!e.assetId || componentIds.some(id => !resolveAsset(source.world.definitions,e.assetId!).scopes.has(id)))
          throw Error('Unknown component')
      }
      if (request.selected || componentIds.length) included.add(uid)
      else for (const child of subtree(source.world.entities,uid)) included.add(child.uid)
    }
    ordinary = [...included].filter(uid => !batched(entities.get(uid)!))
  }
  if (!exact) removeMarkers(scene)
  let targets = ordinary.length ? lookup(scene,'entityUid',ordinary) : []
  if (request.assetId) {
    const asset = source.world.definitions.find(d => d.id === request.assetId)
    if (!asset) throw Error('Unknown definition')
    targets = [preview(resolveAsset(source.world.definitions,asset.id),source.world,release)]
  }
  if (componentIds.length && targets.length) targets = lookup(targets[0],'componentId',componentIds)
  if ((request.selected || layer && targetUids.length) && !componentIds.length) {
    targets = targets.flatMap(ownGeometry)
    if (!layer && !targets.length) throw Error('No selected geometry')
  }
  if (isolated) {
    scene.updateMatrixWorld(true)
    const roots = targets.filter(node => {
      for (let p=node.parent;p;p=p.parent) if (targets.includes(p)) return false
      return true
    })
    for (const node of [...scene.children]) if (!(node instanceof Light)) scene.remove(node)
    for (const node of roots) {
      node.updateWorldMatrix(true,true)
      node.matrix.copy(node.matrixWorld)
      node.matrixAutoUpdate = false
      scene.add(node)
    }
    scene.background = new Color(source.world.environment?.background ?? '#343944')
  }
  scene.updateMatrixWorld(true)
  const batchBounds = !request.assetId && layer ? layer.snapshot(scene,included,componentIds,isolated,release) : new Box3()
  let camera = source.camera.clone()
  if (!exact) {
    const bounds = region && t ? regionBounds(t,region) : batchBounds
    for (const node of targets.length || targetUids.length || region ? targets : [scene]) bounds.expandByObject(node,true)
    if (t && !region && !isolated && !targetUids.length) bounds.union(regionBounds(t))
    camera = frame(bounds,view,source.camera)
    if (t && !isolated) {
      if (camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera) {
        camera.far += Math.hypot(...t.size)
        camera.updateProjectionMatrix()
      }
      const terrain = new TerrainLayer()
      release.push(()=>terrain.dispose())
      terrain.update(t,camera.position)
      scene.add(terrain.root)
    }
    cutaway(scene,camera,bounds.getCenter(new Vector3()),release)
  }
  const entityUids = new Set(targetUids)
  if (layer) for (const e of source.world.entities) if (!isolated || included.has(e.uid)) entityUids.add(e.uid)
  scene.traverse(node => {
    if (node.userData.entityUid) entityUids.add(node.userData.entityUid)
    if (node instanceof Light && node.shadow) release.push(() => node.shadow?.dispose())
  })
  return { scene,camera,metadata:{ view,regionUid:request.regionUid,isolated,targetUids,componentIds,assetId:request.assetId,entityUids:[...entityUids] } }
}

export function createCapture(source:Source) {
  let renderer:WebGLRenderer|undefined
  const capture:Capture = (request,world,selected,componentId,proposal) => {
    if (world !== source.world || selected !== source.uids || componentId !== source.componentId) throw Error('Viewport updating. Retry capture.')
    const release:(()=>void)[] = []
    try {
      const { scene,camera,metadata } = prepare(source,request,selected,release,proposal)
      renderer ??= new WebGLRenderer({ antialias:true })
      renderer.toneMapping = source.gl.toneMapping
      renderer.toneMappingExposure = source.gl.toneMappingExposure
      renderer.outputColorSpace = source.gl.outputColorSpace
      renderer.shadowMap.enabled = source.gl.shadowMap.enabled
      renderer.shadowMap.type = source.gl.shadowMap.type
      const aspect = camera instanceof PerspectiveCamera ? camera.aspect : 1
      const width = Math.max(1,Math.round(640*Math.min(1,aspect)))
      const height = Math.max(1,Math.round(640*Math.min(1,1/aspect)))
      renderer.setSize(width,height,false)
      const start = performance.now()
      const view=pipeline(renderer,scene,camera,world.environment ?? {})
      release.push(view.dispose)
      const stats=view.render()
      const image = renderer.domElement.toDataURL('image/jpeg',.92).split(',')[1]
      if (!image || renderer.getContext().isContextLost()) throw Error('Capture unavailable')
      return { ...metadata,width,height,image,stats:{...stats,renderMs:performance.now()-start} }
    } finally {
      release.forEach(dispose => dispose())
    }
  }
  function dispose() {
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
  return { capture,dispose }
}
