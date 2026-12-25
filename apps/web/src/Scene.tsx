import { CinematicView } from './CinematicView'
import { fitSiteShadows } from './siteLighting'
import { Geography } from './Geography'
import { Instances } from './Instances'
import { batched } from './batches'
import { createCapture, type Capture } from './capture'
import { useLayoutEffect, type RefObject, useRef, type ReactNode } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Navigation } from './Navigation'
import type { Pick } from './picking'
import { childrenByParent, assets, finishes, type Entity, type Position, type World } from '@world/core'
import { Box3, Group, Mesh, MathUtils } from 'three'
import { blocksView } from './sightline'

function StructuralSurface({ children }: { children: ReactNode }) {
  const group = useRef<Group>(null)
  const opacity = useRef(1)
  const bounds = useRef(new Box3())

  useFrame(({ camera,invalidate }, delta) => {
    const surface = group.current
    if (!surface) return
    const blocked = blocksView(bounds.current.setFromObject(surface), camera.position)
    const target = blocked ? 0 : 1
    if (opacity.current === target) return
    const step = Math.min(delta / 0.18, 1)
    opacity.current = MathUtils.clamp(opacity.current + (blocked ? -step : step), 0, 1)
    if (opacity.current!==target) invalidate()
    surface.visible = opacity.current > 0
    surface.traverse(part => {
      if (!(part instanceof Mesh) || part.userData.selectionMarker) return
      const material = part.material
      const fading = opacity.current < 1
      if (material.transparent !== fading) {
        material.transparent = fading
        material.depthWrite = !fading
        material.needsUpdate = true
      }
      material.opacity = opacity.current
    })
  })

  // Three skips child hit testing when a group's raycast returns false.
  return <group userData={{ structure:true }} ref={group} raycast={() => opacity.current === 1}>{children}</group>
}

function Box({ at, size, color, material }: { material?:Entity['material'], at: Position, size: Position, color: string }) {
  return <mesh position={at} castShadow receiveShadow>
    <boxGeometry args={size}/><meshStandardMaterial roughness={finishes[material ?? 'matte'][0]} metalness={finishes[material ?? 'matte'][1]} color={color}/>
  </mesh>
}

function Shape(entity:Entity) {
  const { kind, color, material, dimensions } = entity
  const asset = assets[kind]
  const [roughness,metalness] = finishes[material]
  const finish = { roughness,metalness }
  if (!asset.parts.length) return <group scale={dimensions.map((d,i) => d/asset.dimensions[i]) as Position}>
    <Original {...entity}/>
  </group>
  return <group scale={dimensions}>
    <group position-y={-asset.pivot}>
      {kind === 'candle' && entity.tags.includes('lit') && <>
        <mesh position-y={1.06} scale={[.31,.15,.31]}>
          <sphereGeometry/><meshBasicMaterial color="#fff4ae"/>
        </mesh>
        <pointLight position-y={1.14} color="#ffae51" intensity={1.15} distance={2.6}/>
      </>}
      {asset.parts.map(({ shape,at,size,accent },i) =>
        <mesh key={i} position={at} scale={size} castShadow receiveShadow>
          {shape === 'box' ? <boxGeometry/> : shape === 'sphere' ?
            <sphereGeometry args={[.5,32,24]}/> : <cylinderGeometry args={[.5,.5,1,32]}/>}
          <meshStandardMaterial color={accent ?? color} {...finish}/>
        </mesh>)}
    </group>
  </group>
}

function TavernRoom({ color }: { color: string }) {
  const timber = '#402319'
  function wall(width: number) {
    return <StructuralSurface>
      <Box at={[0,2,0]} size={[width,4,.1]} color={color}/>
      <Box at={[0,.58,.07]} size={[width,1.16,.06]} color="#663a25"/>
      {[.1,1.15,3.84].map(y =>
        <Box key={y} at={[0,y,.11]} size={[width,.17,.14]} color={timber}/>)}
      {[-width/2+.12,0,width/2-.12].map(x =>
        <Box key={x} at={[x,2,.12]} size={[.22,4,.18]} color={timber}/>)}
      {[-1,1].map(side =>
        <group key={side} position={[side*(width/2-.74),3.17,.11]} rotation-z={-side*Math.PI/4}>
          <Box at={[0,0,0]} size={[.16,1.66,.14]} color={timber}/>
        </group>)}
    </StructuralSurface>
  }
  return <>
    <group position-z={-3}>{wall(8)}</group>
    <group position-x={-4} rotation-y={Math.PI/2}>{wall(6)}</group>
    {Array.from({length:32},(_,i) =>
      <Box key={i} at={[i*.25-3.875,-.07,0]} size={[.245,.14,6]}
        color={['#57321f','#633923','#512e20','#704027','#603622'][i%5]}/>)}
  </>
}

