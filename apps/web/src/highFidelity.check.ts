import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { DirectionalLight, InstancedMesh, MeshStandardMaterial, Raycaster, Scene, SRGBColorSpace, Vector3 } from 'three'
import {
  checkDefinitions, decodeBytes, encodeBytes, execute, inspectResources, makeEntity, packMesh, unpackMesh,
  validate, type Resource, type World
} from '@world/core'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { Batches } from './batches'
import { geometryFor } from './geometry'
import { pick } from './picking'
import { addLighting } from './cinema'
import { Surfaces } from './surfaces'
import { save, load } from './storage'

const fixture=(name:string)=>readFileSync(new URL('../../../fixtures/'+name,import.meta.url))
const empty=():World=>({version:3,definitions:[],entities:[makeEntity('root','room',null,[])]})
const triangle={positions:[0,0,0,1,0,0,0,1,0],indices:[0,1,2],uv:[0,0,1,0,0,1]}
const red:Resource={id:'red',type:'rgba',width:1,height:1,data:encodeBytes(new Uint8Array([255,0,0,255]))}

function fixtureLive() {
  let n=0
  const live=createLiveWorld(empty(),'test',()=> 'unique-'+n++)
  const write=(tool:string,args:object={})=>live.apply(parseOperation(tool,{revision:live.revision(),...args}))
  return {live,write}
}

test('GLB and embedded glTF import as selectable primitives with shared storage and one undo each',async()=>{
  const {live,write}=fixtureLive()
  const start=live.snapshot()
  const request={assetId:'lamp',name:'Light',parent:'root',data:fixture('plates.glb').toString('base64')}
  await write('import_model',request)
  const first=live.snapshot()
  expect(first.history).toHaveLength(1)
  expect(first.world.resources).toHaveLength(4)
  const owner=first.world.entities[1]
  const pieces=first.world.definitions[0].components
  expect(new Set(pieces.map(p=>p.id)).size).toBe(4)
  const scene=new Scene()
  const layer=new Batches(scene)
  layer.sync(first.world)
  scene.updateMatrixWorld()
  const target=pick(new Raycaster(new Vector3(0,.2,2),new Vector3(0,0,-1)),scene)
  expect(target).toEqual({uid:owner.uid,componentId:pieces[1].id})
  live.select([owner.uid],pieces[1].id)
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({selectedComponent:{componentId:pieces[1].id}})
  await write('import_model',{...request,assetId:'second',data:fixture('plates.gltf').toString('base64'),position:[1,0,0]})
  const second=live.snapshot()
  expect(second.world.resources).toHaveLength(4)
  expect(second.world.definitions).toHaveLength(2)
  layer.sync(second.world)
  expect(layer.root.children.every(m=>m instanceof InstancedMesh && m.count===2)).toBe(true)
  write('undo')
  expect(live.snapshot().world).toBe(first.world)
  write('undo')
  expect(live.snapshot().world).toBe(start.world)
  layer.dispose()
})

test('file boundaries, external URLs, invalid accessors, graphs and stale imports reject atomically',async()=>{
  const {live,write}=fixtureLive()
  const before=live.snapshot()
  const gltf=JSON.parse(fixture('plates.gltf').toString())
  const asData=(value:object)=>Buffer.from(JSON.stringify(value)).toString('base64')
  const model={name:'A',assetId:'a'}
  for (const data of [fixture('plates.glb').subarray(0,31).toString('base64'),
    ...[{buffers:[{uri:'https://example.invalid',byteLength:4}]},{nodes:[{children:[0]}]},
      {images:[{uri:'file:///image.png'}]},{extensionsRequired:['KHR_draco_mesh_compression']},
      {accessors:[{...gltf.accessors[0],count:300001}]},
      {bufferViews:[{...gltf.bufferViews[0],byteOffset:9999999}]},
      {nodes:[{mesh:0,scale:[0,1,1]}]},{animations:[{}]}].map(changes=>asData({...gltf,...changes}))]) {
    await expect(write('import_model',{...model,data})).rejects.toThrow()
    expect(live.snapshot()).toBe(before)
  }
  await expect(write('import_texture',{data:Buffer.from('<svg/>').toString('base64')})).rejects.toThrow()
  const pending=write('import_model',{...model,data:asData(gltf)})
  write('set_environment',{environment:{exposure:.5}})
  await expect(pending).rejects.toThrow(/Stale/)
  expect(live.snapshot().world.definitions).toHaveLength(0)
})

