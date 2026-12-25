import { useLayoutEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { Terrain } from '@world/core'
import { TerrainLayer } from './terrain'

export function Geography({terrain}:{terrain:Terrain}) {
  const {scene,camera} = useThree()
  const layer = useRef<TerrainLayer|undefined>(undefined)
  useLayoutEffect(()=>{
    const current = new TerrainLayer()
    scene.add(current.root)
    layer.current = current
    return () => current.dispose()
  },[scene])
  useLayoutEffect(()=>layer.current!.update(terrain,camera.position),[scene,camera,terrain])
  useFrame(()=>layer.current!.update(terrain,camera.position))
  return null
}
