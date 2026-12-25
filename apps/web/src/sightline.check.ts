import { expect, test } from 'vitest'
import { Box3, Vector3 } from 'three'
import { blocksView } from './sightline'

const back = new Box3(new Vector3(-4, 0, -3.05), new Vector3(4, 4, -2.95))
const left = new Box3(new Vector3(-4.05, 0, -3), new Vector3(-3.95, 4, 3))

test('only walls between camera and focus fade, including both at the corner', () => {
  for (const [x, z, behind, beside] of [
    [3, 5, false, false], [0, -6, true, false], [-6, 0, false, true],
    [-6, -4.5, true, true], [0, -2, false, false], [0, -3, true, false]
  ] as const) {
    const camera = new Vector3(x, 2, z)
    expect(blocksView(back, camera)).toBe(behind)
    expect(blocksView(left, camera)).toBe(beside)
  }
})

test('a sightline above the finite wall leaves it visible', () => {
  expect(blocksView(back, new Vector3(0, 8, -4))).toBe(false)
})

test('floor and ceiling occlude independently across a vertical orbit', () => {
  const floor = new Box3(new Vector3(-4, -.12, -3), new Vector3(4, 0, 3))
  const ceiling = new Box3(new Vector3(-4, 4, -3), new Vector3(4, 4.1, 3))
  for (const [x, y, below, above] of [
    [0, 8, false, true], [0, 3.5, false, false], [6, 1.45, false, false],
    [0, -5, true, false], [0, -.05, true, false], [6, -.1, false, false],
    [0, 4.05, false, true], [0, 8, false, true]
  ] as const) {
    const camera = new Vector3(x, y, 0)
    expect(blocksView(floor, camera)).toBe(below)
    expect(blocksView(ceiling, camera)).toBe(above)
  }
})
