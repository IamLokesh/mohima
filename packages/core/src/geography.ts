import { assets } from './assets'
import type { World } from './index'

export type XZ = [number,number]
export type Ground = 'grass'|'meadow'|'earth'|'sand'|'rock'|'snow'|'gravel'
export type Region = {
  uid:string, name:string, kind:'hill'|'mountain'|'valley'|'lake'|'plain'|'settlement'|'region',
  center:XZ, radius:number, height?:number, yaw?:number, surface?:Ground
}
export type Brush = { center:XZ, radius:number, raise?:number, flatten?:number, surface?:Ground }
export type ReferenceMap = {
  width:number,height:number,rgba:string,center:XZ,metresPerPixel:number,yaw:number,opacity:number
}
export type Terrain = {
  name:string, size:XZ, seed:number, base:number, relief:number, waterLevel:number,
  regions:Region[], edits:Brush[], reference?:ReferenceMap
}
export type GeoCommand =
  | {op:'terrain',terrain:Omit<Terrain,'regions'|'edits'|'reference'>}
  | {op:'region',region:Omit<Region,'uid'>}
  | {op:'update_region',uid:string,changes:Partial<Omit<Region,'uid'>>}
  | {op:'brush',edit:Brush,regionUid?:string}
  | {op:'place',uid:string,at:XZ,regionUid?:string,offset?:number,yaw?:number}
  | {op:'map',reference:ReferenceMap|null}
  | {op:'align_map',changes:Partial<Omit<ReferenceMap,'width'|'height'|'rgba'>>}

export function regionById(t:Terrain,uid:string) {
  const r = t.regions.find(r => r.uid === uid)
  if (!r) throw Error('Unknown geographic region')
  return r
}

// Positive yaw follows Three's right-handed rotation about +Y.
export function worldXZ(t:Terrain,point:XZ,uid?:string):XZ {
  const r = uid ? regionById(t,uid) : undefined
  const a = r?.yaw ?? 0
  const [x,z] = point
  const wx = x*Math.cos(a)+z*Math.sin(a)+(r?.center[0] ?? 0)
  const wz = z*Math.cos(a)-x*Math.sin(a)+(r?.center[1] ?? 0)
  if (Math.abs(wx)>t.size[0]/2 || Math.abs(wz)>t.size[1]/2) throw Error('Outside terrain')
  return [wx,wz]
}

export function localXZ(center:XZ,yaw:number,[x,z]:XZ):XZ {
  const u = x-center[0]
  const v = z-center[1]
  return [u*Math.cos(yaw)-v*Math.sin(yaw),v*Math.cos(yaw)+u*Math.sin(yaw)]
}

