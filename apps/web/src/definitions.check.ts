import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { construct, execute, undo, validate, type Definition } from '@world/core'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { load, save } from './storage'
import { geometryFor } from './geometry'

const asset:Definition = {
  id:'tower',name:'Tower',dimensions:[1,2,1],
  materials:[{ id:'oak',type:'wood',color:'#875338' }],
  components:[{ id:'root' },{ id:'post',parent:'root',geometry:{ type:'box' },material:'oak' }]
}
function setup() {
  let n = 0
  const id = () => String(++n)
  const world = construct(id)
  const live = createLiveWorld(world,'session',id)
  const write = (tool:string,args:object) => live.apply(parseOperation(tool,{ revision:live.revision(),...args }))
  return { world,live,write }
}

test('define, place twice, inspect, patch shared geometry, edit one instance, save and reload independently', () => {
  const { world,live,write } = setup()
  const place = { op:'instantiate',assetId:'tower',parent:'1' }
  write('execute_batch',{ commands:[{ op:'define',definition:asset },place,{ ...place,position:[3,0,0] }] })
  expect(undo(live.snapshot()).world).toEqual(world)
  const target = { assetId:'tower',componentId:'post' }
  const edit = { ...target,changes:{ scale:[1,2,1] } }
  write('update_component',edit)
  expect(live.apply(parseOperation('get_asset',target))).toMatchObject({ component:{ id:'post',scale:[1,2,1] } })
  expect(() => write('update_component',{ ...edit,revision:'session:1' })).toThrow(/Stale/)
  write('update_entities',{ uids:['9'],changes:{ color:'#000000' } })
  const current = live.snapshot().world
  expect(current.entities.slice(-2).map(e => e.color)).toEqual(['#000000','#ffffff'])
  expect(current.entities.slice(-2).map(e => e.assetId)).toEqual(['tower','tower'])
  let raw = ''
  save(current,{ setItem:(_,value) => { raw=value } })
  const fresh = setup()
  fresh.write('import_world',{ world:load({ getItem:()=>raw }) })
  expect(fresh.live.snapshot().world).toEqual(current)
  expect(undo(fresh.live.snapshot()).world).toEqual(world)
  write('undo',{})
  write('undo',{})
  expect(live.snapshot().world.definitions).toEqual([asset])
})

test('reject unknown fields, invalid paths, references, cycles, excessive complexity and partial edits atomically', () => {
  const { live,write } = setup()
  write('define_asset',{ definition:asset })
  const before = live.snapshot()
  const post = asset.components[1]
  for (const changes of [
    { id:'rename' },{ parent:'post' },{ parent:'missing' },{ material:'missing' },
    { geometry:{ type:'eval',source:'untrusted' } },{ geometry:{ type:'box',shader:'x' } },
    { geometry:{ type:'tube',radius:1,path:[[0,0,0],[0,0,0]] } },
    { geometry:{ type:'lathe',profile:[[-1,1],[1,0]] } },
    { geometry:{ type:'extrude',depth:1,start:[0,0],segments:[{ to:[0,1] }] } },
    { scale:[0,1,1] },{ position:[Infinity,0,0] }
  ]) {
    expect(() => write('execute_batch',{ commands:[
      { op:'instantiate',parent:'1',assetId:asset.id },
      { op:'component',assetId:asset.id,componentId:'post',changes }
    ] })).toThrow()
  }
  for (const definition of [
    asset,{ ...asset,id:'x',components:[post,post] },
    { ...asset,id:'x',materials:[{ ...asset.materials[0],shader:'x' }] },
    { ...asset,id:'x',components:Array.from({ length:129 },(_,i) => ({ id:String(i) })) },
    { ...asset,id:'x',components:Array.from({ length:32 },(_,i) =>
      ({ id:String(i),material:'oak',geometry:{ type:'lathe',profile:Array.from({length:64},(_,j) => [1,j]) } })) }
  ]) expect(() => write('define_asset',{ definition })).toThrow()
  expect(() => write('instantiate_asset',{ assetId:'missing',parent:'1' })).toThrow()
  expect(() => write('replace_asset',{ assetId:'tower',definition:{ ...asset,id:'new' } })).toThrow()
  expect(live.snapshot()).toBe(before)
  expect(live.revision()).toBe('session:1')
})

test('v2 upgrade preserves identity and transforms, all geometry has finite vertices and needs no legacy tags', () => {
  const { world } = setup()
  const legacy = { version:2,entities:[world.entities[0],{
    ...world.entities[1],kind:'chair',tags:['dragon-throne'],rotation:[0,1,0]
  }] }
  const migrated = validate(legacy)
  expect(migrated.entities[1]).toMatchObject({ uid:'2',kind:'custom',tags:[],rotation:[0,1,0] })
  expect(legacy.entities[1].kind).toBe('chair')
  expect(validate(JSON.parse(JSON.stringify(migrated)))).toEqual(migrated)
  expect(() => validate({ ...migrated,definitions:[] })).toThrow()
  for (const part of migrated.definitions[0].components) {
    if (!part.geometry) continue
    const geometry = geometryFor(part.geometry)
    expect(geometry.attributes.position.count).toBeGreaterThan(0)
    expect(geometry.attributes.position.array.every(Number.isFinite)).toBe(true)
    geometry.dispose()
  }
  const session = { world:migrated,history:[] }
  expect(() => execute(session,{ op:'create',kind:'custom',parent:'1' })).toThrow()
})

test('portable example retains the seat and secondary component after a clean load', async () => {
  const raw = await readFile(new URL('../../../fixtures/load.json',import.meta.url),'utf8')
  const world = load({ getItem:()=>raw })!
  expect(world).toEqual(JSON.parse(raw))
  expect(world.entities.find(e => e.uid === 'seat-uid')).toMatchObject({
    kind:'custom',assetId:'twin-dragons',position:[2.98,0,2.08],rotation:[0,.15079632679489663,0]
  })
  const fresh = createLiveWorld(world,'clean')
  expect(fresh.apply(parseOperation('get_asset',{ assetId:'moonwatch',componentId:'star' }))).toMatchObject({
    component:{ scale:[.33,.48,.33],rotation:[0,.4,0] }
  })
})

test('definition replacement updates materials atomically and instance budgets include duplicates', () => {
  const { live,write } = setup()
  write('define_asset',{ definition:asset })
  const revised = { ...asset,materials:[{ ...asset.materials[0],type:'stone' }] }
  write('replace_asset',{ assetId:asset.id,definition:revised })
  expect(live.snapshot().world.definitions).toEqual([revised])
  write('undo',{})
  expect(live.snapshot().world.definitions).toEqual([asset])
  const heavy = { ...asset, components:Array.from({ length:128 },(_,i) =>
    ({ id:String(i),geometry:{ type:'sphere' },material:'oak' })) }
  write('replace_asset',{ assetId:asset.id,definition:heavy })
  write('instantiate_asset',{ assetId:asset.id,parent:'1' })
  write('execute_batch',{ commands:Array.from({length:31},() =>
    ({ op:'instantiate',assetId:asset.id,parent:'9' })) })
  const before = live.snapshot()
  expect(() => write('execute_batch',{ commands:Array.from({length:10},() => ({ op:'duplicate',uid:'9' })) }))
    .toThrow(/geometry budget/)
  expect(live.snapshot()).toBe(before)
})
