import example from '../../../fixtures/terrain.json'
import smithy from '../../../fixtures/finish.json'
import { prepare } from './capture'
import { expect, test, vi } from 'vitest'
import { Mesh, PerspectiveCamera, Scene, Vector3 } from 'three'
import {
  construct, execute, inspectTerrain, localXZ, sampleTerrain, terrainIndex, undo,
  validate, worldXZ, type Terrain
} from '@world/core'
import { TerrainLayer } from './terrain'
import { parseOperation } from './operations'
import { createLiveWorld } from './live'
import { save,load } from './storage'

const terrain = {name:'North',size:[2000,2000],seed:832,base:10,relief:8,waterLevel:0} as const
function fixture() {
  let i=0
  const id=()=>String(++i)
  const room=construct(id)
  const create = {op:'terrain',terrain}
  const hill = {op:'region',region:{name:'Rise',center:[-450,120],kind:'hill',radius:200,height:50}}
  const town = {op:'region',region:{name:'West',center:[120,80],kind:'settlement',yaw:Math.PI/2,radius:50,height:8}}
  const lake = {op:'region',region:{name:'Mere',center:[600,-200],kind:'lake',radius:300,height:15}}
  const session=execute({world:room,history:[]},[create,hill,town,lake],id)
  return {room,session,t:session.world.terrain!,id}
}

test('seeded geography uses indexed features, local axes and one undo per batch',()=>{
  const {room,session,t}=fixture()
  expect(undo(session).world).toBe(room)
  expect(terrainIndex(t).cells).toHaveLength(256)
  expect(terrainIndex(t).cell(-450,120).features.map(r=>r.center)).toEqual([[-450,120]])
  expect(sampleTerrain(t,600,-200).waterDepth).toBe(15)
  expect(worldXZ(t,[5,2],'10')).toEqual([122,75])
  expect(localXZ([120,80],Math.PI/2,[122,75])[1]).toBeCloseTo(2)
  const height=sampleTerrain(t,-450,120).elevation
  expect(sampleTerrain(structuredClone(t),-450,120).elevation).toBe(height)
  expect(sampleTerrain({...t,seed:99},-450,120).elevation).not.toBe(height)
  const next=execute(session,[
    {op:'update_region',uid:'9',changes:{height:85}},
    {op:'brush',regionUid:'10',edit:{center:[5,2],surface:'gravel',radius:5,flatten:14}},
    {op:'place',uid:'2',at:[5,2],regionUid:'10',yaw:0,offset:1}
  ])
  expect(sampleTerrain(next.world.terrain!,-450,120).elevation-height).toBeCloseTo(35)
  expect(sampleTerrain(next.world.terrain!,600,-200)).toEqual(sampleTerrain(t,600,-200))
  expect(next.world.entities[1]).toMatchObject({uid:'2',position:[122,16.55,75],rotation:[0,Math.PI/2,0]})
  expect(next.world.entities[2]).toBe(room.entities[2])
  expect(inspectTerrain(next.world.terrain!,[5,2],'10')).toMatchObject({sample:{surface:'gravel',elevation:14}})
  expect(undo(next).world).toBe(session.world)
})

test('validated MCP region edits, aligned map import, persistence and reset',()=>{
  const {session,id}=fixture()
  const live=createLiveWorld(session.world,'geo',id)
  const edit=(name:string,args:object)=>live.apply(parseOperation(name,{...args,revision:live.revision()}))
  const reference={width:2,height:2,rgba:Buffer.alloc(16,255).toString('base64'),center:[0,0],metresPerPixel:40,yaw:0,opacity:.4}
  edit('set_reference_map',{reference})
  edit('align_reference_map',{changes:{center:[40,60],yaw:Math.PI/2}})
  expect(live.apply(parseOperation('inspect_terrain',{at:[40,20]}))).toMatchObject({sample:{pixel:[2,expect.closeTo(1)]}})
  edit('edit_terrain',{edit:{center:[40,20],radius:10,raise:2,surface:'earth'}})
  const snapshot=live.snapshot()
  let data=''
  save(snapshot.world,{setItem:(_,v)=>{data=v}})
  expect(load({getItem:()=>data})).toEqual(snapshot.world)
  const copy=createLiveWorld(construct(id),'other',id)
  copy.apply(parseOperation('import_world',{world:JSON.parse(data),revision:'other:0'}))
  expect(copy.snapshot().world).toEqual(snapshot.world)
  edit('set_reference_map',{reference:null})
  expect(live.snapshot().world.terrain?.reference).toBeUndefined()
  edit('undo',{})
  expect(live.snapshot().world).toEqual(snapshot.world)
  expect(()=>edit('set_reference_map',{reference:{...reference,rgba:'data:javascript'}})).toThrow()
  expect(()=>edit('set_reference_map',{reference:{...reference,width:3}})).toThrow()
})

