import { useLayoutEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import type { World } from '@world/core'
import { Batches } from './batches'

export function Instances({world}:{world:World}) {
  const scene = useThree(state => state.scene)
  const ref = useRef<Batches|undefined>(undefined)
  useLayoutEffect(() => {
    const layer = new Batches(scene)
    ref.current = layer
    return () => layer.dispose()
  },[scene])
  useLayoutEffect(() => ref.current!.sync(world),[scene,world])
  return null
}
