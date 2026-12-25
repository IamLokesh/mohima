import { expect, test } from 'vitest'
import { dimensions } from './artwork'

test('map import inspects image headers before allocating a decoded bitmap', () => {
  const png = new Uint8Array(24)
  const view = new DataView(png.buffer)
  view.setUint32(0,0x89504e47)
  view.setUint32(4,0x0d0a1a0a)
  view.setUint32(12,0x49484452)
  view.setUint32(16,512)
  view.setUint32(20,512)
  expect(dimensions(png)).toMatchObject({width:512,height:512})
  view.setUint32(16,4097)
  expect(()=>dimensions(png)).toThrow(/budget/)
  view.setUint32(16,4096)
  view.setUint32(20,1025)
  expect(()=>dimensions(png)).toThrow(/budget/)
  expect(()=>dimensions(new Uint8Array(24))).toThrow()
})
