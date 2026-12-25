import { makeEntity, type Entity, type World } from '@world/core'

export function tavern(id = ():string => crypto.randomUUID()):World {
  const entities:Entity[] = []
  const room = makeEntity(id(),'room',null,entities)
  room.tags = ['tavern']
  entities.push(room)
  for (const x of [-2.5,0,2.5]) {
    const table = makeEntity(id(),'table',room.uid,entities)
    table.position = [x,.78,0]
    table.dimensions = [1.2,.12,1.2]
    entities.push(table)
    for (let i=0;i<4;i++) {
      const chair = makeEntity(id(),'chair',table.uid,entities)
      const angle = i*Math.PI/2
      chair.position = [-Math.sin(angle) || 0,-.78,-Math.cos(angle)]
      chair.rotation = [0,angle,0]
      entities.push(chair)
    }
    const candle = makeEntity(id(),'candle',table.uid,entities)
    candle.position = [0,0,0]
    entities.push(candle)
  }
  return {version:3,entities,definitions:[]}
}
