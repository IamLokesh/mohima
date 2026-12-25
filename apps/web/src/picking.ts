import { layers, overlayScene } from './batches'
import { resolveAsset } from '@world/core'
import { Mesh, MeshBasicMaterial, Object3D, Raycaster, type Intersection } from 'three'
import type { World } from '@world/core'

export type Pick = { uid:string, componentId?:string }
export type Choice = { selected?:string, componentId?:string }

export function toggleUid(uids:readonly string[], uid:string) {
  return uids.includes(uid) ? uids.filter(id => id !== uid) : [...uids,uid]
}

// Entity transforms also parent other entities. Only the owner's shapes belong to a pick.
export function ownGeometry(node:Object3D) {
  if (!node.userData.entityUid || node instanceof Mesh) return [node]
  return node.children.filter(child => !child.userData.entityUid && !child.userData.selectionMarker)
}

export function selectionNodes(scene:Object3D, uids:readonly string[], componentId?:string) {
  return uids.flatMap(selected => {
    const node = selectedNode(scene,{ selected,componentId })
    return node ? [node] : []
  })
}

export function parentOf(world:World, target:Pick):Pick {
  const owner = world.entities.find(e => e.uid === target.uid)!
  if (!target.componentId) return { uid:owner.parent ?? owner.uid }
  const asset = resolveAsset(world.definitions,owner.assetId!)
  return { uid:owner.uid,componentId:asset.components.find(p => p.id === target.componentId)?.parent }
}

export function selectedNode(scene:Object3D, { selected,componentId }:Choice) {
  if (!selected) return
  const proxy = layers.get(scene)?.selection(selected,componentId)
  if (proxy) return proxy
  let match:Object3D|undefined
  function visit(node:Object3D, inside:boolean) {
    if (node.userData.entityUid) inside = node.userData.entityUid === selected
    if (inside && (!componentId || node.userData.componentId === componentId)) {
      match = node
      return
    }
    for (const child of node.children) if (!match) visit(child,inside)
  }
  visit(scene,false)
  return match
}

function hitTarget(mesh:Object3D):Pick|undefined {
  let componentId:string|undefined
  let uid:string|undefined
  for (let node:Object3D|null = mesh; node; node=node.parent) {
    if (!node.visible || node.userData.selectionMarker) return
    if (uid) continue
    componentId ??= node.userData.componentId
    uid = node.userData.entityUid
  }
  return uid ? { uid,componentId } : undefined
}

export function pick(ray:Raycaster, root:Object3D) {
  const hits:Intersection[] = ray.intersectObject(root,true)
  for (const hit of hits) {
    if (hit.object.userData.ground) return
    const target = hitTarget(hit.object)
    if (target) return target
  }
}

export function choose(world:World, hit:Pick, current:Choice, exact:boolean, parent:boolean):Pick {
  if (parent) {
    if (current.selected === hit.uid) return parentOf(world,{uid:hit.uid,componentId:current.componentId})
    return parentOf(world,{uid:hit.uid})
  }
  if (exact || !hit.componentId || current.selected === hit.uid) return hit
  const group = parentOf(world,hit)
  return group.componentId ? group : { uid:hit.uid }
}

// Overlay only actual triangles and reuse their buffers. Never change the asset material.
export function highlight(...targets:Object3D[]) {
  const material = new MeshBasicMaterial({
    color:'#ffbd30',transparent:true,opacity:.43,depthWrite:false,polygonOffset:true,
    polygonOffsetFactor:-2,polygonOffsetUnits:-2,toneMapped:false
  })
  const overlays = new Map<Mesh,Mesh>()
  for (const target of targets.flatMap(ownGeometry)) target.traverse(node => {
    if (node instanceof Mesh && !node.userData.selectionMarker) {
      const overlay = new Mesh(node.geometry,material)
      overlay.userData.selectionMarker = true
      overlay.raycast = () => {}
      overlay.renderOrder = 2
      overlays.set(node,overlay)
    }
  })
  overlays.forEach((overlay,mesh) => {
    const scene = overlayScene.get(mesh)
    if (!scene) mesh.add(overlay)
    else {
      overlay.matrixAutoUpdate = false
      overlay.matrix.copy(mesh.matrix)
      scene.add(overlay)
    }
  })
  return () => {
    overlays.forEach(mesh => mesh.removeFromParent())
    material.dispose()
  }
}
