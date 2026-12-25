import { test, expect } from 'vitest'
import { construct, execute, undo, validate } from '@world/core'
import { load, save } from './storage'

let n = 0
const world = construct(() => String(++n))
const start = { world, history: [] }
const blue = { op:'update', uids:['4'], changes:{ color:'#3366ff' } }
const green = { op:'update', uids:['4','5','6','7','8'], changes:{ color:'#448833' } }

test('construction has unique IDs and a valid parent chain', () => {
  expect(validate(world)).toEqual(world)
  expect(world.entities.map(e => e.parent)).toEqual([null,'1','2','3','3','3','3','3'])
})

test('individual and batch edits undo independently', () => {
  const one = execute(start, blue)
  expect(one.world.entities.filter(e => e.color === blue.changes.color).map(e => e.uid)).toEqual(['4'])
  const all = execute(one, green)
  expect(all.world.entities.filter(e => e.color === green.changes.color).map(e => e.uid)).toEqual(['4','5','6','7','8'])
  expect(execute(all, green)).toBe(all)
  expect(undo(all)).toEqual(one)
  expect(undo(one)).toEqual(start)
  expect(undo(start)).toBe(start)
})

test('invalid commands cannot change the scene', () => {
  for (const input of [null, { ...blue, op: 'eval' }, { ...blue, uids:['0'] },
    { ...green, uids:[] }, { ...blue, changes:{ color:'red' } }, { ...blue, extra: true }]) {
    expect(() => execute(start, input)).toThrow()
  }
})

test('storage round trip preserves IDs, hierarchy and edits and rejects corruption', () => {
  const memory = new Map<string, string>()
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value)
  }
  expect(load(storage)).toBe(null)
  const edited = execute(execute(start, blue), { ...green, uids:['2'] }).world
  save(edited, storage)
  expect(load(storage)).toEqual(edited)
  for (const patch of [{ uid: '1' }, { parent: '4' }, { position: [null,0,0] }]) {
    const broken = structuredClone(edited)
    Object.assign(broken.entities[3], patch)
    save(broken, storage)
    expect(() => load(storage)).toThrow()
  }
})

test('table paint affects only the table and undoes once', () => {
  const command = { ...green, uids:['2'] }
  const next = execute(start, command)
  expect(next.world.entities.filter(e => e.color === green.changes.color).map(e => e.uid)).toEqual(['2'])
  expect(execute(next, command)).toBe(next)
  expect(undo(next)).toEqual(start)
  expect(() => execute(start, { ...command, uids:['4','4'] })).toThrow()
})
