import { expect, test, vi } from 'vitest'
import { construct } from '@world/core'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { load, save } from './storage'

let n = 0
const world = construct(() => 'e' + ++n)
const color = '#008000'
const green = { tool:'execute_batch' as const, revision:'room:0',
  commands:[{ op:'update' as const,uids:world.entities.slice(3).map(e => e.uid),changes:{ color } }] }

test('inspection, lookup and hierarchical queries read one current revision', () => {
  const live = createLiveWorld(world, 'room')
  expect(live.apply(parseOperation('inspect_world', {}))).toEqual({ revision: 'room:0', canUndo: false, world })
  expect(live.apply({ tool: 'get_entity', uid: 'e3' })).toMatchObject({ entity: world.entities[2] })
  expect(live.apply({ tool: 'list_children', uid: 'e3' })).toMatchObject({ children: world.entities.slice(3) })
  expect(() => live.apply({ tool: 'list_children', uid: 'missing' })).toThrow()
})

test('one basket edit publishes once, stale writes fail and undo advances the revision', () => {
  const live = createLiveWorld(world, 'room')
  const render = vi.fn()
  live.subscribe(render)
  expect(live.apply(green)).toEqual({ changed: true, canUndo: true, revision: 'room:1' })
  const after = live.snapshot()
  expect(after.world.entities.slice(3).map(e => e.color)).toEqual(Array(5).fill(color))
  expect(after.history).toEqual([world])
  expect(() => live.apply(green)).toThrow(/Stale/)
  expect(() => live.apply({ tool: 'undo', revision: 'room:0' })).toThrow(/Stale/)
  live.apply({ ...green, revision: 'room:1' })
  expect(live.snapshot()).toBe(after)
  expect(render).toHaveBeenCalledTimes(1)
  live.apply({ tool: 'undo', revision: 'room:1' })
  expect(live.snapshot()).toEqual({ world, history: [] })
  expect(live.apply({ tool: 'undo', revision: 'room:2' })).toMatchObject({ changed: false, revision: 'room:2' })
})

test('invalid payloads and retired tools cannot commit', () => {
  const live = createLiveWorld(world, 'room')
  const initial = live.snapshot()
  const args = { uids:['e4'], changes:{ color:'#123456' }, revision: 'room:0' }
  for (const input of [null, {}, { ...args, changes:{ color:'green' } }, { ...args, revision: 1 },
    { ...args, op: 'eval' }, { ...args, tool: 'undo' }]) {
    expect(() => parseOperation('update_entities', input)).toThrow()
  }
  expect(() => parseOperation('eval', {})).toThrow()
  expect(() => live.apply(parseOperation('paint_basket', args))).toThrow()
  expect(() => live.restore({})).toThrow()
  expect(live.snapshot()).toBe(initial)
})

test('save and load preserve operator changes and UIDs, invalidating old revisions', () => {
  const live = createLiveWorld(world, 'room')
  live.apply(parseOperation('update_entities',{ revision:'room:0',uids:['e4'],changes:{ color } }))
  const edited = live.snapshot().world
  expect(edited.entities.filter(e => e.color === color).map(e => e.uid)).toEqual(['e4'])
  let raw = ''
  save(edited, { setItem: (_, data) => { raw = data } })
  live.restore(load({ getItem: () => raw }))
  expect(live.snapshot()).toEqual({ world: edited, history: [] })
  expect(() => live.apply({ ...green, revision: 'room:1' })).toThrow(/Stale/)
  expect(() => createLiveWorld(edited, 'reload').apply(green)).toThrow(/Stale/)
})

test('ordered selection publishes immediately without editing or persisting the world', () => {
  const live = createLiveWorld(world, 'room')
  const initial = live.snapshot()
  const context = () => live.apply(parseOperation('get_editor_context', {}))
  expect(context()).toMatchObject({ selectedUids: [], needsClarification: true })
  const listener = vi.fn(context)
  live.subscribe(listener)
  const ids = ['e5', 'e4']
  live.select(ids)
  ids.pop()
  live.select(['e5', 'e4'])
  expect(listener).toHaveBeenCalledTimes(1)
  expect(listener.mock.results[0].value).toMatchObject({
    revision: 'room:0', canUndo: false, needsClarification: false,
    activeLocation: { uid: 'e1', name: 'Orchard Room' },
    selectedUids: ['e5', 'e4'],
    selectedEntities: [
      { uid: 'e5', name: 'Apple 2', kind: 'apple', ancestors: [
        { uid: 'e1' }, { uid: 'e2' }, { uid: 'e3' }
      ] },
      { uid: 'e4', name: 'Apple 1' }
    ]
  })
  expect(() => live.select(['e5', 'missing'])).toThrow()
  expect(() => live.select(['e4', 'e4'])).toThrow()
  expect(live.snapshot()).toBe(initial)
  save(live.snapshot().world, { setItem: (_, raw) => expect(JSON.parse(raw)).toEqual(world) })
  let id = 0
  live.restore(construct(() => 'new' + ++id))
  expect(context()).toMatchObject({ selectedUids: [], needsClarification: true })
})

test('contextual paint rejects changed, cleared and unrelated selections even after reselect', () => {
  const live = createLiveWorld(world, 'room')
  const context = () => {
    const result = live.apply({ tool: 'get_editor_context' })
    if (!('selectionRevision' in result)) throw Error('Missing context')
    return result.selectionRevision
  }
  live.select(['e4'])
  const args = { uids:['e4'], changes:{ color:'#ffc0cb' }, revision: live.revision(), selectionRevision: context() }
  const paint = parseOperation('update_entities', args)
  expect(() => parseOperation('update_entities', { ...args, selectionRevision: 1 })).toThrow()
  expect(() => live.apply(parseOperation('update_entities', { ...args, uids:['e5'] }))).toThrow(/not selected/)
  live.select([])
  expect(() => live.apply(paint)).toThrow(/Stale selection/)
  live.select(['e4'])
  expect(() => live.apply(paint)).toThrow(/Stale selection/)
  expect(live.snapshot()).toEqual({ world, history: [] })
  const selectionRevision = context()
  live.apply(parseOperation('update_entities', { ...args, selectionRevision }))
  expect(live.snapshot().history).toEqual([world])
  expect(context()).toBe(selectionRevision)
  live.select(['e6'])
  live.apply({ tool: 'undo', revision: live.revision() })
  expect(live.selection()).toEqual(['e6'])
  expect(live.snapshot()).toEqual({ world, history: [] })
})
