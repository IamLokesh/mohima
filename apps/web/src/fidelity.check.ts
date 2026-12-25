import { expect, test, vi } from 'vitest'
import { InstancedMesh, MeshStandardMaterial, Raycaster, Scene, Vector3 } from 'three'
import { construct, execute, validate, type Definition, type Surface } from '@world/core'
import before from '../../../fixtures/assembly.json'
import after from '../../../fixtures/finish.json'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { geometryFor } from './geometry'
import { Surfaces } from './surfaces'
import { Batches } from './batches'
import { pick } from './picking'
import { save, load } from './storage'

const wood:Surface = {id:'oak',type:'wood',color:'#aa8855',seed:14,textureScale:[2,3],orientation:.35,
  normalStrength:.4,bumpStrength:.3,variation:.2,weathering:.6,imperfections:.5}
const asset:Definition = {
  id:'door',name:'Door',dimensions:[1,1,1],materials:[wood],
  components:[{id:'panel',material:'oak',geometry:{type:'box',bevel:.05,edge:'chamfer'}}]
}

function setup() {
  let n = 0
  const id = () => String(++n)
  const room = construct(id).entities[0]
  const place = {op:'instantiate',assetId:'door',parent:room.uid}
  const {world} = execute({world:{version:3,entities:[room],definitions:[asset]},history:[]},
    [place,{...place,position:[2,0,0]}],id)
  const live = createLiveWorld(world,'fidelity')
  const write = (name:string,args:object) => live.apply(parseOperation(name,{...args,revision:live.revision()}))
  return {world,live,write}
}

test('procedural maps are deterministic, shared across tints, and released with the final user', () => {
  const pool = new Surfaces()
  const material = new MeshStandardMaterial(pool.finish(wood))
  const map = material.map!
  expect(pool.finish({...wood,roughness:.3,color:'#ff3399'}).map).toBe(map)
  expect(map.rotation).toBe(.35)
  expect(map.repeat.toArray()).toEqual([2,3])
  expect(material.normalMap).toBeTruthy()
  const bytes = (s:Surface) => Buffer.from(pool.finish(s).map!.image.data)
  const original = bytes(wood)
  expect(original.equals(bytes({...wood,seed:123}))).toBe(false)
  const bump = new MeshStandardMaterial(pool.finish({...wood,normalStrength:0}))
  expect(bump.bumpMap).toBeTruthy()
  const released = vi.fn()
  map.addEventListener('dispose',released)
  material.normalMap!.addEventListener('dispose',released)
  pool.sweep([material])
  expect(released).not.toHaveBeenCalled()
  pool.sweep()
  expect(released).toHaveBeenCalledTimes(2)
  expect(original.equals(bytes(wood))).toBe(true)
  pool.sweep()
  material.dispose()
  bump.dispose()
})

test('MCP lighting and material changes persist and local edits split and rejoin instance batches', () => {
  const {live,write,world} = setup()
  const environment = {sky:'#112244',ground:'#663311',sunIntensity:3,shadows:false,shadowSize:512}
  write('set_environment',{environment})
  write('update_material',{assetId:'door',materialId:'oak',changes:{type:'slate',roughness:.9}})
  const layer = new Batches(new Scene())
  layer.sync(live.snapshot().world)
  const mesh = layer.root.children[0] as InstancedMesh
  expect(mesh.count).toBe(2)
  const target = {uid:'10',componentId:'panel'}
  live.select(['10'],'panel')
  const edit = (surface:object) => write('update_instance_component',{...target,changes:{surface}})
  edit({type:'plaster',seed:231})
  edit({orientation:1})
  layer.sync(live.snapshot().world)
  expect(mesh.count).toBe(1)
  expect(layer.root.children).toHaveLength(2)
  expect(pick(new Raycaster(new Vector3(2,0,2),new Vector3(0,0,-1)),layer.root)).toEqual(target)
  expect(live.snapshot().world.entities[2].componentOverrides?.[0].surface).toEqual({type:'plaster',seed:231,orientation:1})
  expect(live.snapshot().world.entities[1]).toEqual(world.entities[1])
  let text = ''
  save(live.snapshot().world,{setItem:(_,v) => {text=v}})
  expect(load({getItem:()=>text})).toEqual(live.snapshot().world)
  expect(JSON.parse(text).environment).toEqual(environment)
  write('reset_instance_component',target)
  layer.sync(live.snapshot().world)
  expect(layer.root.children).toHaveLength(1)
  expect(mesh.count).toBe(2)
  write('undo',{})
  expect(live.snapshot().world).toEqual(JSON.parse(text))
  layer.dispose()
})

test('reject unsafe input, excessive texture diversity and invalid shadow or geometry parameters atomically', () => {
  const {world,live,write} = setup()
  const snapshot = live.snapshot()
  for (const changes of [{shader:'source'},{seed:-1},{seed:1.5},{normalStrength:9},{textureScale:[1,0]},{orientation:NaN}]) {
    expect(() => write('update_material',{assetId:'door',materialId:'oak',changes})).toThrow()
  }
  for (const environment of [{sunPosition:[0,0,0]},{shadowSize:4096},{sunIntensity:-1},{url:'external'}]) {
    expect(() => write('set_environment',{environment})).toThrow()
  }
  expect(() => write('update_component',{assetId:'door',componentId:'panel',changes:{geometry:{type:'box',bevel:1}}})).toThrow()
  expect(() => validate({...world,entities:[world.entities[0],...Array.from({length:65},(_,i) => ({
    ...world.entities[1],uid:'door'+i,componentOverrides:[{id:'panel',surface:{seed:i}}]
  }))]})).toThrow(/texture budget/)
  expect(live.snapshot()).toBe(snapshot)
})

test('edge treatments preserve bounds with predictable triangle budgets', () => {
  for (const edge of ['round','chamfer'] as const) {
    const g = geometryFor({type:'box',edge,bevel:.07})
    g.computeBoundingBox()
    expect(g.boundingBox!.getSize(new Vector3()).toArray()).toEqual([1,1,1])
    expect(g.attributes.position.count/3).toBe(edge === 'round' ? 108 : 44)
    g.dispose()
  }
  const g = geometryFor({type:'extrude',start:[0,0],segments:[{to:[1,0]},{to:[1,1]},{to:[0,1]}],depth:.4,bevel:.02})
  g.computeBoundingBox()
  expect(g.boundingBox!.min.z).toBeCloseTo(0)
  expect(g.boundingBox!.max.z).toBeCloseTo(.4)
  g.dispose()
})

test('enhanced example loads independently with the original entity and component identities', () => {
  const source = validate(before)
  const updated = validate(after)
  expect(updated.entities).toEqual(source.entities)
  expect(updated.definitions.map(d => [d.id,...d.components.map(c=>c.id)])).toEqual(
    source.definitions.map(d => [d.id,...d.components.map(c=>c.id)]))
})
