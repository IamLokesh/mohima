import { expect, test, vi } from 'vitest'
import { assets, construct, validate } from '@world/core'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { load, save } from './storage'

function setup() {
  let n = 0
  const id = () => String(++n)
  const live = createLiveWorld(construct(id),'test',id)
  const write = (tool:string, args:object) =>
    live.apply(parseOperation(tool,{ ...args,revision:live.revision() }))
  const query = (args:object) => {
    const result = live.apply(parseOperation('query_entities',args))
    if (!('entities' in result)) throw Error('Missing results')
    return result.entities
  }
  return { live,write,query }
}

test('construct dining scene, undo contextual deletion and reload', () => {
  const { live,write,query } = setup()
  write('create_entity',{ parent:'1',kind:'chair',name:'Seat',tags:['dining'],position:[0,0,-1.8] })
  const [chair] = query({ name:'Seat',tag:'dining',parent:'1',near:[0,0,-2],radius:.3 })
  expect(chair.material).toBe('wood')
  const listener = vi.fn()
  live.subscribe(listener)
  write('execute_batch',{ commands:[[0,1.8,Math.PI],[2.5,0,-Math.PI/2],[-2.5,0,Math.PI/2]]
    .map(([x,z,r]) => ({ op:'duplicate',uid:chair.uid,position:[x,0,z],rotation:[0,r,0] })) })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(live.snapshot().history).toHaveLength(2)
  const uids = query({ kind:'chair' }).map(e => e.uid)
  expect(new Set(uids).size).toBe(4)
  write('update_entities',{ uids,changes:{ material:'dark_wood' } })
  expect(query({ tag:'dining' }).every(e => e.color === '#492c20')).toBe(true)
  write('create_entity',{ parent:'2',kind:'candle',position:[1.3,0,0] })
  expect(query({ kind:'candle',ancestor:'1' })[0].worldBounds.min[1])
    .toBe(query({ kind:'table' })[0].worldBounds.max[1])
  const saved = live.snapshot().world
  live.select([chair.uid])
  const context = live.apply({ tool:'get_editor_context' })
  if (!('selectionRevision' in context)) throw Error('Missing selection')
  write('delete_entity',{ uid:chair.uid,selectionRevision:context.selectionRevision })
  expect(live.selection()).toEqual([])
  expect(query({ kind:'chair' })).toHaveLength(3)
  write('undo',{})
  let raw = ''
  save(live.snapshot().world,{ setItem:(_,data) => { raw = data } })
  live.restore(load({ getItem:() => raw }))
  expect(live.snapshot()).toEqual({ world:saved,history:[] })
})

test('reject invalid batches without publishing or pruning selection', () => {
  const { live,write } = setup()
  live.select(['4'])
  const before = live.snapshot()
  const listener = vi.fn()
  live.subscribe(listener)
  for (const changes of [{ parent:'3' },{ parent:'missing' },{ scale:[1,0,1] },
    { rotation:[NaN,0,0] },{ material:'script' },{ uid:'5' },{ dimensions:[1,1,-1] }]) {
    expect(() => write('execute_batch',{ commands:[
      { op:'delete',uid:'4' },{ op:'update',uids:['2'],changes }
    ] })).toThrow()
  }
  expect(() => write('delete_entity',{ uid:'1' })).toThrow()
  expect(live.snapshot()).toBe(before)
  expect(live.selection()).toEqual(['4'])
  expect(listener).not.toHaveBeenCalled()
  expect(live.revision()).toBe('test:0')
})

test('copy remaps descendants and world bounds follow parent transforms', () => {
  const { write,query } = setup()
  write('duplicate_entity',{ uid:'2',position:[1,2,0],rotation:[0,Math.PI/2,0],scale:[2,1,1] })
  expect(query({ ancestor:'9' })).toHaveLength(6)
  expect(query({ parent:'10' })).toHaveLength(5)
  expect(query({ parent:'9' })[0].worldPosition).toEqual([1,2,0])
  expect(query({ kind:'table' })[1].worldBounds.max[2]).toBeCloseTo(3.9)
  write('delete_entity',{ uid:'9' })
  expect(query({})).toHaveLength(8)
})

test('migrate original saves and construct all registry entries', () => {
  const { write,live } = setup()
  const original = live.snapshot().world
  const entities = original.entities.map(({ uid,kind,parent,position,color }) => ({ uid,kind,parent,position,color }))
  expect(validate({ version:1,entities })).toEqual(original)
  expect(() => validate({ version:1,entities:entities.slice(1) })).toThrow()
  for (const kind of Object.keys(assets).filter(k => k !== 'room' && k !== 'custom')) {
    write('create_entity',{ kind,parent:'1' })
  }
  expect(validate(live.snapshot().world)).toEqual(live.snapshot().world)
})
