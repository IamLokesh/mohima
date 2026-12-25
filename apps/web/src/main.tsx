/// <reference types="vite/client" />
import { dimensions } from './artwork'
import type { Capture } from './capture'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { encodeBytes, resolveAsset, childrenByParent, construct, subtree, validate } from '@world/core'
import { tavern } from './tavern'
import { createLiveWorld } from './live'
import { loadDocument, saveDocument } from './storage'
import { ancestry } from './context'
import { parentOf, toggleUid, type Pick } from './picking'
import { Scene } from './Scene'
import './style.css'

async function initial() {
  const demo=new URLSearchParams(location.search).get('scene')
  if (demo === 'tavern') return { world: tavern(), status: 'Sample tables' }
  try {
    const saved = await loadDocument()
    return { world: saved ?? construct(), status: saved ? 'Loaded from browser' : 'New world' }
  } catch {
    return { world: construct(), status: 'Could not load save. Using a new room.' }
  }
}

const palette = { Crimson:'#ce382b', Gold:'#ffb823', Lime:'#84bc36', Teal:'#158481', Blue:'#3366ff', Plum:'#873d98' }

function App({start}:{start:Awaited<ReturnType<typeof initial>>}) {
  const frameRef = useRef<((region?:string|null)=>void)|undefined>(undefined)
  const capture = useRef<Capture | undefined>(undefined)
  const [live] = useState(() => createLiveWorld(start.world, crypto.randomUUID()))
  const session = useSyncExternalStore(live.subscribe, live.snapshot)
  const [status, setStatus] = useState(start.status)
  const { world } = session
  
  const uids = useSyncExternalStore(live.subscribe, live.selection)
  const selected = uids.length === 1 ? uids[0] : undefined
  const componentId = live.component()
  const entity = world.entities.find(e => e.uid === selected)
  const asset = entity?.assetId ? resolveAsset(world.definitions,entity.assetId) : undefined
  const override = entity?.componentOverrides?.find(p => p.id === componentId)
  const children = asset?.components.filter(p => p.parent === componentId) ?? []
  const chosen = new Set(uids)
  const targets = world.entities.filter(e => chosen.has(e.uid))
  const group = entity && !componentId ? subtree(world.entities,entity.uid) : []
  const tree = childrenByParent(world.entities)
  function rows(parent:string|null):typeof world.entities {
    return (tree.get(parent) ?? []).flatMap(e => [e,...rows(e.uid)])
  }
  function select(target?:Pick,toggle = false) {
    if (target && toggle) live.select(toggleUid(live.selection(),target.uid))
    else live.select(target ? [target.uid] : [],target?.componentId)
  }
  const parent = entity && (componentId || entity.parent) ? parentOf(world,{uid:entity.uid,componentId}) : null

  useEffect(() => {
    const hot = import.meta.hot
    if (!hot) return
    async function handle({ id, request, deadline }: {
      id: string, request: Parameters<typeof live.apply>[0], deadline: number
    }) {
      if (Date.now() > deadline) return
      try {
        const result = await live.apply(request,capture.current,deadline)
        if ('changed' in result && result.changed) setStatus('Operator edit · Unsaved changes')
        hot?.send('world:reply', { id, result })
      } catch (error) {
        hot?.send('world:reply', { id, error: String(error) })
      }
    }
    hot.on('world:request', handle)
    hot.send('world:ready', {})
    return () => hot.off('world:request', handle)
  }, [live])

  function paint(color: string) {
    if (!uids.length) return
    const result = live.apply({
      tool:'execute_batch', commands:[componentId && entity
        ? { op:'instance_component',uid:entity.uid,componentId,changes:{ color } }
        : { op:'update',uids:targets.map(e => e.uid),changes:{ color } }],
      revision: live.revision()
    })
    if ('changed' in result && result.changed) setStatus('Unsaved changes')
  }
  async function importFile(file:File) {
    const revision = live.revision()
    try {
      if (file.size > 48*1024*1024) throw Error('File too large')
      const world = validate(JSON.parse(await file.text()))
      live.apply({ tool:'import_world', revision, world })
      setStatus('Imported · Unsaved changes')
    } catch {
      setStatus('Import failed · Check file and retry')
    }
  }

  async function addFile(file:File) {
    const revision=live.revision()
    try {
      if (file.size>16777216) throw Error('File exceeds 16 MiB')
      const data=encodeBytes(new Uint8Array(await file.arrayBuffer()))
      const model=/\.gl(tf|b)$/i.test(file.name)
      const result=await live.apply(model ?
        {tool:'import_model',revision,data,assetId:crypto.randomUUID(),name:file.name.slice(0,128),
          parent:world.entities.find(e=>!e.parent)!.uid} : {tool:'import_texture',revision,data})
      if ('created' in result && result.created?.length) live.select([result.created[0].uid])
      setStatus(model ? 'Model added · F to frame' : 'Image ready in Resources')
    } catch (error) {
      setStatus(String(error).slice(0,95))
    }
  }

  async function importMap(file:File) {
    const revision = live.revision()
    try {
      if (!world.terrain || file.size>8*1024*1024 || !['image/png','image/jpeg'].includes(file.type)) throw Error()
      dimensions(new Uint8Array(await file.arrayBuffer()))
      const bitmap = await createImageBitmap(file)
      try {
        const scale = Math.min(1,512/Math.max(bitmap.width,bitmap.height))
        const canvas = document.createElement('canvas')
        const width = canvas.width = Math.max(1,Math.round(bitmap.width*scale))
        const height = canvas.height = Math.max(1,Math.round(bitmap.height*scale))
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(bitmap,0,0,width,height)
        const data = ctx.getImageData(0,0,width,height).data
        let raw = ''
        for (let i=0;i<data.length;i+=8192) raw += String.fromCharCode(...data.subarray(i,i+8192))
        const metresPerPixel = Math.max(world.terrain.size[0]/width,world.terrain.size[1]/height)
        live.apply({tool:'execute_batch',revision,commands:[{op:'map',reference:{
          width,height,rgba:btoa(raw),center:[0,0],yaw:0,opacity:.5,metresPerPixel
        }}]})
        setStatus('Map imported · Unsaved changes')
      } finally { bitmap.close() }
    } catch { setStatus('Map import failed') }
  }

  function exportFile() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(world)], { type:'application/json' }))
    link.download = 'world.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href),1000)
  }

  async function persist(write: boolean) {
    const revision=live.revision()
    try {
      if (write) {
        await saveDocument(world)
        if (revision!==live.revision()) return setStatus('Saved earlier revision · Unsaved changes')
        const url = new URL(location.href)
        url.searchParams.delete('scene')
        history.replaceState(null,'',url)
        setStatus('Saved in browser')
      } else {
        const restored = await loadDocument()
        if (revision!==live.revision()) return setStatus('World changed during load')
        if (!restored) return setStatus('No saved world yet')
        live.restore(restored)
        setStatus('Loaded from browser')
      }
    } catch {
      setStatus(write ? 'Save failed' : 'Could not read saved world')
    }
  }
  return <>
    <header><strong>◈ Mohima</strong><span role="status">{status}</span>
      <button disabled={!session.history.length} onClick={() => {
        live.apply({ tool: 'undo', revision: live.revision() })
        setStatus('Edit undone')
      }}>↶ Undo</button>
      <label className="import">Import<input type="file" accept=".json,application/json" onChange={event => {
        const file = event.target.files?.[0]
        if (file) void importFile(file)
        event.target.value = ''
      }}/></label>
      <button onClick={exportFile}>Export</button>
      <button onClick={() => persist(false)}>Load</button>
      <button className="primary" onClick={() => persist(true)}>Save</button>
    </header>
    <main>
      <section aria-label="3D viewport">
        <Scene componentId={componentId} frameRef={frameRef} capture={capture} world={world} uids={uids} select={select}/>
        <small>WASD fly · Q/E down/up · Shift fast · Right drag look · Wheel zoom · F frame</small>
      </section>
      <aside>
        <h1>{world.terrain?.name ?? world.entities.find(e => e.kind === 'room')!.name}</h1>
        {world.terrain && <>
          <p className="hint">{world.terrain.size.join(' × ')} m · Seed {world.terrain.seed}</p>
          <div className="actions">
            <button onClick={()=>frameRef.current?.(null)}>Overview · Home</button>
            <label className="import">Map<input type="file" accept="image/png,image/jpeg" onChange={e=>{
              const file = e.target.files?.[0]
              if (file) void importMap(file)
              e.target.value = ''
            }}/></label>
          </div>
          <details><summary>Regions ({world.terrain.regions.length})</summary>
            {world.terrain.regions.map(r=><button key={r.uid} className="row" onClick={()=>frameRef.current?.(r.uid)}>{r.name}</button>)}
          </details>
        </>}
        <details>
          <summary>Resources ({world.resources?.length ?? 0})</summary>
          <div className="actions">
            <label className="import">Add model or image<input type="file" accept=".gltf,.glb,.jpg,.jpeg,.png" onChange={event=>{
              const file=event.target.files?.[0]
              if (file) void addFile(file)
              event.target.value=''
            }}/></label>
          </div>
          <p className="hint">Embedded GLB / glTF · PNG / JPEG. Use image IDs in material maps.</p>
          {world.resources?.map(r=><code key={r.id}>{r.type==='rgba' ? r.width+' × '+r.height : 'Mesh'} · {r.id}</code>)}
          <button onClick={()=>{
            const d=live.apply({tool:'render_diagnostics'})
            if ('frame' in d && d.frame) {
              const f=d.frame
              setStatus(f.frameMs.toFixed(1)+' ms · '+f.calls+' calls · '+f.triangles+' tris · ~'+(f.estimatedBytes/1048576).toFixed(1)+' MiB')
            }
          }}>Measure frame</button>
        </details>
        <h2>Selection</h2>
        {uids.length > 0 ? <>
          <b>{componentId ?? entity?.name ?? (uids.length+' objects')}</b>
          {entity && <code>{componentId && entity.name+' · '}UID {entity.uid}</code>}
          <div className="actions">
            {parent && <button onClick={() => select(parent)}>↑ Parent</button>}
            {group.length > 1 && <button onClick={() => live.select(group.map(e => e.uid))}>Select group</button>}
            {entity?.kind === 'basket' && group.some(e => e.kind === 'apple') &&
              <button onClick={() => live.select(group.filter(e => e.kind === 'apple').map(e => e.uid))}>Select apples</button>}
            <button onClick={() => frameRef.current?.()}>Frame (F)</button>
            <button onClick={() => select()}>Clear</button>
          </div>
          <p>{componentId ? 'Colour this part on this instance' :
            uids.length > 1 ? 'Colour selected objects' : 'Change colour'}</p>
          <div>{Object.entries(palette).map(([label,color]) =>
            <button key={color} className="chip" title={label} aria-label={label}
              aria-pressed={componentId ? override?.color === color : targets.every(a=>a.color===color)}
              style={{background:color}} onClick={() => paint(color)}/>)}</div>
          {entity && override && <button onClick={() => {
            live.apply({tool:'execute_batch',revision:live.revision(),
              commands:[{op:'reset_instance_component',uid:entity.uid,componentId:override.id}]})
            setStatus('Unsaved changes')
          }}>Reset part</button>}
          {entity && children.length > 0 && <details key={entity.uid+'-'+componentId}>
            <summary>Components ({children.length})</summary>
            {children.map(part => <button key={part.id} className="row"
              onClick={() => select({uid:entity.uid,componentId:part.id})}>{part.id}</button>)}
          </details>}
        </> : <p>Click an object. Click again for a part.</p>}
        <p className="hint">Ctrl / ⌘ click to add or remove<br/>Ctrl + Shift click a part · Alt click for parent<br/>Left drag to orbit</p>
        <hr/>
        <h2>Scene · {world.entities.length} objects</h2>
        {rows(null).map(e =>
          <button key={e.uid} className="row" aria-pressed={chosen.has(e.uid)}
            style={{paddingLeft:12+16*ancestry(world,e).length}}
            onClick={event => select({uid:e.uid},event.ctrlKey || event.metaKey)}>
            {tree.has(e.uid) && '⌄ '}<i style={{background:e.color}}/>{e.name}
          </button>)}
      </aside>
    </main>
  </>
}

void initial().then(start=>createRoot(document.getElementById('root')!).render(<App start={start}/>))