test('explicit mesh validation, packed representation, live budgets and dangling references',()=>{
  expect(unpackMesh(packMesh(triangle))).toEqual(triangle)
  const {live,write}=fixtureLive()
  const def={id:'art',name:'Art',dimensions:[1,1,1],materials:[{id:'a',type:'plain',color:'#ffffff',maps:{color:'red'}}]}
  const add=(geometry:object)=>write('define_asset',{definition:{...def,components:[{id:'face',geometry,material:'a'}]}})
  expect(()=>add({type:'mesh',...triangle})).toThrow(/texture/)
  write('add_resources',{resources:[red]})
  expect(()=>write('add_resources',{resources:[{...red,id:'other'}]})).toThrow(/Duplicate/)
  expect(()=>write('set_resource_budgets',{budgets:{resourceBytes:3}})).toThrow(/budget/)
  const before=live.snapshot()
  for (const invalid of [{type:'mesh',...triangle,indices:[1,2,3]},{type:'mesh',...triangle,indices:[1,1,0]},
    {type:'mesh',...triangle,uv:[0,0]},{type:'mesh',...triangle,normals:Array(9).fill(0)},
    {type:'meshRef',resourceId:'red'},{type:'relief',columns:4,rows:2,heights:[1,2,3,4]},
    {type:'sweep',path:[[0,0,0],[1,0,0]],profile:[[0,0],[1,1],[2,2]],steps:1}])
    expect(()=>add(invalid)).toThrow()
  expect(live.snapshot()).toBe(before)
  add({type:'mesh',...triangle})
  expect(()=>write('remove_resource',{resourceId:'red'})).toThrow(/texture/)
  write('set_resource_budgets',{budgets:{triangles:1,texturePixels:1}})
  expect(()=>write('update_component',{assetId:'art',componentId:'face',changes:{geometry:{type:'box'}}})).toThrow(/budget/)
  expect(()=>write('add_resources',{resources:[{...red,id:'new',data:'AQIDBA=='}]})).toThrow(/budget/)
  expect(()=>decodeBytes('A!==')).toThrow()
  expect(()=>inspectResources([{type:'triangles',id:'short',data:'AQIDBA=='}])).toThrow()
})

test('surface colour spaces, transformed UVs and the final resident reference control lifetime',()=>{
  const pool=new Surfaces()
  const material=new MeshStandardMaterial(pool.finish({id:'m',type:'plain',color:'#ffffff',
    maps:{color:'red',normal:'red',emissive:'red',metallic:'red',roughness:'red',occlusion:'red'},
    textureScale:[2,3],orientation:.21,offset:[.2,.45],opacity:.5},[red]))
  expect(material.map!.colorSpace).toBe(SRGBColorSpace)
  expect(material.normalMap!.colorSpace).not.toBe(SRGBColorSpace)
  expect(material.normalMap).toBe(material.metalnessMap)
  expect(material.emissiveMap).toBe(material.map)
  expect(material.map!.offset.toArray()).toEqual([.2,.45])
  expect(material.map!.repeat.toArray()).toEqual([2,3])
  expect(material.map!.rotation).toBe(.21)
  expect(material.transparent).toBe(true)
  const disposed=vi.fn()
  material.map!.addEventListener('dispose',disposed)
  pool.sweep([material])
  expect(disposed).not.toHaveBeenCalled()
  pool.sweep()
  expect(disposed).toHaveBeenCalledOnce()
  material.dispose()
})

