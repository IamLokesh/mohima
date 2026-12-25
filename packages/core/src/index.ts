import { checkLights, type Cinema, type Resource, type Budgets } from './resources'
export * from './resources'
import { generateLandscape, type LandscapeOptions } from './landscape'
export type { LandscapeOptions } from './landscape'
import { checkTerrain, geoEdit, type GeoCommand, type Terrain } from './geography'
export * from './geography'
import { assets, type Kind, type Material, type Position } from './assets'
import { batch, fields, kind, matches, object, str, portableWorld } from './schema'
import { checkDefinitions, resolveAsset, type Definition, type Surface, type Component, type ComponentOverride } from './definitions'
import upgrades from './legacy-assets.json'
export * from './definitions'
export * from './assets'
export { construct } from './construct'

export interface Entity {
  componentOverrides?: ComponentOverride[]
  assetId?: string
  uid: string
  kind: Kind
  parent: string | null
  position: Position
  rotation: Position
  scale: Position
  dimensions: Position
  material: Material
  color: string
  name: string
  tags: string[]
}
export type Environment = Cinema & {
  sky?:string, ground?:string, background?:string, ambientIntensity?:number, sunColor?:string,
  sunIntensity?:number, sunPosition?:Position, shadows?:boolean, shadowBias?:number,
  shadowRadius?:number, shadowSize?:512|1024|2048
}
export interface World { version: 3, resources?:Resource[], budgets?:Budgets, terrain?:Terrain, environment?:Environment, definitions:Definition[], entities: Entity[] }
export interface Session { world: World, history: World[] }
type Patch = Partial<Omit<Entity,'uid'|'kind'|'parent'|'assetId'|'componentOverrides'>> & { parent?: string }
type EntityCommand =
  | ({ op:'create', kind:Kind, parent:string } & Patch)
  | ({ op:'duplicate', uid:string } & Patch)
  | { op:'delete', uid:string }
  | { op:'update', uids:string[], changes:Patch }

export type Command = EntityCommand | GeoCommand
  | { op:'resources',resources:Resource[] }
  | { op:'remove_resource',resourceId:string }
  | { op:'budgets',budgets:Budgets }
  | { op:'landscape',options:LandscapeOptions }
  | { op:'environment',environment:Environment }
  | { op:'material',assetId:string,materialId:string,changes:Partial<Omit<Surface,'id'>> }
  | { op:'instance_component',uid:string,componentId:string,changes:Omit<ComponentOverride,'id'> }
  | { op:'reset_instance_component',uid:string,componentId:string }
  | { op:'define', definition:Definition }
  | { op:'replace', assetId:string, definition:Definition }
  | { op:'component', assetId:string, componentId:string, changes:Partial<Omit<Component,'id'>> }
  | ({ op:'instantiate', assetId:string, parent:string } & Patch)

export function makeEntity(uid:string, kind:Kind, parent:string|null, siblings:Entity[]): Entity {
  const { dimensions, material, color } = assets[kind]
  const label = kind === 'room' ? 'Orchard Room' : kind[0].toUpperCase()+kind.slice(1)
  let name = label
  let i = 1
  if (kind === 'apple' || siblings.some(e => e.name === label)) {
    while (siblings.some(e => e.name === label+' '+i)) i++
    name += ' '+i
  }
  return { uid, kind, parent, name, dimensions:[...dimensions], material, color,
    position:[0,0,0], rotation:[0,0,0], scale:[1,1,1], tags:[] }
}

const legacy = { room:null, table:'room', basket:'table', apple:'basket' }
const base = { uid:str, kind, position:fields.position, color:fields.color }
const formats = [base,{ ...base,...fields }].map(shape => [
  object(shape), object({ ...shape,parent:str })
])

export function validate(value:unknown): World {
  return checkedWorld(value,true)
}

