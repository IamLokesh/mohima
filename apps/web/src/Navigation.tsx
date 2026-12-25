import { useEffect, useLayoutEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Box3, Euler, MathUtils, PerspectiveCamera, Raycaster, Vector2, Vector3, type Scene } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { regionBounds } from './terrain'
import { regionById, type World } from '@world/core'
import { choose, highlight, pick, ownGeometry, selectionNodes, type Choice, type Pick } from './picking'
import { focus } from './sightline'

type Props = Choice & { world:World, uids:readonly string[], select:(target?:Pick,toggle?:boolean)=>void, frameRef:React.RefObject<((region?:string|null)=>void)|undefined> }

export function framing(camera:PerspectiveCamera, bounds:Box3) {
  const target = bounds.getCenter(new Vector3())
  const direction = camera.getWorldDirection(new Vector3())
  const projected = bounds.clone().applyMatrix4(camera.matrixWorldInverse)
  const size = projected.getSize(new Vector3())
  const distance = size.z/2 + .59*Math.max(size.y,size.x/camera.aspect)/Math.tan(camera.getEffectiveFOV()*Math.PI/360)
  return { target, position:target.clone().addScaledVector(direction,-Math.max(.005,distance)) }
}

export function movement(camera:PerspectiveCamera, keys:Set<string>, speed:number) {
  const axis = (positive:string,negative:string) => Number(keys.has(positive))-Number(keys.has(negative))
  const local = new Vector3(axis('d','a'),0,axis('s','w'))
  const vertical = axis('e','q')
  const magnitude = Math.max(1,Math.hypot(local.x,vertical,local.z))
  local.applyQuaternion(camera.quaternion)
  local.y += vertical
  return local.multiplyScalar(speed*(keys.has('shift') ? 4 : 1)/magnitude)
}

function typing(target:EventTarget|null) {
  return target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest('input,textarea,select,[role=textbox]')))
}

