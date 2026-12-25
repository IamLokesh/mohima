import { test, expect, vi } from 'vitest'
import { Color, InstancedMesh, PerspectiveCamera, Raycaster, Scene, Vector3 } from 'three'
import { construct, execute, undo, validate, type Definition, type World } from '@world/core'
import raw from '../../../fixtures/assembly.json'
import { Batches } from './batches'
import { prepare } from './capture'
import { createLiveWorld } from './live'
import { parentOf, pick, selectedNode, highlight } from './picking'
import { load, save } from './storage'

const core:Definition = {
  id:'core',name:'Core',dimensions:[1,1,1],
  materials:[{id:'metal',type:'metal',color:'#112233'}],
  components:[{id:'piece',geometry:{type:'box'},material:'metal'}]
}
const pair:Definition = {
  ...core,id:'pair',materials:[{...core.materials[0],color:'#000000'}],
  components:[{id:'left',assetId:'core'},{id:'right',assetId:'core',position:[2,0,0]}]
}
function setup() {
  let n = 0
  const id = () => String(++n)
  const room = construct(id).entities[0]
  const world = validate({version:3,entities:[room],definitions:[pair,core]})
  const place = {op:'instantiate',assetId:'pair',parent:room.uid}
  return execute({world,history:[]},[place,{...place,position:[4,0,0]}],id)
}

function color(mesh:InstancedMesh,index:number) {
  const value = new Color()
  mesh.getColorAt(index,value)
  return value.getHexString()
}

test('nested definitions resolve local materials, retain paths and survive storage, undo and slot swaps', () => {
  const session = setup()
  const {world} = session
  const layer = new Batches(new Scene())
  const scene = layer.root.parent!
  layer.sync(world)
  const mesh = layer.root.children[0] as InstancedMesh
  expect(mesh.count).toBe(4)
  expect(color(mesh,1)).toBe('112233')
  const ray = new Raycaster(new Vector3(6,0,4),new Vector3(0,0,-1))
  const target = {uid:'10',componentId:'right/piece'}
  const remove = highlight(selectedNode(scene,{selected:'10',componentId:'right'})!)
  expect(pick(ray,scene)).toEqual(target)
  expect(parentOf(world,target)).toEqual({uid:'10',componentId:'right'})
  remove()
  const live = createLiveWorld(world,'test')
  live.select(['10'],target.componentId)
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({selectedComponent:{path:['right','right/piece']}})
  const changed = execute(session,{op:'instance_component',...target,changes:{color:'#ff2222'}})
  let text = ''
  save(changed.world,{setItem:(_,v) => { text = v }})
  expect(load({getItem:() => text})).toEqual(changed.world)
  layer.sync(changed.world)
  expect(layer.root.children[0]).toBe(mesh)
  expect([0,1,2,3].map(i => color(mesh,i))).toEqual(['112233','112233','112233','ff2222'])
  layer.sync(undo(changed).world)
  expect(color(mesh,3)).toBe('112233')
  layer.sync(execute(changed,{op:'delete',uid:'9'}).world)
  expect(pick(ray,scene)).toEqual(target)
  expect(mesh.count).toBe(2)
  const released = vi.fn()
  mesh.addEventListener('dispose',released)
  mesh.geometry.addEventListener('dispose',released)
  if (!Array.isArray(mesh.material)) mesh.material.addEventListener('dispose',released)
  layer.dispose()
  expect(released).toHaveBeenCalledTimes(3)
})

test('reject missing, cyclic, ambiguous, oversized and executable references before commit', () => {
  const session = setup()
  const change = (components:unknown[]) => execute(session,{op:'replace',assetId:'core',definition:{...core,components}})
  expect(() => change([{id:'p',assetId:'pair'}])).toThrow(/cycle/)
  expect(() => change([{id:'p',assetId:'missing'}])).toThrow(/Unknown/)
  expect(() => change([{id:'p',assetId:'core',script:'foo'}])).toThrow()
  expect(() => change([{...core.components[0],assetId:'pair'}])).toThrow()
  expect(() => execute(session,{op:'replace',assetId:'pair',definition:{
    ...pair,components:[...pair.components,{id:'left/piece'}]
  }})).toThrow(/Duplicate/)
  const many = Array.from({length:100},(_,i) => ({id:String(i),assetId:'core'}))
  expect(() => validate({...session.world,definitions:[core,{...pair,components:many},
    {...pair,id:'large',components:many.map(p => ({...p,assetId:'pair'}))}]})).toThrow(/budget/)
  expect(session.world.definitions).toEqual([pair,core])
})