function checkedWorld(value:unknown, copy:boolean): World {
  if (!value || typeof value !== 'object' || !('version' in value) || !('entities' in value) ||
      (value.version !== 1 && value.version !== 2 && value.version !== 3) || !Array.isArray(value.entities) ||
      value.entities.length > 6000 || (value.version === 1 && value.entities.length !== 8)) throw Error('Invalid world format')
  const modern = value.version === 3
  if (modern && !matches(portableWorld,value)) throw Error('Invalid portable world')
  if (!modern && Object.keys(value).some(k => k !== 'version' && k !== 'entities')) throw Error('Invalid legacy keys')
  const entities:Entity[] = []
  const byId = new Map<string,Entity>()
  for (const item of value.entities) {
    const root = item?.parent === null
    const data = root ? { ...item } : item
    if (root) delete data.parent
    if ((!modern && (!matches(formats[value.version-1][root ? 0 : 1],data) || item.kind === 'custom')) || root !== (item.kind === 'room') ||
        byId.has(item.uid)) throw Error('Invalid entity')
    const e:Entity = !copy ? item : structuredClone(value.version === 1 ?
      { ...makeEntity(item.uid,item.kind,item.parent,entities), ...item } : item)
    entities.push(e)
    byId.set(e.uid,e)
  }
  if (entities.filter(e => e.kind === 'room').length !== 1) throw Error('Expected one room')
  for (const e of entities) {
    const parent = e.parent === null ? null : byId.get(e.parent)?.kind
    if (value.version === 1 && (!(e.kind in legacy) || legacy[e.kind as keyof typeof legacy] !== parent))
      throw Error('Invalid legacy hierarchy')
    let node = e
    let depth = 0
    while (node.parent !== null) {
      const ancestor = byId.get(node.parent)
      if (!ancestor || ++depth > 24) throw Error('Missing parent, cycle or excessive depth')
      node = ancestor
    }
  }
  if (value.version === 1 && entities.filter(e => e.kind === 'apple').length !== 5) throw Error('Invalid legacy room')
  const definitions:Definition[] = modern ? (value as World).definitions : []
  if (value.version === 2) {
    for (const { tag,kind,definition } of upgrades as { tag:string,kind:Kind,definition:Definition }[]) {
      const targets = entities.filter(e => e.kind === kind && e.tags.includes(tag))
      if (!targets.length) continue
      definitions.push(definition)
      for (const e of targets) {
        e.kind = 'custom'
        e.assetId = definition.id
        e.color = '#ffffff'
        e.tags = e.tags.filter(t => t !== tag)
      }
    }
    return checkedWorld({ version:3, definitions, entities },true)
  }
  const {resources,budgets} = value as World
  checkDefinitions(definitions,entities,resources,budgets)
  const env = (value as World).environment
  checkLights(env?.lights ?? [])
  if (env?.sunPosition && Math.hypot(...env.sunPosition) < .01) throw Error('Invalid sun direction')
  const terrain = (value as World).terrain
  if (terrain) checkTerrain(terrain,value as World)
  return { version:3, ...(resources ? {resources:copy ? structuredClone(resources) : resources} : {}),
    ...(budgets ? {budgets:copy ? {...budgets} : budgets} : {}), ...(terrain ? {terrain:copy ? structuredClone(terrain) : terrain} : {}), ...(env ? {environment:copy ? structuredClone(env) : env} : {}), definitions:copy ? structuredClone(definitions) : definitions, entities }
}

export function childrenByParent(entities:Entity[]) {
  const children = new Map<string|null,Entity[]>()
  for (const e of entities) {
    if (!children.has(e.parent)) children.set(e.parent,[])
    children.get(e.parent)!.push(e)
  }
  return children
}

export function subtree(entities:Entity[], uid:string) {
  const root = entities.find(e => e.uid === uid)
  if (!root) throw Error('Unknown UID')
  const children = childrenByParent(entities)
  const nodes = [root]
  for (const node of nodes) nodes.push(...children.get(node.uid) ?? [])
  return nodes
}

function patch(entity:Entity, changes:Patch): Entity {
  const color = changes.material === 'dark_wood' && !changes.color ? '#492c20' : entity.color
  return { ...entity, color, ...changes }
}

function overrides(command:Extract<Command,{ op:'create'|'duplicate'|'instantiate' }>):Patch {
  return Object.fromEntries(Object.entries(command).filter(([key]) => Object.hasOwn(fields,key)))
}

function edit(entities:Entity[], command:EntityCommand, id:()=>string) {
  if (command.op === 'update') {
    const { uids, changes } = command
    const selected = new Set(uids)
    if (!Object.keys(changes).length || entities.filter(e => selected.has(e.uid)).length !== selected.size)
      throw Error('Missing changes or unknown UID')
    return entities.map(e => selected.has(e.uid) ? patch(e,changes) : e)
  }
  if (command.op === 'create') {
    const { kind,parent } = command
    return [...entities,patch(makeEntity(id(),kind,parent,entities),overrides(command))]
  }
  const nodes = subtree(entities,command.uid)
  if (!nodes[0].parent) throw Error('Cannot remove or copy room')
  if (command.op === 'delete') {
    const deleted = new Set(nodes)
    return entities.filter(e => !deleted.has(e))
  }
  const { uid,parent } = command
  const copies = new Map(nodes.map(e => [e.uid,id()]))
  return [...entities,...nodes.map(e => ({
    ...(e.uid === uid ? patch(e,overrides(command)) : e),
    uid:copies.get(e.uid)!, parent:e.uid === uid ? parent ?? e.parent : copies.get(e.parent!)!
  }))]
}

