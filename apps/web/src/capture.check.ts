import { expect, test, vi } from 'vitest'
import { Box3, BoxGeometry, Group, Mesh, PerspectiveCamera, Scene, Vector3 } from 'three'
import { construct } from '@world/core'
import { frame, prepare, type Capture } from './capture'
import { createLiveWorld } from './live'
import { parseOperation } from './operations'

function fixture() {
  const camera = new PerspectiveCamera(35,1.8)
  camera.position.set(4,5,7)
  camera.lookAt(0,1,0)
  camera.updateMatrixWorld()
  const scene = new Scene()
  const owner = new Group()
  owner.userData.entityUid = 'owner'
  owner.position.set(4,2,-3)
  owner.scale.set(2,1,3)
  owner.rotation.y = .3
  const part = new Mesh(new BoxGeometry())
  part.userData.componentId = 'wing'
  part.position.x = 1
  owner.add(part)
  const other = new Mesh(new BoxGeometry())
  other.userData.entityUid = 'other'
  other.position.x = -8
  scene.add(owner,other)
  scene.updateMatrixWorld()
  let id = 0
  return { camera,scene,owner,part,other,world:construct(() => String(++id)) }
}

test('capture is a guarded read and never commits, selects, or reports pixels for stale revisions', () => {
  const live = createLiveWorld(fixture().world,'test')
  live.select(['2'])
  const snapshot = live.snapshot()
  const selected = live.selection()
  const notify = vi.fn()
  live.subscribe(notify)
  const capture:Capture = vi.fn(() => ({
    image:'jpeg',view:'top' as const,width:640,height:640,isolated:true,entityUids:['2'],targetUids:['2'],componentIds:[]
  }))
  const read = (args:object) => live.apply(parseOperation('capture_view',args),capture)
  expect(read({ selected:true,view:'top',isolate:true })).toMatchObject({
    image:'jpeg',revision:'test:0',selectionRevision:'test:selection:1',canUndo:false
  })
  expect(() => read({ revision:'old' })).toThrow(/Stale/)
  expect(() => read({ selectionRevision:'old' })).toThrow(/Stale/)
  expect(capture).toHaveBeenCalledTimes(1)
  expect(notify).not.toHaveBeenCalled()
  expect(live.snapshot()).toBe(snapshot)
  expect(live.selection()).toBe(selected)
})

test('invalid or ambiguous capture arguments fail at the boundary', () => {
  for (const args of [
    { view:'invalid' },{ camera:'script' },{ selected:'true' },{ isolate:true },{ uids:[] },
    { uids:['a','a'] },{ uids:['a'],selected:true },{ assetId:'x',uids:['a'] },
    { componentIds:['part'] },{ componentIds:['x'],uids:['a','b'] },{ assetId:'x',isolate:false },
    { width:100000 },{ uids:Array.from({ length:33 },(_,i) => String(i)) }
  ]) expect(() => parseOperation('capture_view',args)).toThrow()
})

test('all views fit off-center bounds, with +Z front and -Z up in plan', () => {
  const { camera } = fixture()
  const bounds = new Box3(new Vector3(-25,4,2),new Vector3(-23,4.05,12))
  for (const view of ['front','rear','side','top','perspective','current'] as const) {
    const lens = frame(bounds,view,camera)
    for (const x of [-25,-23]) for (const y of [4,4.05]) for (const z of [2,12]) {
      const point = new Vector3(x,y,z).project(lens)
      expect(Math.max(...point.toArray().map(Math.abs))).toBeLessThan(1)
    }
    if (view === 'front') expect(lens.position.z).toBeGreaterThan(12)
    if (view === 'top') expect(lens.up.z).toBe(-1)
  }
})

test('framing preserves nested matrices, isolation excludes siblings, and a current read keeps the camera', () => {
  const src = fixture()
  const before = src.camera.clone()
  const tool = 'capture_view'
  const current = prepare(src,{tool},[],[])
  expect(current.camera).not.toBe(src.camera)
  expect(current.camera.projectionMatrix).toEqual(before.projectionMatrix)
  const isolated = prepare(src,{ tool,selected:true,componentIds:['wing'],isolate:true },['owner'],[])
  expect(isolated.scene.children).toHaveLength(1)
  expect(isolated.scene.children[0].matrixWorld).toEqual(src.part.matrixWorld)
  expect(isolated.metadata.entityUids).toEqual(['owner'])
  const group = prepare(src,{ tool,uids:['owner','other'],view:'top',isolate:true },[],[])
  expect(group.scene.children).toHaveLength(2)
  expect(src.scene.children).toEqual([src.owner,src.other])
  expect(src.camera.matrixWorld).toEqual(before.matrixWorld)
  expect(() => prepare(src,{tool,selected:true},[],[])).toThrow(/selection/)
  expect(() => prepare(src,{tool,uids:['unknown']},[],[])).toThrow(/Unknown/)
  expect(() => prepare(src,{tool,assetId:'unknown'},[],[])).toThrow(/Unknown/)
})

test('component lookup stays inside the specified entity even when another instance is nested', () => {
  const src = fixture()
  const copy = src.owner.clone()
  copy.userData.entityUid = 'nested'
  copy.position.y = 21
  src.owner.add(copy)
  const result = prepare(src,{ tool:'capture_view',uids:['owner'],componentIds:['wing'],isolate:true },[],[])
  expect(result.scene.children[0].matrixWorld).toEqual(src.part.matrixWorld)
})

test('selected isolation excludes attached entities but explicit subtree previews still include them', () => {
  const src = fixture()
  src.owner.add(src.other)
  const shot = prepare(src,{tool:'capture_view',selected:true,isolate:true},['owner'],[])
  expect(shot.metadata.entityUids).toEqual(['owner'])
  expect(shot.scene.children).toHaveLength(1)
  expect(shot.scene.children[0].matrixWorld).toEqual(src.part.matrixWorld)
  const group = prepare(src,{tool:'capture_view',uids:['owner'],isolate:true},[],[])
  expect(group.metadata.entityUids).toEqual(['owner','other'])
})
