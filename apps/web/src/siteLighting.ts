import type { World } from '@world/core'
import type { DirectionalLight } from 'three'

// Move the single shadow frustum with its target, keeping the sun direction.
// The original room-sized frustum is still used outside generated settlements.
export function fitSiteShadows(sun:DirectionalLight,world:World) {
  const tags = new Set(world.terrain && world.entities.flatMap(e=>e.tags))
  const site = world.terrain?.regions.slice().reverse().find(r=>r.kind==='settlement' && tags.has('site:'+r.uid))
  const lens = sun.shadow.camera
  sun.position.fromArray(world.environment?.sunPosition ?? [3,6,2])
  if (!site) {
    sun.target.position.set(0,0,0)
    sun.target.updateMatrixWorld()
    lens.left = lens.bottom = -5
    lens.right = lens.top = 5
    lens.far = 500
    lens.updateProjectionMatrix()
    return
  }
  const {center:[x,z],radius} = site
  sun.target.position.set(x,site.height ?? 0,z)
  sun.target.updateMatrixWorld()
  sun.position.setLength(radius*2).add(sun.target.position)
  lens.left = lens.bottom = -radius
  lens.right = lens.top = radius
  lens.far = radius*4
  lens.updateProjectionMatrix()
}
