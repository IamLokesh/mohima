import type { Position } from './assets'

export type MeshData = {positions:number[],indices:number[],uv?:number[],normals?:number[]}
export type Resource =
  | {id:string,type:'rgba',width:number,height:number,data:string}
  | {id:string,type:'triangles',data:string}
export type Budgets = {texturePixels?:number,triangles?:number,resourceBytes?:number}
export const limits = {texturePixels:4194304,triangles:750000,resourceBytes:16777216}

export type LightSpec = {
  id:string,color:string,intensity:number,position:Position,shadow?:boolean
} & ({type:'directional',target:Position} | {type:'point',distance:number} |
  {type:'spot',target:Position,distance:number,angle:number,penumbra?:number})

export type Cinema = {
  showRoom?:boolean
  lights?:LightSpec[], fog?:{color:string,density:number},
  toneMapping?:'none'|'linear'|'aces'|'neutral',exposure?:number,
  bloom?:{strength:number,threshold:number,radius:number},
  occlusion?:{radius:number,intensity:number,samples?:number},
  resolutionScale?:number,shadowFilter?:'basic'|'pcf'|'soft'
}

export function checkLights(lights:LightSpec[]) {
  if (new Set(lights.map(l=>l.id)).size!==lights.length) throw Error('Duplicate light ID')
  if (lights.reduce((n,l)=>n+(l.shadow ? l.type==='point' ? 6 : 1 : 0),0)>8) throw Error('Shadow budget')
  for (const l of lights) {
    if (l.type!=='point' && l.target.every((v,i)=>v===l.position[i])) throw Error('Invalid light direction')
  }
}

export function encodeBytes(bytes:Uint8Array) {
  const parts:string[] = []
  for (let i=0;i<bytes.length;i+=16384) parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)))
  return btoa(parts.join(''))
}

export function decodeBytes(data:string) {
  if (!data || data.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) throw Error('Invalid base64')
  const raw = atob(data)
  if (btoa(raw)!==data) throw Error('Noncanonical base64')
  const bytes = new Uint8Array(raw.length)
  for (let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i)
  return bytes
}

export function checkMesh({positions,indices,uv,normals}:MeshData) {
  const n = positions.length/3
  if (!Number.isInteger(n) || n<3 || n>100000 || indices.length%3 || indices.length<3 || indices.length>300000 ||
      uv && uv.length!==2*n || normals && normals.length!==3*n ||
      [positions,uv,normals].some(a=>a?.some(x=>!Number.isFinite(x) || Math.abs(x)>10000)) ||
      indices.some(i=>!Number.isInteger(i) || i<0 || i>=n)) throw Error('Invalid mesh attributes or index')
  if (normals) for (let i=0;i<normals.length;i+=3) {
    const length=Math.hypot(normals[i],normals[i+1],normals[i+2])
    if (Math.abs(length-1)>.01) throw Error('Expected unit normals')
  }
  for (let i=0;i<indices.length;i+=3) {
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3
    const x=positions[b]-positions[a],y=positions[b+1]-positions[a+1],z=positions[b+2]-positions[a+2]
    const u=positions[c]-positions[a],v=positions[c+1]-positions[a+1],w=positions[c+2]-positions[a+2]
    if (!Math.hypot(y*w-z*v,z*u-x*w,x*v-y*u)) throw Error('Degenerate mesh triangle')
  }
  return indices.length/3
}

// Little-endian vertex count, index count, attribute flags, then tightly packed arrays.
export function packMesh(mesh:MeshData) {
  checkMesh(mesh)
  const {positions,indices,uv,normals}=mesh
  const data=new DataView(new ArrayBuffer(4*(3+positions.length+indices.length+(uv?.length ?? 0)+(normals?.length ?? 0))))
  data.setUint32(0,positions.length/3,true)
  data.setUint32(4,indices.length,true)
  data.setUint32(8,(uv ? 1 : 0)+(normals ? 2 : 0),true)
  let offset=12
  for (const values of [positions,uv,normals]) for (const value of values ?? []) {
    data.setFloat32(offset,value,true)
    offset+=4
  }
  for (const value of indices) {
    data.setUint32(offset,value,true)
    offset+=4
  }
  return encodeBytes(new Uint8Array(data.buffer))
}

export function unpackMesh(encoded:string):MeshData {
  const data=new DataView(decodeBytes(encoded).buffer)
  if (data.byteLength<12) throw Error('Truncated mesh')
  const n=data.getUint32(0,true),m=data.getUint32(4,true),flags=data.getUint32(8,true)
  const length=4*(3+n*(3+(flags&1 ? 2 : 0)+(flags&2 ? 3 : 0))+m)
  if (flags>3 || n>100000 || m>300000 || length!==data.byteLength) throw Error('Invalid mesh header')
  let i=8
  const floats=(count:number)=>Array.from({length:count},()=>data.getFloat32(i+=4,true))
  return {positions:floats(3*n),uv:flags&1 ? floats(2*n) : undefined,normals:flags&2 ? floats(3*n) : undefined,
    indices:Array.from({length:m},()=>data.getUint32(i+=4,true))}
}

// Validation retains only the counts. No decoded arrays are retained by the core.
const counts=new WeakMap<Resource,{data:string,type:Resource['type'],count:number}>()
function validatedCount(r:Resource) {
  const cached=counts.get(r)
  if (cached && cached.data===r.data && cached.type===r.type) return cached.count
  const count=r.type==='rgba' ? decodeBytes(r.data).length : checkMesh(unpackMesh(r.data))
  counts.set(r,{data:r.data,type:r.type,count})
  return count
}

export function inspectResources(resources:Resource[]=[],settings:Budgets={}) {
  const budget={...limits,...settings}
  let bytes=0,pixels=0,triangles=0
  const data=new Map<string,Set<string>>()
  const meshCosts=new Map<string,number>()
  const images=new Map<string,number>()
  for (const r of resources) {
    bytes+=3*r.data.length/4-(r.data.endsWith('==') ? 2 : r.data.endsWith('=') ? 1 : 0)
    if (bytes>budget.resourceBytes) throw Error('Binary resource budget')
    const format=r.type==='rgba' ? r.width+'x'+r.height : r.type
    if (data.get(r.data)?.has(format) || images.has(r.id) || meshCosts.has(r.id)) throw Error('Duplicate resource')
    if (!data.has(r.data)) data.set(r.data,new Set())
    data.get(r.data)!.add(format)
    if (r.type==='rgba') {
      pixels+=r.width*r.height
      if (pixels>budget.texturePixels) throw Error('Texture pixel budget')
      if (validatedCount(r)!==4*r.width*r.height) throw Error('Invalid RGBA resource')
      images.set(r.id,r.width*r.height)
    } else {
      const count=validatedCount(r)
      meshCosts.set(r.id,count)
      triangles+=count
    }
  }
  return {budget,bytes,pixels,triangles,images,meshCosts}
}
