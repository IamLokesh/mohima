import { useFrame, useThree } from '@react-three/fiber'
import { useLayoutEffect, useRef } from 'react'
import type { World } from '@world/core'
import { addLighting, diagnostics, pipeline } from './cinema'

export function CinematicView({world}:{world:World}) {
  const {gl,scene,camera,invalidate}=useThree()
  const view=useRef<ReturnType<typeof pipeline>|undefined>(undefined)
  const last=useRef<World|undefined>(undefined)
  const env=world.environment
  useLayoutEffect(()=>{
    const release=addLighting(scene,env ?? {})
    const renderer=pipeline(gl,scene,camera,env ?? {})
    view.current=renderer
    invalidate()
    return ()=>{
      view.current=undefined
      renderer.dispose()
      release()
    }
  },[gl,scene,camera,env,invalidate])
  useFrame(()=>{
    if (view.current) diagnostics.set(world,view.current.render(last.current!==world))
    last.current=world
  },1)
  return null
}
