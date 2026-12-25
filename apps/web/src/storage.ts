import { validate, type World } from '@world/core'

const key = 'world-studio.room.v1'
export function save(world: World, storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(key, JSON.stringify(world))
}
export function load(storage: Pick<Storage, 'getItem'> = localStorage): World | null {
  const raw = storage.getItem(key)
  return raw === null ? null : validate(JSON.parse(raw))
}

// A small pointer preserves the synchronous legacy slot while large documents
// use a single atomic IndexedDB record. Export is always a self-contained JSON file.
const pointer = 'world-studio.indexed.v1'
function documentStore(write?:World) {
  return new Promise<World|undefined>((resolve,reject)=>{
    const open=indexedDB.open('world-studio',1)
    open.onupgradeneeded=()=>open.result.createObjectStore('documents')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result
      const tx=db.transaction('documents',write ? 'readwrite' : 'readonly')
      const store=tx.objectStore('documents')
      const request=write ? store.put(write,'current') : store.get('current')
      tx.oncomplete=()=>resolve(write ? undefined : request.result)
      tx.onabort=()=>reject(tx.error)
      db.close()
    }
  })
}

export async function saveDocument(world:World) {
  if (JSON.stringify(world).length<2000000) {
    try {
      save(world)
      return
    } catch { /* use the larger store when the origin is near its quota */ }
  }
  await documentStore(world)
  localStorage.setItem(key,pointer)
}

export async function loadDocument() {
  if (localStorage.getItem(key)!==pointer) return load()
  return validate(await documentStore())
}
