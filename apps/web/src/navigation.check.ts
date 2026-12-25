import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Box3, BoxGeometry, Group, Mesh, PerspectiveCamera, Raycaster, Scene, Vector3 } from 'three'
import { construct, execute, instanceComponents, validate, type Definition } from '@world/core'
import { framing, movement } from './Navigation'
import { choose, highlight, parentOf, pick, selectedNode, toggleUid, selectionNodes } from './picking'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'
import { load,save } from './storage'

const definition:Definition = {
  id:'gem', name:'Gem',dimensions:[2,2,2],materials:[{id:'gold',type:'metal',color:'#aabbcc'}],
  components:[{id:'mount',position:[0,1,0]},{id:'stone',parent:'mount',geometry:{type:'box'},material:'gold'}]
}

function setup() {
  let n=0
  const id = () => String(++n)
  const place = {op:'instantiate',assetId:'gem',parent:'1'}
  const { world } = execute({world:construct(id),history:[]},[
    {op:'define',definition},place,{...place,position:[3,0,0],scale:[2,2,2]}
  ],id)
  const live = createLiveWorld(world,'nav',id)
  const write = (tool:string,args:object) => live.apply(parseOperation(tool,{revision:live.revision(),...args}))
  return { world,live,write }
}

test('nearest visible triangle resolves its owning instance and deepest part, ignoring highlights', () => {
  const scene = new Scene()
  const root = new Group()
  root.userData.entityUid = '9'
  scene.add(root)
  const nested = new Group()
  nested.userData.entityUid = '10'
  root.add(nested)
  const child = new Group()
  child.userData.componentId = 'stone'
  child.add(new Mesh(new BoxGeometry()))
  nested.add(child)
  const back = child.clone()
  back.position.z = -3
  root.add(back)
  scene.updateMatrixWorld()
  const ray = new Raycaster(new Vector3(0,0,4),new Vector3(0,0,-1))
  const remove = highlight(nested)
  expect(child.children[0].children[0].userData.selectionMarker).toBe(true)
  expect(pick(ray,scene)).toEqual({uid:'10',componentId:'stone'})
  expect(selectedNode(scene,{selected:'9',componentId:'stone'})).toBe(back)
  nested.visible = false
  expect(pick(ray,scene)).toEqual({uid:'9',componentId:'stone'})
  remove()
  expect(child.children[0].children).toHaveLength(0)
  const {world} = setup()
  const hit = {uid:'10',componentId:'stone'}
  expect(choose(world,hit,{},false,false)).toEqual({uid:'10',componentId:'mount'})
  expect(choose(world,hit,{},true,false)).toEqual(hit)
  expect(choose(world,hit,{selected:'10',componentId:'mount'},false,false)).toEqual(hit)
  expect(parentOf(world,parentOf(world,hit))).toEqual({uid:'10'})
})

test('perspective framing fits transformed bounds at narrow and wide aspects', () => {
  for (const aspect of [.46,2]) {
    const camera = new PerspectiveCamera(42,aspect,.001,1000)
    camera.position.set(4,3,7)
    camera.lookAt(0,1,0)
    const bounds = new Box3(new Vector3(-8,-1,0),new Vector3(12,1,5))
    const {target,position} = framing(camera,bounds)
    camera.position.copy(position)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    for (const x of [-8,12]) for (const y of [-1,1]) for (const z of [0,5]) {
      const p = new Vector3(x,y,z).project(camera)
      expect(Math.max(...p.toArray().map(Math.abs))).toBeLessThan(1)
    }
  }
})

test('flight follows the lens, retains vertical controls, normalizes diagonals and boosts with shift', () => {
  const camera = new PerspectiveCamera()
  camera.lookAt(1,1,0)
  const speed = (...keys:string[]) => movement(camera,new Set(keys),2)
  expect(speed('w').distanceTo(camera.getWorldDirection(new Vector3()).multiplyScalar(2))).toBeLessThan(1e-8)
  expect(speed('a','w').length()).toBeCloseTo(2)
  expect(speed('d','shift').length()).toBeCloseTo(8)
  expect(speed('s','w').length()).toBe(0)
  expect(speed('e').toArray()).toEqual([0,2,0])
  expect(speed('q').y).toBe(-2)
})

test('component transitions update context, capture and revision even within one entity', () => {
  const {live,write} = setup()
  live.select(['10'],'mount')
  const stale = 'nav:selection:1'
  live.select(['10'],'stone')
  const before = live.snapshot()
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({
    selectedUids:['10'],selectedComponent:{uid:'10',assetId:'gem',componentId:'stone',path:['mount','stone'],worldPosition:[3,2,0]},
    selectionRevision:'nav:selection:2'
  })
  const patch = {uid:'10',componentId:'stone',changes:{position:[0,2,0],color:'#001122'}}
  expect(() => write('update_instance_component',{ ...patch,selectionRevision:stale })).toThrow(/Stale selection/)
  const selectionRevision = 'nav:selection:2'
  expect(() => write('update_instance_component',{ ...patch,selectionRevision,componentId:'mount' })).toThrow(/not selected/)
  expect(() => write('delete_entity',{uid:'10',selectionRevision})).toThrow(/not selected/)
  expect(() => live.select(['10'],'missing')).toThrow()
  expect(live.snapshot()).toBe(before)
  let ids
  live.apply({tool:'capture_view',selected:true},req => {
    ids = req.componentIds
    return {image:'jpeg',view:'top',width:640,height:640,isolated:true,entityUids:['10'],targetUids:['10'],componentIds:ids!}
  })
  expect(ids).toEqual(['stone'])
  write('update_instance_component',{...patch,selectionRevision})
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({selectedComponent:{
    worldPosition:[3,6,0],colorOverride:'#001122',override:{id:'stone',position:[0,2,0]}
  }})
  write('undo',{})
  expect(live.snapshot()).toEqual(before)
  write('replace_asset',{assetId:'gem',definition:{...definition,components:[
    {id:'new',material:'gold',geometry:{type:'sphere'}}
  ]}})
  expect(live.component()).toBeUndefined()
  expect(live.selection()).toEqual(['10'])
})

