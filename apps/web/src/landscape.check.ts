import { expect, test } from 'vitest'
import { DirectionalLight, InstancedMesh, PerspectiveCamera, Scene } from 'three'
import { execute, makeEntity, sampleTerrain, undo, validate, type Entity, type World } from '@world/core'
import { Batches } from './batches'
import { prepare } from './capture'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { fitSiteShadows } from './siteLighting'
import { save, load } from './storage'
import options from '../../../fixtures/options.json'
import original from '../../../fixtures/terrain.json'
import saved from '../../../fixtures/plan.json'

function flat():World {
  return {version:3,entities:[makeEntity('room','room',null,[])],definitions:[],
    terrain:{size:[1000,1000],name:'Island',base:10,waterLevel:0,relief:0,seed:1,edits:[],regions:[]}}
}
const base = {name:'Haven',center:[0,0],seed:32,buildingCount:16,treeCount:50}
const plan = (overrides:object={},world=flat())=>{
  let n=0
  return execute({world,history:[]},{op:'landscape',options:{...base,...overrides}},()=>String(++n))
}
const tagged = (w:World,tag:string)=>w.entities.filter(e=>e.tags.includes(tag))
const radius = (e:Entity)=>Math.hypot(e.dimensions[0]*e.scale[0],e.dimensions[2]*e.scale[2])/2
function poses(entities:Entity[]) {
  return entities.map(({assetId,position,rotation,scale,color,dimensions})=>({assetId,position,rotation,scale,color,dimensions}))
}

test('seeded lots respond to density and the whole generation undoes in one step',()=>{
  const start = flat()
  const first = plan({},start)
  expect(first.world).toEqual(plan().world)
  expect(first.history).toHaveLength(1)
  expect(undo(first).world).toBe(start)
  expect(start.definitions).toHaveLength(0)
  const extent = (density:number)=>Math.max(...tagged(plan({density,radius:85}).world,'building')
    .map(e=>Math.hypot(e.position[0],e.position[2])))
  expect(extent(.2)).toBeGreaterThan(extent(1))
  expect(poses(tagged(first.world,'vegetation'))).not.toEqual(poses(tagged(plan({seed:4}).world,'vegetation')))
})

test('vegetation-only layout uses shared world assets and undisturbed terrain',()=>{
  const world = plan().world
  let n=0
  const {world:grove} = execute({world,history:[]},{op:'landscape',options:{...base,center:[220,0],buildingCount:0,
      vegetationAssetIds:['village.oak']}},()=> 'grove'+n++)
  expect(grove.definitions).toEqual(world.definitions)
  const trees = tagged(grove,'site:grove0')
  expect(trees).toHaveLength(50)
  expect(trees.every(e=>e.assetId==='village.oak')).toBe(true)
  expect(grove.terrain!.regions.at(-1)!.kind).toBe('region')
  expect(sampleTerrain(grove.terrain!,220,0)).toEqual(sampleTerrain(world.terrain!,220,0))
})

test('invalid, submerged, steep, obstructed and over-budget requests fail without partial edits',()=>{
  const world = flat()
  const live = createLiveWorld(world,'session')
  const initial = live.snapshot()
  for (const changes of [{buildingCount:41},{treeCount:501},{seed:1.3},{density:0},{maxSlope:46},
    {radius:25,buildingCount:40},{reuseUids:['room']},{connections:['unknown']},{center:[499,0]},
    {vegetationAssetIds:['absent']},{buildingCount:0,treeCount:0},{javascript:'invalid'}]) {
    for (const tool of ['preview_landscape','generate_landscape'])
      expect(()=>live.apply(parseOperation(tool,{revision:'session:0',options:{...base,...changes}}))).toThrow()
  }
  expect(live.snapshot()).toBe(initial)
  expect(()=>live.apply(parseOperation('preview_landscape',{revision:'old',options:base}))).toThrow(/Stale/)
  expect(()=>live.apply(parseOperation('generate_landscape',{revision:'session:0',options:base,
    selectionRevision:'session:selection:0'}))).toThrow(/scope/)
  const wet = flat()
  wet.terrain!.regions.push({uid:'wet',kind:'lake',name:'Lake',radius:70,center:[0,0]})
  expect(()=>plan({},wet)).toThrow(/marketplace/)
  const steep = flat()
  steep.terrain!.regions[0]={uid:'hill',kind:'hill',name:'Hill',radius:100,height:80,center:[36,0]}
  expect(()=>plan({maxSlope:5},steep)).toThrow(/marketplace/)
  expect(()=>plan({},plan().world)).toThrow(/disturb/)
})

test('connections link settlements, divert around a lake and reject submerged destinations',()=>{
  const world = flat()
  world.terrain!.regions.push({uid:'port',name:'Port',kind:'region',center:[200,0],radius:20},
    {uid:'lake',name:'Lake',kind:'lake',center:[115,0],radius:26,height:40})
  const result = plan({connections:['port']},world).world
  const road = tagged(result,'road').filter(e=>!e.tags.includes('lane'))
  expect(road.length).toBeGreaterThan(30)
  expect(new Set(road.map(e=>e.tags.find(t=>t.startsWith('route:')))).size).toBe(1)
  expect(road.some(e=>Math.abs(e.position[2])>20)).toBe(true)
  expect(road.every(e=>!sampleTerrain(result.terrain!,e.position[0],e.position[2]).waterDepth)).toBe(true)
  expect(()=>plan({connections:['lake']},world)).toThrow(/dry road/)
  const first = plan({treeCount:0,buildingCount:4}).world
  const options={...base,center:[0,200],connections:[first.terrain!.regions[0].uid]}
  let n=0
  const second=execute({world:first,history:[]},{op:'landscape',options},()=> 'b'+n++).world
  expect(tagged(second,'road').length).toBeGreaterThan(40)
})

