import { resourcePool } from './artwork'
import { importModel } from './gltf'
import { diagnostics } from './cinema'
import { unpackMesh, decodeBytes, checkDefinitions, limits, type Command, resolveAsset, inspectTerrain, assets, finishes, execute, undo, validate, type Session, type World } from '@world/core'

import { nearby, ancestry, describe, editorContext } from './context'
import type { Capture } from './capture'
import type { BinaryImport, Operation } from './operations'

export function createLiveWorld(world: World, epoch: string, id = ():string => crypto.randomUUID()) {
  let session: Session = { world: validate(world), history: [] }
  let sequence = 0
  const listeners = new Set<() => void>()
  const revision = () => epoch + ':' + sequence

  let known = new Set(session.world.entities.map(e => e.uid))
  let selectedUids: readonly string[] = Object.freeze([])
  let componentId:string|undefined
  let selectionSequence = 0
  const selectionRevision = () => epoch + ':selection:' + selectionSequence

  function validPart(uids:readonly string[], part:string) {
    const owner = session.world.entities.find(e => e.uid === uids[0])
    return uids.length === 1 && !!owner?.assetId && resolveAsset(session.world.definitions,owner.assetId).scopes.has(part)
  }

  function updateSelection(uids: readonly string[], part?:string) {
    if (part !== undefined && !validPart(uids,part)) throw Error('Invalid component selection')
    if (new Set(uids).size !== uids.length ||
        uids.some(uid => !known.has(uid))) {
      throw Error('Invalid selection')
    }
    if (part === componentId && uids.length === selectedUids.length && uids.every((uid, i) => uid === selectedUids[i])) return false
    componentId = part
    selectedUids = Object.freeze([...uids])
    selectionSequence++
    return true
  }

  function commit(next: Session) {
    const changed = next !== session
    if (changed) {
      session = next
      sequence++
      known = new Set(next.world.entities.map(e => e.uid))
      const remaining = selectedUids.filter(uid => known.has(uid))
      updateSelection(remaining,componentId && validPart(remaining,componentId) ? componentId : undefined)
      listeners.forEach(listener => listener())
    }
    return { revision: revision(), changed, canUndo: !!session.history.length }
  }

  async function importBinary(request:BinaryImport,deadline:number) {
    const world=session.world
    const pool=resourcePool(world.resources ?? [],id)
    const bytes=decodeBytes(request.data)
    const commands:Command[]=[]
    let resourceId:string|undefined
    if (request.tool==='import_texture') resourceId=await pool.image(bytes)
    else {
      const definition=await importModel(bytes,request.assetId,request.name,pool,id)
      commands.push({op:'define',definition})
      if (request.parent) commands.push({op:'instantiate',assetId:definition.id,parent:request.parent,position:request.position ?? [0,0,0]})
    }
    if (request.revision!==revision()) throw Error('Stale revision during import')
    if (pool.added.length) commands.unshift({op:'resources',resources:pool.added})
    const next=commands.length ? execute(session,commands,id) : session
    if (Date.now()>deadline) throw Error('Import timed out')
    const created=next.world.entities.filter(e=>!known.has(e.uid))
    return {...commit(next),resourceId,created,
      ...(request.tool==='import_model' ? {assetId:request.assetId,components:next.world.definitions.at(-1)!.components.map(c=>c.id)} : {})}
  }

  function apply(request: Operation, capture?:Capture,deadline=Infinity) {
    const { tool } = request
    const { entities } = session.world
    const metadata = { revision: revision(), canUndo: !!session.history.length }
    if (tool==='inspect_mesh') {
      const {resourceId,firstVertex=0,firstTriangle=0,count=128}=request
      const item=session.world.resources?.find(r=>r.id===resourceId)
      if (item?.type!=='triangles') throw Error('Unknown mesh resource')
      const {positions,indices,normals,uv}=unpackMesh(item.data)
      const xyz=(values:number[])=>values.slice(firstVertex*3,(firstVertex+count)*3)
      return {...metadata,resourceId,vertexCount:positions.length/3,triangleCount:indices.length/3,
        firstVertex,firstTriangle,positions:xyz(positions),normals:normals && xyz(normals),
        uv:uv?.slice(firstVertex*2,(firstVertex+count)*2),indices:indices.slice(firstTriangle*3,(firstTriangle+count)*3)}
    }
    if (tool==='render_diagnostics') {
      const w=session.world
      return {...metadata,frame:diagnostics.get(w) ?? null,budgets:{...limits,...w.budgets},
        stored:checkDefinitions(w.definitions,w.entities,w.resources,w.budgets),
        resources:w.resources?.map(r=>({id:r.id,type:r.type,...(r.type==='rgba' ? {width:r.width,height:r.height} : {})})) ?? []}
    }
    if (tool === 'inspect_terrain') {
      const t = session.world.terrain
      if (!t) throw Error('No terrain')
      return {...metadata,...inspectTerrain(t,request.at,request.regionUid)}
    }
    if (tool === 'capture_view') {
      if (request.revision !== undefined && request.revision !== revision()) throw Error('Stale revision')
      if (request.selectionRevision !== undefined && request.selectionRevision !== selectionRevision()) throw Error('Stale selection')
      if (!capture) throw Error('Viewport not ready')
      const target = request.selected && componentId && !request.componentIds
        ? { ...request,componentIds:[componentId] } : request
      return { ...metadata, selectionRevision:selectionRevision(), ...capture(target,session.world,selectedUids,componentId) }
    }
    if (tool === 'get_editor_context') {
      return { ...metadata, selectionRevision: selectionRevision(), ...editorContext(session.world, selectedUids,componentId) }
    }
    if (tool === 'inspect_world') return { ...metadata, world: session.world }
    const detail = (e: typeof entities[number]) => describe(session.world,e)
    if (tool === 'get_asset') {
      const definition = session.world.definitions.find(d => d.id === request.assetId)
      if (!definition) throw Error('Unknown asset')
      if (!request.componentId) return { ...metadata,definition }
      const component = resolveAsset(session.world.definitions,definition.id).components.find(p => p.id === request.componentId)
      if (!component) throw Error('Unknown component')
      return { ...metadata,component }
    }
    if (tool === 'list_assets') return { ...metadata,materials:Object.keys(finishes),
      custom:session.world.definitions.map(({ id,name,dimensions }) => ({ id,name,dimensions })),
      assets:Object.entries(assets).filter(([kind]) => kind !== 'custom').map(([kind,{ dimensions,pivot,color,material }]) =>
        ({ kind,dimensions,pivot,color,material,creatable:kind !== 'room' })) }
    if (tool === 'query_entities') {
      const { kind,name,tag,parent,ancestor,near,radius } = request
      const candidates = near ? nearby(session.world,near,radius!) : entities
      const results = candidates.filter(e => (!kind || e.kind === kind) && (!name || e.name === name)
        && (!tag || e.tags.includes(tag)) && (!parent || e.parent === parent)
        && (!ancestor || ancestry(session.world,e).some(a => a.uid === ancestor))).map(detail)
      return { ...metadata,entities:results }
    }
    if (tool === 'get_entity' || tool === 'list_children') {
      const entity = entities.find(e => e.uid === request.uid)
      if (!entity) throw Error('Unknown UID')
      return tool === 'get_entity' ? { ...metadata, entity:detail(entity) }
        : { ...metadata, children: entities.filter(e => e.parent === request.uid).map(detail) }
    }
    if (!('revision' in request) || request.revision !== revision()) {
      throw Error('Stale revision. Inspect the world again.')
    }
    if (tool==='import_model' || tool==='import_texture') return importBinary(request,deadline)
    if (tool === 'preview_landscape') {
      let n = 0
      const reserved = new Set([...known,...session.world.terrain?.regions.map(r=>r.uid) ?? []])
      const temporary = () => {
        while (reserved.has('preview-'+n)) n++
        return 'preview-'+n++
      }
      const {world} = execute(session,{op:'landscape',options:request.options},temporary)
      const site = world.terrain!.regions.at(-1)!
      const placements = world.entities.filter(e=>e.tags.includes('site:'+site.uid))
      if (request.view && !capture) throw Error('Viewport not ready')
      const render = request.view && capture ? capture({tool:'capture_view',view:request.view,regionUid:site.uid},
        session.world,selectedUids,componentId,world) : {}
      return {...metadata,preview:true,site,placements,...render}
    }
    if (tool === 'import_world') {
      const world = validate(request.world)
      if (JSON.stringify(world) === JSON.stringify(session.world)) return commit(session)
      return commit({ world, history:[...session.history.slice(-49),session.world] })
    }
    if (tool === 'undo') return commit(undo(session))
    if (request.selectionRevision !== undefined) {
      if (request.selectionRevision !== selectionRevision()) throw Error('Stale selection. Check editor context again.')
      const selected = new Set(selectedUids)
      for (const command of request.commands) {
        if (command.op === 'landscape' || command.op === 'terrain' || command.op === 'region' || command.op === 'update_region' ||
            command.op === 'map' || command.op === 'align_map' || command.op === 'brush')
          throw Error('Cannot scope geography to a selection')
        if (command.op==='budgets' || command.op==='resources' || command.op==='remove_resource' || command.op === 'environment' || command.op === 'material' || command.op === 'define' || command.op === 'replace' || command.op === 'component')
          throw Error('Cannot scope definition edits to a selection')
        const partEdit = command.op === 'instance_component' || command.op === 'reset_instance_component'
        if (componentId ? !partEdit || command.componentId !== componentId : partEdit)
          throw Error('Component is not selected. Check editor context again.')
        const targets = command.op === 'update' ? command.uids :
          [command.op === 'create' || command.op === 'instantiate' ? command.parent : command.uid]
        if (targets.some(uid => !selected.has(uid))) throw Error('Target is not selected. Ask for clarification.')
      }
    }
    const next = execute(session,request.commands,id)
    const created = next.world.entities.filter(e => !known.has(e.uid))
    const oldRegions = new Set(session.world.terrain?.regions.map(r=>r.uid))
    const regions = next.world.terrain?.regions.filter(r=>!oldRegions.has(r.uid))
    const result = commit(next)
    return {...result,...(regions?.length ? {createdRegions:regions} : {}),
      ...(created.length ? {created:created.map(e => describe(next.world,e))} : {})}
  }

  return {
    apply, revision,
    selection: () => selectedUids,
    component: () => componentId,
    select(uids: readonly string[], part?:string) {
      if (updateSelection(uids,part)) listeners.forEach(listener => listener())
    },
    snapshot: () => session,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    restore(input: unknown) {
      commit({ world: validate(input), history: [] })
    }
  }
}