test('reject invalid regions, unbounded terrain, stale edits and underwater placement atomically',()=>{
  const {session,t,id}=fixture()
  const live=createLiveWorld(session.world,'world',id)
  const start=live.snapshot()
  for (const command of [
    {op:'place',uid:'2',at:[600,-200]}, {op:'place',uid:'3',at:[10,0]},
    {op:'brush',edit:{center:[1001,0],radius:8,raise:3}},
    {op:'brush',edit:{center:[0,0],radius:0,raise:2}},
    {op:'brush',edit:{center:[0,0],radius:8,raise:2,flatten:2}},
    {op:'update_region',uid:'missing',changes:{name:'x'}},
    {op:'update_region',uid:'9',changes:{uid:'new'}},
    {op:'update',uids:['1'],changes:{position:[1,2,3]}}
  ]) expect(()=>live.apply(parseOperation('execute_batch',{revision:live.revision(),commands:[
    {op:'update_region',uid:'9',changes:{name:'Changed'}},command
  ]}))).toThrow()
  expect(()=>live.apply(parseOperation('update_region',{revision:'old',uid:'9',changes:{height:35}}))).toThrow(/Stale/)
  expect(live.snapshot()).toBe(start)
  for (const fields of [{size:[9000,80]},{seed:1.5},{regions:[...t.regions,t.regions[0]]},
    {edits:Array(40).fill({center:[0,0],radius:2000,raise:1})}])
    expect(()=>validate({...session.world,terrain:{...t,...fields}})).toThrow()
})

test('camera distance changes resolution, matching borders and local invalidation preserve distant buffers',()=>{
  const {t}=fixture()
  const layer=new TerrainLayer()
  const eye=new Vector3(0,3000,0)
  layer.update(t,eye)
  const meshes=()=>layer.root.children.filter((node):node is Mesh=>node instanceof Mesh && node.scale.x===1)
  const far=meshes()[0]
  const count=()=>meshes().reduce((n,m)=>n+m.geometry.attributes.position.count,0)
  const coarse=count()
  eye.set(0,10,0)
  layer.update(t,eye)
  expect(count()).toBeGreaterThan(coarse)
  const {nx}=terrainIndex(t)
  const byX=meshes().filter(m=>m.geometry.boundingBox!.min.z===0).sort((a,b)=>a.geometry.boundingBox!.min.x-b.geometry.boundingBox!.min.x)
  expect(byX).toHaveLength(nx)
  for (let i=1;i<nx;i++) {
    const a=byX[i-1].geometry.attributes.position
    const b=byX[i].geometry.attributes.position
    const n=Math.sqrt(a.count)-1
    const m=Math.sqrt(b.count)-1
    const steps=Math.min(n,m)
    for(let j=0;j<=steps;j++) expect(a.getY(n+j*n/steps*(n+1))).toBeCloseTo(b.getY(j*m/steps*(m+1)))
  }
  const updated:Terrain={...t,edits:[{center:[3,3],radius:15,raise:4}]}
  layer.update(updated,eye)
  expect(meshes()).toContain(far)
  const dispose=vi.fn()
  far.geometry.addEventListener('dispose',dispose)
  layer.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})

test('terrain retains the weathered asset tree and supports region captures without changing the camera',()=>{
  const world=validate(example)
  const old=validate(smithy)
  expect(world.definitions).toEqual(old.definitions)
  expect(world.entities.map(e=>e.uid)).toEqual(old.entities.map(e=>e.uid))
  expect(world.entities.slice(2)).toEqual(old.entities.slice(2))
  const terrain=world.terrain!
  expect(terrain.size).toEqual([2000,2000])
  const hill=terrain.regions.find(r=>r.name==='Copper Hill')!
  expect(sampleTerrain(terrain,...hill.center).elevation).toBeCloseTo(50)
  const camera=new PerspectiveCamera()
  const scene=new Scene()
  const release:(()=>void)[]=[]
  const result=prepare({world,camera,scene},{tool:'capture_view',regionUid:hill.uid,view:'top'},[],release)
  expect(result.metadata.regionUid).toBe(hill.uid)
  expect(result.camera.position.x).toBeCloseTo(hill.center[0])
  expect(scene.children).toHaveLength(0)
  expect(camera.position.toArray()).toEqual([0,0,0])
  release.forEach(f=>f())
  expect(result.scene.children).toHaveLength(0)
  expect(()=>parseOperation('capture_view',{regionUid:hill.uid,uids:['1']})).toThrow()
})

test('geography creation through MCP returns region UIDs and rejects selection-scoped changes',()=>{
  let n=0
  const id=()=>String(++n)
  const live=createLiveWorld(construct(id),'landscape',id)
  const write=(name:string,args:object)=>live.apply(parseOperation(name,{...args,revision:live.revision()}))
  write('create_terrain',{terrain})
  const region={name:'Lookout',kind:'mountain',center:[0,-200],radius:220}
  expect(write('add_region',{region})).toMatchObject({createdRegions:[{uid:'9',...region}]})
  const snapshot=live.snapshot()
  expect(()=>write('create_terrain',{terrain})).toThrow()
  expect(()=>write('update_region',{uid:'9',changes:{height:10},selectionRevision:'landscape:selection:0'})).toThrow(/scope/)
  expect(live.snapshot()).toBe(snapshot)
  write('undo',{})
  expect(live.snapshot().world.terrain?.regions).toEqual([])
  write('undo',{})
  expect(live.snapshot().world.terrain).toBeUndefined()
})
