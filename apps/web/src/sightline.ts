import { Box3, Ray, Vector3 } from 'three'

export const focus = new Vector3(0, 1.45, 0)

export function blocksView(bounds: Box3, camera: Vector3) {
  const direction = camera.clone().sub(focus)
  const distance = direction.lengthSq()
  const hit = new Ray(focus, direction.normalize()).intersectBox(bounds, new Vector3())
  return bounds.containsPoint(focus) || !!hit && hit.distanceToSquared(focus) <= distance
}