test('cinematic options are closed data, bounded and disposable',()=>{
  const {live,write}=fixtureLive()
  const light={type:'spot',id:'key',color:'#fffaaa',intensity:4,position:[0,2,0],target:[1,0,0],distance:5,angle:.7}
  for (const environment of [{shader:'void main(){}'},{occlusion:{intensity:1,radius:1,samples:999}},
    {lights:[light,light]},{lights:[{...light,target:light.position}]},{resolutionScale:3},
    {lights:Array.from({length:9},(_,i)=>({...light,id:String(i),shadow:true}))}])
    expect(()=>write('set_environment',{environment})).toThrow()
  write('set_environment',{environment:{lights:[light,{id:'fill',type:'directional',position:[1,2,3],target:[0,0,0],color:'#fffaaa',intensity:1}],fog:{density:.05,color:'#112233'}}})
  const scene=new Scene()
  const release=addLighting(scene,live.snapshot().world.environment!)
  expect(scene.children[1]).toBeInstanceOf(DirectionalLight)
  expect(scene.fog).toBeTruthy()
  release()
  expect(scene.children).toHaveLength(0)
  expect(scene.fog).toBeNull()
})

test('portable gallery survives clean validation, history and storage with real geometric detail',()=>{
  const w=validate(JSON.parse(fixture('tiles.json').toString()))
  const summary=checkDefinitions(w.definitions,w.entities,w.resources,w.budgets)
  expect(summary.texturePixels).toBe(256)
  expect(w.resources).toHaveLength(8)
  for (const part of w.definitions.flatMap(d=>d.components)) if (part.geometry) {
    const g=geometryFor(part.geometry,w.resources)
    expect(g.attributes.uv.count).toBe(g.attributes.position.count)
    expect(g.attributes.normal.array.every(Number.isFinite)).toBe(true)
    g.dispose()
  }
  const owner=w.entities[2]
  const componentId=w.definitions.find(d=>d.id===owner.assetId)!.components[1].id
  const next=execute({world:w,history:[]},{op:'instance_component',uid:owner.uid,componentId,changes:{surface:{emissive:'#abcdef'}}})
  expect(next.world.entities[3]).toBe(w.entities[3])
  let text=''
  save(next.world,{setItem:(_,v)=>{text=v}})
  expect(load({getItem:()=>text})).toEqual(next.world)
  expect(next.history[0]).toBe(w)
})

test('mesh inspection is paged and the last instance releases GPU buffers without losing portable bytes',async()=>{
  const {live,write}=fixtureLive()
  await write('import_model',{name:'Lamp',assetId:'lamp',data:fixture('plates.glb').toString('base64')})
  const scene=new Scene()
  const layer=new Batches(scene)
  const library=live.snapshot().world
  layer.sync(library)
  expect(layer.root.children).toHaveLength(0)
  const resourceId=library.resources![0].id
  const page=live.apply(parseOperation('inspect_mesh',{resourceId,firstVertex:1,count:2}))
  expect(page).toMatchObject({firstVertex:1,firstTriangle:0})
  if (!('positions' in page)) throw Error('Missing mesh')
  expect(page.positions).toHaveLength(6)
  expect(page.indices).toHaveLength(6)
  expect(()=>parseOperation('inspect_mesh',{resourceId,count:5000})).toThrow()
  write('instantiate_asset',{parent:'root',assetId:'lamp'})
  layer.sync(live.snapshot().world)
  const disposed=vi.fn()
  for (const mesh of layer.root.children) if (mesh instanceof InstancedMesh) mesh.geometry.addEventListener('dispose',disposed)
  write('undo')
  layer.sync(live.snapshot().world)
  expect(disposed).toHaveBeenCalledTimes(4)
  expect(live.snapshot().world.resources).toBe(library.resources)
  layer.dispose()
})

test('expired binary operations do not publish late edits',async()=>{
  const {live}=fixtureLive()
  const pending=live.apply(parseOperation('import_model',{name:'Test',assetId:'test',revision:live.revision(),
    data:fixture('plates.glb').toString('base64')}),undefined,0)
  await expect(pending).rejects.toThrow(/timed out/)
  expect(live.snapshot().history).toHaveLength(0)
})