function Original({ kind, color, material, tags }: Entity) {
  if (kind === 'room' && tags.includes('tavern')) return <TavernRoom color={color}/>
  const [roughness,metalness] = finishes[material]
  const finish = { roughness,metalness }
  switch (kind) {
    case 'room': return <>
      <StructuralSurface>
        <Box at={[0,2,-3]} size={[8,4,.1]} color={color} material={material}/>
        <Box at={[0,.1,-2.93]} size={[8,.2,.08]} color="#fff3dc"/>
        <Box at={[-.9,2.45,-2.91]} size={[2.65,2.05,.1]} color="#fff3dc"/>
        {[-1.52,-.28].flatMap(x => [1.98,2.92].map(y =>
          <mesh key={x+','+y} position={[x,y,-2.85]}>
            <planeGeometry args={[1.15,.85]}/><meshBasicMaterial color="#daf3fd"/>
          </mesh>))}
      </StructuralSurface>
      <StructuralSurface>
        <Box at={[-4,2,0]} size={[.1,4,6]} color={color} material={material}/>
        <Box at={[-3.93,.1,0]} size={[.08,.2,6]} color="#fff3dc"/>
      </StructuralSurface>
      <StructuralSurface>
        {/* Keep the exterior directional light available to the room. */}
        <mesh position={[0,4.05,0]} receiveShadow>
          <boxGeometry args={[8,.1,6]}/><meshStandardMaterial color="#fff3dc"/>
        </mesh>
      </StructuralSurface>
      <StructuralSurface>
        {Array.from({length: 16}, (_,i) =>
          <Box key={i} at={[i*.5-3.75,-.06,0]} size={[.495,.12,6]} color={i%2 ? '#dfbc94' : '#e5c59f'}/>)}
      </StructuralSurface>
    </>
    case 'basket': return <>
      <mesh position={[0,.045,0]} receiveShadow>
        <cylinderGeometry args={[.67,.64,.09,48]}/><meshStandardMaterial {...finish} color={color}/>
      </mesh>
      {Array.from({length: 6}, (_,i) =>
        <mesh key={i} rotation-x={Math.PI/2} position={[0,.07+i*.06,0]} castShadow receiveShadow>
          <torusGeometry args={[.665+i*.019,i===5?.05:.035,10,64]}/>
          <meshStandardMaterial {...finish} color={i%2 ? color : '#a46530'}/>
        </mesh>)}
    </>
    case 'apple': return <>
      <mesh scale={[1,.93,1]} castShadow receiveShadow>
        <sphereGeometry args={[.23,32,24]}/><meshStandardMaterial {...finish} color={color}/>
      </mesh>
      <mesh position={[0,.24,0]} rotation-z={-.22}>
        <cylinderGeometry args={[.014,.019,.14]}/><meshStandardMaterial color="#54331f"/>
      </mesh>
      <mesh position={[.083,.26,0]} scale={[.09,.02,.044]} rotation-z={.38}>
        <sphereGeometry/><meshStandardMaterial color="#4f802b"/>
      </mesh>
    </>
  }
}

type CaptureProps = { capture:RefObject<Capture | undefined>, world:World, uids:readonly string[], componentId?:string }

function CapturePort({ capture,world,uids,componentId }:CaptureProps) {
  const { scene,camera,gl } = useThree()
  const source = useRef({ scene,camera,gl,world,uids,componentId })
  useLayoutEffect(() => {
    Object.assign(source.current,{ scene,camera,gl,world,uids,componentId })
  },[scene,camera,gl,world,uids,componentId])
  useLayoutEffect(() => {
    const port = createCapture(source.current)
    capture.current = port.capture
    return () => {
      capture.current = undefined
      port.dispose()
    }
  },[capture])
  return null
}

export function Scene({ world, uids, select, capture, componentId, frameRef }: CaptureProps & {
  select: (target?:Pick,toggle?:boolean) => void, frameRef:RefObject<((region?:string|null)=>void)|undefined>
}) {
  // Only special effects and their transform ancestors need React scene nodes.
  const byId = new Map(world.entities.map(e => [e.uid,e]))
  const needed = new Set<Entity>()
  for (const e of world.entities) if (!batched(e)) {
    let node:Entity|undefined = e
    while (node && !needed.has(node)) {
      needed.add(node)
      node = node.parent ? byId.get(node.parent) : undefined
    }
  }
  const children = childrenByParent([...needed])
  function branch(parent: string | null) : React.ReactNode {
    return children.get(parent)?.map(e =>
      <group userData={{ entityUid:e.uid }} key={e.uid} position={e.position} rotation={e.rotation} scale={e.scale}>
        {!batched(e) && !((world.terrain || world.environment?.showRoom===false) && e.kind === 'room') && <Shape {...e}/>}
        {branch(e.uid)}
      </group>)
  }
  const inn = !world.terrain && world.entities.some(e => e.kind === 'room' && e.tags.includes('tavern'))
  const env = world.environment ?? {}
  const size = env.shadowSize ?? 2048
  return <Canvas dpr={env.resolutionScale ?? [1,2]} frameloop={world.terrain || env.bloom || env.occlusion ? 'demand' : 'always'} shadows={env.shadowRadius === undefined ? true : 'percentage'} camera={{position:inn ? [2.4,6,7] : [3.2,4.5,5.4], fov:inn ? 55 : 36}}>
    <color attach="background" args={[env.background ?? (world.terrain ? '#cadddf' : inn ? '#241a18' : '#ede9df')]}/>
    <hemisphereLight color={env.sky ?? '#ffffff'} intensity={env.ambientIntensity ?? (inn ? .85 : 1.65)}
      groundColor={env.ground ?? '#e5b590'}/>
    <directionalLight key={size}
      ref={sun=>{ if (sun) fitSiteShadows(sun,world) }} color={env.sunColor ?? '#ffffff'}
      intensity={env.sunIntensity ?? (inn ? 1.55 : 2.1)} castShadow={env.shadows ?? true}
      shadow-mapSize={[size,size]} shadow-radius={env.shadowRadius ?? 1} shadow-bias={env.shadowBias ?? -.00015}/>
    {inn && <pointLight position={[-.8,2.7,-1.3]} intensity={5} color="#ffbd73" distance={4}/>}
    <Instances world={world}/>
    <CinematicView world={world}/>
    <Navigation world={world} uids={uids} selected={uids.length === 1 ? uids[0] : undefined} componentId={componentId} select={select} frameRef={frameRef}/>
    {world.terrain && <Geography terrain={world.terrain}/>}
    <CapturePort componentId={componentId} capture={capture} world={world} uids={uids}/>
    {branch(null)}
  </Canvas>
}