test('MCP preview reserves no IDs, selection or undo entries. Group and instance edits stay local',()=>{
  let n=0
  const live=createLiveWorld(flat(),'live',()=>String(++n))
  const call=(tool:string,args:object={})=>live.apply(parseOperation(tool,{revision:live.revision(),...args}))
  const snap=live.snapshot()
  live.select(['room'])
  const result=call('preview_landscape',{options:base})
  if (!('placements' in result)) throw Error('Expected preview')
  expect(live.snapshot()).toBe(snap)
  expect(live.selection()).toEqual(['room'])
  expect(n).toBe(0)
  expect(call('generate_landscape',{options:base})).toMatchObject({createdRegions:[{uid:'1'}]})
  const generated=live.snapshot().world
  expect(poses(tagged(generated,'site:1'))).toEqual(poses(result.placements))
  const group=live.apply(parseOperation('query_entities',{tag:'vegetation'}))
  if (!('entities' in group)) throw Error('Missing group')
  call('update_entities',{uids:group.entities.map(e=>e.uid),changes:{color:'#987abc'}})
  expect(tagged(live.snapshot().world,'vegetation').every(e=>e.color==='#987abc')).toBe(true)
  const [a,b]=tagged(generated,'building').filter(e=>e.assetId==='village.croft')
  call('update_instance_component',{uid:a.uid,componentId:'door',changes:{color:'#aabbcc'}})
  const edited=live.snapshot().world
  expect(edited.entities.find(e=>e.uid===a.uid)?.componentOverrides).toHaveLength(1)
  expect(edited.entities.find(e=>e.uid===b.uid)).toEqual(b)
  let data=''
  save(edited,{setItem:(_,value)=>{data=value}})
  expect(load({getItem:()=>data})).toEqual(edited)
  call('undo')
  call('undo')
  expect(live.snapshot().world).toBe(generated)
  call('undo')
  expect(live.snapshot().world).toBe(snap.world)
})

test('portable test settlement matches its recipe and preserves the original smithy subtree, clearances and instancing',()=>{
  const world=validate(saved)
  const start=validate(original)
  const site=world.terrain!.regions.at(-1)!
  const rebuilt=execute({world:start,history:[]},{op:'landscape',options}).world
  // Browser and Node trigonometry can differ in the last few bits.
  const rounded = (w:World)=>JSON.stringify(poses(w.entities),(_,v)=>typeof v==='number' ? v.toFixed(8) : v)
  expect(rounded(world)).toBe(rounded(rebuilt))
  expect(world.definitions).toEqual(rebuilt.definitions)
  expect(tagged(world,'building')).toHaveLength(17)
  expect(tagged(world,'vegetation')).toHaveLength(110)
  expect(tagged(world,'market')).toHaveLength(1)
  expect(tagged(world,'path')).toHaveLength(17)
  expect(tagged(world,'lane')).toHaveLength(4)
  expect(tagged(world,'building')[0].uid).toBe(start.entities[1].uid)
  for (const e of start.entities.slice(2)) expect(world.entities.find(item=>item.uid===e.uid)).toEqual(e)
  const plots=tagged(world,'site:'+site.uid).filter(e=>e.assetId)
  let margin=Infinity
  for (const [i,e] of plots.entries()) {
    const [x,y,z]=e.position
    const sample=sampleTerrain(world.terrain!,x,z)
    expect(sample.waterDepth).toBe(0)
    expect(sample.elevation).toBeCloseTo(y,8)
    for (const other of plots.slice(i+1)) margin=Math.min(margin,
      Math.hypot(other.position[0]-x,other.position[2]-z)-radius(e)-radius(other))
  }
  expect(margin).toBeGreaterThan(.19)
  const sun=new DirectionalLight()
  fitSiteShadows(sun,world)
  expect(sun.target.position.x).toBe(site.center[0])
  const batches=new Batches(new Scene())
  batches.sync(world)
  expect(batches.root.children.some(m=>m instanceof InstancedMesh && m.count>20)).toBe(true)
  batches.dispose()
})

test('temporary rendered preview leaves the live scene, shadow target and camera alone',()=>{
  const world=flat()
  const proposal=plan({},world).world
  const scene=new Scene()
  const sun=new DirectionalLight()
  scene.add(sun)
  const live=new Batches(scene)
  live.sync(world)
  const camera=new PerspectiveCamera()
  const release:(()=>void)[]=[]
  try {
    const {scene:copy,metadata}=prepare({world,scene,camera},{tool:'capture_view',view:'top',
      regionUid:proposal.terrain!.regions.at(-1)!.uid},[],release,proposal)
    expect(copy.children.some(child=>child instanceof InstancedMesh)).toBe(true)
    expect(metadata.entityUids).toHaveLength(proposal.entities.length)
    expect(scene.children).toEqual([sun,live.root])
    expect(live.root.children).toHaveLength(0)
    expect(sun.shadow.camera.right).toBe(5)
    expect(camera.position.length()).toBe(0)
  } finally {
    release.forEach(dispose=>dispose())
    live.dispose()
    sun.dispose()
  }
})
