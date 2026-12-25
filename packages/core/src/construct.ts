import { makeEntity, type Entity, type Kind, type Position, type World } from './index'

// Coordinates are local to the parent, with Y pointing up.
export function construct(id: () => string = () => crypto.randomUUID()): World {
  const entities: Entity[] = []
  function add(kind: Kind, parent: string | null, position: Position, color: string) {
    const uid = id()
    entities.push({ ...makeEntity(uid,kind,parent,entities), position, color })
    return uid
  }
  const room = add('room', null, [0, 0, 0], '#c2d1c2')
  const table = add('table', room, [0, 1.55, 0], '#ac6237')
  const basket = add('basket', table, [0, 0, 0], '#ca8846')
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 0.4
    add('apple', basket, [0.42 * Math.sin(angle), 0.31, 0.42 * Math.cos(angle)], '#ce382b')
  }
  return { version: 3, definitions: [], entities }
}
