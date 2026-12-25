import { expect, test } from 'vitest'
import { execute, undo, validate } from '@world/core'
import { tavern } from './tavern'
import { load, save } from './storage'

test('the tavern survives storage and table edits include the place settings', () => {
  let sequence = 0
  const id = () => 'item-' + sequence++
  const world = validate(tavern(id))
  const tables = world.entities.filter(e => e.kind === 'table')
  expect(tables).toHaveLength(3)
  for (const table of tables) {
    const children = world.entities.filter(e => e.parent === table.uid)
    expect(children.filter(e => e.kind === 'chair')).toHaveLength(4)
    expect(children.filter(e => e.kind === 'candle')).toHaveLength(1)
  }
  let raw = ''
  save(world, { setItem: (_,value) => { raw = value } })
  expect(load({ getItem: () => raw })).toEqual(world)
  const session = { world, history: [] }
  const edit = execute(session, [{ op:'delete', uid:tables[0].uid }], id)
  expect(edit.world.entities.filter(e => e.kind === 'chair')).toHaveLength(8)
  expect(undo(edit).world).toEqual(world)
  expect(() => validate(tavern(() => 'duplicate'))).toThrow()
})