function attach(camera:PerspectiveCamera, canvas:HTMLCanvasElement, scene:Scene, state:React.RefObject<Props>,invalidate:()=>void) {
  const orbit = new OrbitControls(camera,canvas)
  const redraw = () => invalidate()
  orbit.addEventListener('change',redraw)
  orbit.target.copy(focus)
  orbit.enablePan = false
  orbit.mouseButtons.RIGHT = null
  orbit.minDistance = .001
  orbit.update()
  const keys = new Set<string>()
  const velocity = new Vector3()
  const ray = new Raycaster()
  let flight:ReturnType<typeof framing>|undefined
  let press:{ x:number,y:number,id:number,button:number,moved:boolean,toggle:boolean }|undefined
  let sceneSize = 1
  let geography = ''
  function overview() {
    const t = state.current.world.terrain
    if (!t) return
    const distance = Math.max(t.size[0]/camera.aspect,t.size[1])*1.9
    orbit.target.set(0,t.base,0)
    camera.position.set(0,t.base+distance*.83,distance*.63)
    velocity.setScalar(0)
    flight = undefined
    orbit.update()
  }
  function resize() {
    scene.updateMatrixWorld()
    const size = new Box3().setFromObject(scene).getSize(new Vector3())
    sceneSize = Math.max(.1,size.length())
    const t = state.current.world.terrain
    const key = t ? [t.seed,...t.size].join('/') : ''
    if (key!==geography) {
      if (t) overview()
      else {
        flight = undefined
        orbit.target.copy(focus)
        camera.position.set(3.2,4.5,5.4)
        orbit.update()
      }
      geography = key
    }
    camera.near = t ? .05 : Math.min(.01,sceneSize*.0001)
    camera.far = Math.max(1000,sceneSize*100)
    camera.updateProjectionMatrix()
  }
  function frame(region?:string|null) {
    invalidate()
    if (region === null) return overview()
    const t = state.current.world.terrain
    if (t && region) {
      const bounds = regionBounds(t,regionById(t,region))
      velocity.setScalar(0)
      flight = framing(camera,bounds)
      return
    }
    const { uids,componentId } = state.current
    if (t && uids.length===1 && state.current.world.entities.some(e=>e.uid===uids[0] && e.kind==='room'))
      return overview()
    const box = new Box3()
    for (const node of selectionNodes(scene,uids,componentId).flatMap(ownGeometry)) {
      node.updateWorldMatrix(true,true)
      box.expandByObject(node,true)
    }
    if (box.isEmpty()) return
    velocity.setScalar(0)
    flight = framing(camera,box)
  }
  function cancel() {
    flight = undefined
  }
  function release() {
    press = undefined
    keys.clear()
    velocity.setScalar(0)
    cancel()
  }
  function down(event:KeyboardEvent) {
    if (typing(event.target) || typing(document.activeElement) || event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key.toLowerCase()
    if (key==='home' && state.current.world.terrain) {
      event.preventDefault()
      overview()
    } else if (key === 'f' && !event.repeat) frame()
    else if (['w','a','s','d','q','e','shift'].includes(key)) {
      if (key !== 'shift') cancel()
      keys.add(key)
      invalidate()
    }
  }
  function up(event:KeyboardEvent) {
    keys.delete(event.key.toLowerCase())
  }
  function start(event:PointerEvent) {
    cancel()
    if (!event.isPrimary) {
      press = undefined
      return
    }
    if (typing(document.activeElement)) (document.activeElement as HTMLElement).blur()
    press = { x:event.clientX,y:event.clientY,id:event.pointerId,button:event.button,moved:false,toggle:event.ctrlKey || event.metaKey }
  }
  function drag(event:PointerEvent) {
    if (!press || press.id !== event.pointerId) return
    const dx = event.clientX-press.x
    const dy = event.clientY-press.y
    if (Math.hypot(dx,dy) >= 4) press.moved = true
    if (press.button !== 2) return
    const rotation = new Euler().setFromQuaternion(camera.quaternion,'YXZ')
    rotation.y -= dx*.004
    rotation.x = MathUtils.clamp(rotation.x-dy*.004,-Math.PI/2+.001,Math.PI/2-.001)
    rotation.z = 0
    const distance = orbit.getDistance()
    camera.quaternion.setFromEuler(rotation)
    orbit.target.copy(camera.position).addScaledVector(camera.getWorldDirection(new Vector3()),distance)
    orbit.update()
    press.x = event.clientX
    press.y = event.clientY
  }
  function end(event:PointerEvent) {
    const start = press
    press = undefined
    if (!start || start.id !== event.pointerId || start.button !== 0 || start.moved ||
        Math.hypot(event.clientX-start.x,event.clientY-start.y) >= 4) return
    const r = canvas.getBoundingClientRect()
    camera.updateMatrixWorld()
    scene.updateMatrixWorld()
    ray.setFromCamera(new Vector2(2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height),camera)
    ray.near = camera.near
    ray.far = camera.far
    const hit = pick(ray,scene)
    const props = state.current
    const toggle = start.toggle || event.ctrlKey || event.metaKey
    if (toggle && !hit) return
    const exact = toggle && event.shiftKey && !!hit?.componentId
    if (toggle && !exact && !event.altKey && hit) props.select({uid:hit.uid},true)
    else props.select(hit && choose(props.world,hit,props,exact,event.altKey))
  }
  function tick(delta:number) {
    const dt = Math.min(delta,.1)
    if (geography) {
      camera.near = MathUtils.clamp(orbit.getDistance()*.0005,.035,4)
      camera.updateProjectionMatrix()
    }
    if (flight) {
      const blend = 1-Math.exp(-12*dt)
      camera.position.lerp(flight.position,blend)
      orbit.target.lerp(flight.target,blend)
      if (camera.position.distanceTo(flight.position)+orbit.target.distanceTo(flight.target)<.0001) {
        camera.position.copy(flight.position)
        orbit.target.copy(flight.target)
        flight = undefined
      }
    } else {
      const speed = MathUtils.clamp(orbit.getDistance()*.8,geography ? .35 : sceneSize*.012,sceneSize*.65)
      const desired = movement(camera,keys,speed)
      velocity.lerp(desired,1-Math.exp(-16*dt))
      if (velocity.lengthSq()<1e-12) return
      camera.position.addScaledVector(velocity,dt)
      orbit.target.addScaledVector(velocity,dt)
    }
    orbit.update()
    if (flight || velocity.lengthSq()>1e-12) invalidate()
  }
  const controller = new AbortController()
  const options = { signal:controller.signal }
  window.addEventListener('keydown',down,options)
  window.addEventListener('keyup',up,options)
  window.addEventListener('blur',release,options)
  window.addEventListener('focusin',e => { if (typing(e.target)) release() },options)
  canvas.addEventListener('pointerdown',start,options)
  canvas.addEventListener('pointermove',drag,options)
  canvas.addEventListener('pointerup',end,options)
  canvas.addEventListener('pointercancel',release,options)
  canvas.addEventListener('wheel',cancel,options)
  canvas.addEventListener('contextmenu',e => e.preventDefault(),options)
  resize()
  return { tick,frame,resize,dispose() {
    controller.abort()
    orbit.removeEventListener('change',redraw)
    orbit.dispose()
  } }
}

export function Navigation(props:Props) {
  const { camera,gl,scene,invalidate } = useThree()
  const state = useRef(props)
  const driver = useRef<ReturnType<typeof attach>|undefined>(undefined)
  const { frameRef,world,uids,componentId } = props
  useLayoutEffect(() => { state.current = props })
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera)) return
    const input = attach(camera,gl.domElement,scene,state,invalidate)
    driver.current = input
    frameRef.current = input.frame
    return () => {
      input.dispose()
      frameRef.current = undefined
      driver.current = undefined
    }
  },[camera,gl,scene,frameRef,invalidate])
  useLayoutEffect(() => {
    const nodes = selectionNodes(scene,uids,componentId)
    invalidate()
    if (nodes.length) return highlight(...nodes)
  },[scene,world,uids,componentId,invalidate])
  useEffect(() => { driver.current?.resize() },[world])
  useFrame((_,delta) => driver.current?.tick(delta))
  return null
}