export function checkTerrain(t:Terrain,world:World) {
  const ids = new Set(world.entities.map(e => e.uid))
  const root = world.entities.find(e => !e.parent)!
  if (root.position.some(Boolean) || root.rotation.some(Boolean) || root.scale.some(v=>v!==1))
    throw Error('Geography requires an identity room root')
  for (const r of t.regions) {
    if (ids.has(r.uid)) throw Error('Duplicate region UID')
    if (r.height!==undefined && r.height<0 && ['mountain','hill','valley','lake'].includes(r.kind))
      throw Error('Rise or depth must be nonnegative')
    ids.add(r.uid)
    worldXZ(t,r.center)
  }
  for (const b of t.edits) {
    worldXZ(t,b.center)
    if ((b.raise !== undefined && b.flatten !== undefined) ||
        (b.raise === undefined && b.flatten === undefined && !b.surface)) throw Error('Invalid terrain edit')
  }
  const map = t.reference
  if (map) {
    const bytes = map.width*map.height*4
    const padding = (3-bytes%3)%3
    if (map.rgba.length !== Math.ceil(bytes/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(map.rgba) ||
        map.rgba.indexOf('=') !== (padding ? map.rgba.length-padding : -1)) throw Error('Invalid map pixels')
  }
  terrainIndex(t)
}

function smooth(v:number) {
  v = Math.min(1,Math.max(0,v))
  return v*v*(3-2*v)
}
function noise(seed:number,x:number,z:number) {
  function value(i:number,j:number) {
    let h = Math.imul(i,374761393)^Math.imul(j,668265263)^seed
    h = Math.imul(h^(h>>>13),1274126177)
    return ((h^(h>>>16))>>>0)/2147483648-1
  }
  const i = Math.floor(x)
  const j = Math.floor(z)
  const u = smooth(x-i)
  const v = smooth(z-j)
  return (1-v)*((1-u)*value(i,j)+u*value(i+1,j))+v*((1-u)*value(i,j+1)+u*value(i+1,j+1))
}

type Feature = Region|Brush
export type Cell = { x:number,z:number,features:Feature[] }
const indices = new WeakMap<Terrain,ReturnType<typeof buildIndex>>()
function buildIndex(t:Terrain) {
  const nx = Math.ceil(t.size[0]/128)
  const nz = Math.ceil(t.size[1]/128)
  const dx = t.size[0]/nx
  const dz = t.size[1]/nz
  const ix = (x:number) => Math.max(0,Math.min(nx-1,Math.floor(x/dx+nx/2)))
  const iz = (z:number) => Math.max(0,Math.min(nz-1,Math.floor(z/dz+nz/2)))
  const cells:Cell[] = Array.from({length:nx*nz},(_,i) => ({
    x:(i%nx-nx/2)*dx,z:(Math.floor(i/nx)-nz/2)*dz,features:[]
  }))
  let links = 0
  for (const f of [...t.regions,...t.edits]) {
    const [x,z] = f.center
    const r = f.radius+6
    for (let j=iz(z-r);j<=iz(z+r);j++) for (let i=ix(x-r);i<=ix(x+r);i++) {
      if (++links>8192) throw Error('Terrain index budget')
      cells[j*nx+i].features.push(f)
    }
  }
  return {cells,nx,nz,dx,dz,cell:(x:number,z:number) => cells[iz(z)*nx+ix(x)]}
}

export function terrainIndex(t:Terrain) {
  let index = indices.get(t)
  if (!index) {
    index = buildIndex(t)
    indices.set(t,index)
  }
  return index
}

export function sampleTerrain(t:Terrain,x:number,z:number) {
  const seed = t.seed
  const large = noise(seed,x/350,z/350)
  const medium = noise(seed+1,x/112,z/112)
  const small = noise(seed+2,x/36,z/36)
  const fine = noise(seed+3,x/12,z/12)
  const grain = noise(seed+4,x/4,z/4)
  let y = t.base+t.relief*(.65*large+.24*medium+.08*small+.025*fine+.005*grain)
  let surface:Ground|undefined
  for (const f of terrainIndex(t).cell(x,z).features) {
    const d = Math.hypot(x-f.center[0],z-f.center[1])/f.radius
    if (d>=1) continue
    const weight = smooth(1-d)
    if ('kind' in f) {
      switch (f.kind) {
        case 'hill': y += (f.height ?? 45)*weight; break
        case 'valley': y -= (f.height ?? 30)*weight; break
        case 'mountain': {
          const ridge = Math.abs(medium+.42*small+.17*fine+.06*grain)
          y += (f.height ?? 180)*weight*(1.06-.44*ridge)
          break
        }
        case 'lake': {
          const shore = smooth((1-d)*2.3+.65*weight*(medium+.3*small))
          y += (t.waterLevel-(f.height ?? 12)-y)*shore
          break
        }
        case 'plain': case 'settlement':
          y += ((f.height ?? t.base)-y)*smooth((1-d)*3)
      }
    } else if (f.flatten !== undefined) y += (f.flatten-y)*smooth((1-d)*3)
    else y += (f.raise ?? 0)*weight
    if (f.surface && d<.94) surface = f.surface
  }
  const altitude = y-t.waterLevel+small*8+fine*3
  const painted = surface!==undefined
  surface ??= y<t.waterLevel+1.8+fine ? 'sand' : altitude>238 ? 'snow' :
    altitude>132 ? 'rock' : medium+small*.6>.15 ? 'meadow' : 'grass'
  return {elevation:y,surface,painted,altitude,moisture:medium+.6*small,waterDepth:Math.max(0,t.waterLevel-y),tone:1+.14*medium+.12*small+.13*fine+.1*grain}
}

export function inspectTerrain(t:Terrain,at?:XZ,regionUid?:string) {
  const index = terrainIndex(t)
  const ref = t.reference
  const reference = ref && {width:ref.width,height:ref.height,center:ref.center,metresPerPixel:ref.metresPerPixel,yaw:ref.yaw,opacity:ref.opacity}
  const summary = {...t,reference,chunks:[index.nx,index.nz]}
  if (!at && !regionUid) return summary
  const [x,z] = worldXZ(t,at ?? [0,0],regionUid)
  const sample = sampleTerrain(t,x,z)
  const locations = t.regions.flatMap(r => {
    const local = localXZ(r.center,r.yaw ?? 0,[x,z])
    return Math.hypot(...local)<=r.radius ? [{uid:r.uid,local}] : []
  })
  const pixel = ref && localXZ(ref.center,ref.yaw,[x,z]).map((v,i)=>v/ref.metresPerPixel+(i ? ref.height : ref.width)/2)
  return {...summary,sample:{...sample,worldPosition:[x,sample.elevation,z],locations,pixel}}
}

export function geoEdit(world:World,c:GeoCommand,id:()=>string):World {
  if (c.op==='terrain') {
    if (world.terrain) throw Error('Terrain already exists')
    return {...world,terrain:{...c.terrain,regions:[],edits:[]}}
  }
  const t = world.terrain
  if (!t) throw Error('Create terrain first')
  switch (c.op) {
    case 'region': return {...world,terrain:{...t,regions:[...t.regions,{...c.region,uid:id()}]}}
    case 'update_region': {
      const target = regionById(t,c.uid)
      if (!Object.keys(c.changes).length) throw Error('Empty region change')
      return {...world,terrain:{...t,regions:t.regions.map(r=>r===target ? {...r,...c.changes} : r)}}
    }
    case 'brush': {
      const center = worldXZ(t,c.edit.center,c.regionUid)
      return {...world,terrain:{...t,edits:[...t.edits,{...c.edit,center}]}}
    }
    case 'map': {
      const terrain = {...t}
      if (c.reference) terrain.reference = c.reference
      else delete terrain.reference
      return {...world,terrain}
    }
    case 'align_map':
      if (!t.reference || !Object.keys(c.changes).length) throw Error('Map and alignment required')
      return {...world,terrain:{...t,reference:{...t.reference,...c.changes}}}
    case 'place': {
      const e = world.entities.find(e=>e.uid===c.uid)
      if (!e || e.parent!==world.entities.find(r=>!r.parent)!.uid) throw Error('Place a top-level object or assembly')
      const [x,z] = worldXZ(t,c.at,c.regionUid)
      const {elevation,waterDepth} = sampleTerrain(t,x,z)
      if (waterDepth) throw Error('Placement under water')
      const pivot = assets[e.kind].pivot*e.dimensions[1]*e.scale[1]
      const yaw = c.yaw === undefined ? e.rotation[1] : (c.regionUid ? regionById(t,c.regionUid).yaw ?? 0 : 0)+c.yaw
      return {...world,entities:world.entities.map(item=>item===e ?
        {...e,position:[x,elevation+pivot+(c.offset ?? 0),z],rotation:[e.rotation[0],yaw,e.rotation[2]]} : item)}
    }
  }
}