test('moving a parent updates only dependent transforms and spatial queries follow revisions', () => {
  const session = setup()
  const layer = new Batches(new Scene())
  const moved = execute(session,{op:'update',uids:['10'],changes:{parent:'9'}})
  layer.sync(moved.world)
  const first = layer.root.children[0] as InstancedMesh
  const after = execute(moved,{op:'update',uids:['9'],changes:{position:[30,0,0]}})
  layer.sync(after.world)
  expect(layer.root.children[0]).not.toBe(first)
  expect(pick(new Raycaster(new Vector3(36,0,3),new Vector3(0,0,-1)),layer.root)).toEqual({uid:'10',componentId:'right/piece'})
  const live = createLiveWorld(after.world,'test')
  expect(live.apply({tool:'query_entities',near:[34,0,0],radius:1})).toMatchObject({entities:[{uid:'10'}]})
  layer.dispose()
})

test('Blacksmith component isolation uses one building and leaves the other horn unchanged', () => {
  const source = validate(raw)
  let n = 0
  const copies = execute({world:source,history:[]},{op:'duplicate',uid:source.entities[1].uid,position:[5,0,0]},() => 'copy'+ ++n)
  const horns = copies.world.entities.filter(e => e.assetId === 'forge.anvil')
  expect(horns).toHaveLength(2)
  const scene = new Scene()
  const layer = new Batches(scene)
  const camera = new PerspectiveCamera()
  const inspect = (world:World) => horns.map(e => {
    const release:(()=>void)[] = []
    const shot = prepare({scene,camera,world},{tool:'capture_view',uids:[e.uid],componentIds:['horn'],isolate:true},[],release)
    expect(shot.metadata.entityUids).toEqual([e.uid])
    expect(shot.scene.children).toHaveLength(1)
    const mesh = shot.scene.children[0] as InstancedMesh
    expect(mesh.count).toBe(1)
    const result = color(mesh,0)
    release.forEach(fn => fn())
    return result
  })
  layer.sync(copies.world)
  const before = inspect(copies.world)
  const original = [...layer.root.children]
  const changed = execute(copies,{op:'instance_component',uid:horns[0].uid,componentId:'horn',changes:{color:'#ff0088'}})
  layer.sync(changed.world)
  expect(layer.root.children.every((mesh,i) => mesh === original[i])).toBe(true)
  expect(inspect(changed.world)).toEqual(['ff0088',before[1]])
  layer.dispose()
})

test('large group edits remain one operation, with validated expanded node limits', () => {
  const base = setup().world
  const [room,instance] = base.entities
  const entities = Array.from({length:540},(_,i) => ({...instance,uid:'tower-'+i}))
  const world = validate({...base,entities:[room,...entities]})
  const live = createLiveWorld(world,'many')
  const uids = entities.map(e => e.uid)
  live.select(uids)
  const context = live.apply({tool:'get_editor_context'})
  if (!('selectionRevision' in context)) throw Error('Missing selection revision')
  live.apply({tool:'execute_batch',revision:live.revision(),selectionRevision:context.selectionRevision,
    commands:[{op:'update',uids,changes:{color:'#ff0011'}}]})
  expect(live.snapshot().world.entities.slice(1).every(e => e.color === '#ff0011')).toBe(true)
  expect(live.snapshot().history).toHaveLength(1)
  const dense = {...core,components:Array.from({length:100},(_,i) => ({...core.components[0],id:String(i)}))}
  const triple = {...pair,components:[...pair.components,{id:'extra',assetId:'core'}]}
  expect(() => validate({...world,definitions:[dense,triple]})).toThrow(/Scene geometry budget/)
})