test('instance patches persist, duplicate independently and reject dangling, empty or unsafe overrides', () => {
  const {live,write,world} = setup()
  const target = {uid:'9',componentId:'stone'}
  const before = live.snapshot()
  for (const changes of [{},{material:'missing'},{geometry:{type:'eval'}},{scale:[0,1,1]},{id:'new'},{parent:'none'}]) {
    expect(() => write('update_instance_component',{...target,changes})).toThrow()
  }
  expect(live.snapshot()).toBe(before)
  write('update_instance_component',{...target,changes:{geometry:{type:'sphere'},scale:[1,2,1]}})
  write('duplicate_entity',{uid:'9'})
  write('reset_instance_component',target)
  const current = live.snapshot().world
  expect(current.definitions).toEqual(world.definitions)
  const effective = current.entities.filter(e => e.assetId).map(e =>
    instanceComponents(definition,e.componentOverrides).find(c=>c.id==='stone')?.geometry?.type)
  expect(effective).toEqual(['box','box','sphere'])
  let raw = ''
  save(current,{setItem:(_,value)=>{raw=value}})
  expect(load({getItem:()=>raw})).toEqual(current)
  const invalid = structuredClone(current)
  invalid.entities.at(-1)!.componentOverrides = [{id:'unknown',color:'#123456'}]
  expect(() => validate(invalid)).toThrow()
  expect(() => write('replace_asset',{assetId:'gem',definition:{...definition,components:[
    {id:'new',material:'gold',geometry:{type:'sphere'}}
  ]}})).toThrow()
})

test('blacksmith equipment has four independent entity targets under the original assembly', () => {
  const world = validate(JSON.parse(readFileSync(new URL('../../../fixtures/assembly.json',import.meta.url),'utf8')))
  const ids = ['anvil','stand','cask','crate'].map(id=>world.entities.find(e=>e.assetId==='forge.'+id)!)
  expect(new Set(ids.map(e=>e.uid)).size).toBe(4)
  expect(ids[0].uid).toBe('anvil-uid')
  for (const entity of ids) {
    expect(entity.parent).toBe('group-uid')
    const {world:edited} = execute({world,history:[]},{op:'delete',uid:entity.uid})
    expect(edited.entities.filter(e=>ids.includes(e))).toHaveLength(3)
  }
})

test('group colour stays local and failed geometry overrides cannot bypass budgets', () => {
  const { live,write } = setup()
  write('update_instance_component',{uid:'9',componentId:'mount',changes:{color:'#446688'}})
  live.select(['9'],'stone')
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({selectedComponent:{colorOverride:'#446688'}})
  live.select(['10'],'stone')
  expect(live.apply({tool:'get_editor_context'})).toMatchObject({selectedComponent:{override:null,colorOverride:undefined}})
  const before = live.snapshot()
  for (const [componentId,changes] of [
    ['mount',{geometry:{type:'sphere'}}],
    ['stone',{geometry:{type:'lathe',profile:[[-1,0],[1,1]]}}],
    ['stone',{geometry:{type:'tube',path:[[0,0,0],[0,0,0]],radius:1}}]
  ]) {
    expect(() => write('execute_batch',{commands:[
      {op:'instance_component',uid:'9',componentId:'stone',changes:{color:'#224466'}},
      {op:'instance_component',uid:'9',componentId,changes}
    ]})).toThrow()
  }
  const large = { ...definition, components:Array.from({length:32},(_,i) =>
    ({id:String(i),geometry:{type:'box'},material:'gold'})) }
  const overrides = large.components.map(({id}) => ({id,geometry:{type:'lathe',profile:Array.from({length:64},(_,i)=>[1,i])}}))
  expect(() => validate({ ...before.world, definitions:[large],entities:before.world.entities.map(e =>
    e.uid==='9' ? {...e,componentOverrides:overrides} : e) })).toThrow(/budget/)
  expect(live.snapshot()).toBe(before)
})

test('table, basket and apple highlight only their own geometry unless explicitly added', () => {
  const scene = new Scene()
  const entities = ['table','basket','apple'].map(entityUid => {
    const node = new Group()
    node.userData.entityUid = entityUid
    node.add(new Mesh(new BoxGeometry()))
    return node
  })
  const [table,basket,apple] = entities
  scene.add(table)
  table.add(basket)
  basket.add(apple)
  const check = (ids:string[],expected:number[]) => {
    const remove = highlight(...selectionNodes(scene,ids))
    expect(entities.map(node=>node.children[0].children.length)).toEqual(expected)
    remove()
    expect(entities.every(node=>!node.children[0].children.length)).toBe(true)
  }
  check(['table'],[1,0,0])
  check(['basket'],[0,1,0])
  const two = toggleUid(['table'],'apple')
  check(two,[1,0,1])
  check(toggleUid(two,'table'),[0,0,1])
  check(toggleUid(two,'apple'),[1,0,0])
  check(toggleUid(two,'basket'),[1,1,1])
})