function applyCommand(world:World, command:Command, id:()=>string):World {
  if (command.op==='budgets') return {...world,budgets:command.budgets}
  if (command.op==='resources') return {...world,resources:[...world.resources ?? [],...command.resources]}
  if (command.op==='remove_resource') {
    if (!world.resources?.some(r=>r.id===command.resourceId)) throw Error('Unknown resource')
    return {...world,resources:world.resources.filter(r=>r.id!==command.resourceId)}
  }
  if (command.op === 'landscape') return generateLandscape(world,command.options,id,makeEntity)
  const { definitions, entities } = world
  if (command.op === 'terrain' || command.op === 'region' || command.op === 'update_region' ||
      command.op === 'brush' || command.op === 'map' || command.op === 'align_map' || command.op === 'place')
    return geoEdit(world,command,id)
  if (command.op === 'environment') return {...world,environment:command.environment}
  if (command.op === 'instance_component' || command.op === 'reset_instance_component') {
    const target = entities.find(e => e.uid === command.uid)
    const asset = target?.assetId ? resolveAsset(definitions,target.assetId) : undefined
    if (!target || !asset?.components.some(p => p.id === command.componentId)) throw Error('Unknown instance component')
    const overrides = [...target.componentOverrides ?? []]
    const index = overrides.findIndex(o => o.id === command.componentId)
    if (command.op === 'reset_instance_component') {
      if (index < 0) return world
      overrides.splice(index,1)
    } else {
      if (!Object.keys(command.changes).length) throw Error('Empty component patch')
      if (index < 0) overrides.push({ id:command.componentId,...command.changes })
      else {
        const before = overrides[index]
        const change = command.changes
        overrides[index] = { ...before,...change,...(change.surface ? {surface:{...before.surface,...change.surface}} : {}) }
      }
    }
    const changed = { ...target }
    if (overrides.length) changed.componentOverrides = overrides
    else delete changed.componentOverrides
    return { ...world, entities:entities.map(e => e === target ? changed : e) }
  }
  if (command.op === 'define') return { ...world, definitions:[...definitions,command.definition] }
  if (!('assetId' in command)) return { ...world, entities:edit(entities,command,id) }
  const asset = definitions.find(d => d.id === command.assetId)
  if (!asset) throw Error('Unknown asset ID')
  if (command.op === 'material') {
    const target = asset.materials.find(m => m.id === command.materialId)
    if (!target || !Object.keys(command.changes).length) throw Error('Missing material or changes')
    const materials = asset.materials.map(m => m === target ? {...m,...command.changes} : m)
    return {...world,definitions:definitions.map(d => d === asset ? {...d,materials} : d)}
  }
  if (command.op === 'instantiate') {
    const instance = patch(makeEntity(id(),'custom',command.parent,entities),{
      name:asset.name,dimensions:[...asset.dimensions],...overrides(command)
    })
    return { ...world, entities:[...entities,{ ...instance, assetId:asset.id }] }
  }
  let replacement:Definition
  if (command.op === 'component') {
    const target = asset.components.find(p => p.id === command.componentId)
    if (!target || !Object.keys(command.changes).length) throw Error('Missing component or changes')
    replacement = { ...asset, components:asset.components.map(p => p === target ? { ...p,...command.changes } : p) }
  } else {
    if (command.definition.id !== asset.id) throw Error('Cannot rename asset ID')
    replacement = command.definition
  }
  return { ...world,definitions:definitions.map(d => d === asset ? replacement : d) }
}

export function execute(session:Session, input:unknown, id = ():string => crypto.randomUUID()):Session {
  const list = Array.isArray(input) ? input : [input]
  if (!matches(batch,list)) throw Error('Invalid command')
  let world = session.world
  for (const command of structuredClone(list) as Command[]) {
    world = checkedWorld(applyCommand(world,command,id),false)
  }
  if (JSON.stringify(world) === JSON.stringify(session.world)) return session
  return { world, history:[...session.history.slice(-49),session.world] }
}

export function undo(session:Session): Session {
  const world = session.history.at(-1)
  return world ? { world, history:session.history.slice(0,-1) } : session
}
