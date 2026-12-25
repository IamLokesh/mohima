import { Box3, Color, Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { decodeBytes, packMesh, type Definition, type MeshData, type Position, type Surface } from '@world/core'
import type { resourcePool } from './artwork'

type RecordData=Record<string,unknown>
function ensure(value:unknown,reason:string):asserts value {
  if (!value) throw Error('Invalid or unsupported glTF '+reason)
}
function record(value:unknown):RecordData {
  ensure(value && typeof value==='object' && !Array.isArray(value),'object')
  return value as RecordData
}
function list(value:unknown,limit=1024):unknown[] {
  if (value===undefined) return []
  ensure(Array.isArray(value) && value.length<=limit,'array')
  return value
}
function index(i:unknown,max=16777216) {
  ensure(typeof i==='number' && Number.isSafeInteger(i) && i>=0 && i<max,'index or length')
  return i
}
function scalar(x:unknown) {
  ensure(typeof x==='number' && Number.isFinite(x),'number')
  return x
}
function vector(value:unknown,n:number,defaults:number[] = []) {
  if (value===undefined && defaults.length) return defaults
  const v=list(value,n)
  ensure(v.length===n,'vector')
  return v.map(scalar)
}
function inline(uri:unknown) {
  ensure(typeof uri==='string' && /^data:(application\/(octet-stream|gltf-buffer)|image\/(png|jpeg));base64,/.test(uri),'external URI')
  return decodeBytes(uri.slice(uri.indexOf(',')+1))
}

function documentData(bytes:Uint8Array) {
  ensure(bytes.length>=4 && bytes.length<=16777216,'size')
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  let json=bytes
  let bin:Uint8Array|undefined
  if (view.getUint32(0,true)===0x46546c67) {
    ensure(bytes.length>=20 && view.getUint32(4,true)===2 && view.getUint32(8,true)===bytes.length,'GLB header')
    let offset=12
    function chunk(type:number) {
      ensure(offset+8<=bytes.length && view.getUint32(offset+4,true)===type,'GLB chunk')
      const length=view.getUint32(offset,true)
      offset+=8
      ensure(length%4===0 && offset+length<=bytes.length,'chunk length')
      const data=bytes.subarray(offset,offset+length)
      offset+=length
      return data
    }
    json=chunk(0x4e4f534a)
    if (offset<bytes.length) bin=chunk(0x004e4942)
    ensure(offset===bytes.length,'extra chunk')
  }
  const doc=record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(json)))
  ensure(record(doc.asset).version==='2.0' && !list(doc.extensionsRequired).length && !list(doc.extensionsUsed).length &&
    !list(doc.animations).length && !list(doc.skins).length,'version, extensions or animation')
  const buffers=list(doc.buffers,32).map((item,i)=>{
    const b=record(item)
    const data=b.uri===undefined && i===0 ? bin : inline(b.uri)
    const length=index(b.byteLength,16777217)
    ensure(data && length && length<=data.length && data.length-length<=(data===bin ? 3 : 0),'buffer')
    return data.subarray(0,length)
  })
  const views=list(doc.bufferViews).map(item=>{
    const v=record(item)
    const b=buffers[index(v.buffer,buffers.length)]
    const offset=index(v.byteOffset ?? 0),length=index(v.byteLength,16777217)
    const stride=index(v.byteStride ?? 0,253)
    ensure(!v.extensions && length && offset+length<=b.length && !(stride%4),'buffer view')
    return {bytes:b.subarray(offset,offset+length),stride,offset}
  })
  const accessors=list(doc.accessors)
  let decoded=0
  function read(i:unknown,kind:'VEC3'|'VEC2'|'SCALAR') {
    const a=record(accessors[index(i,accessors.length)])
    const v=views[index(a.bufferView,views.length)]
    const n=index(a.count,kind==='SCALAR' ? 300001 : 100001)
    const type=a.componentType
    const integer=kind==='SCALAR'
    ensure(n && !a.sparse && !a.normalized && a.type===kind &&
      (integer ? type===5121 || type===5123 || type===5125 : type===5126),'accessor')
    const size=type===5121 ? 1 : type===5123 ? 2 : 4
    const width=kind==='VEC3' ? 3 : kind==='VEC2' ? 2 : 1
    const step=v.stride || size*width
    const offset=index(a.byteOffset ?? 0)
    decoded+=n*width
    ensure(decoded<=3000000 && (!integer || !v.stride) && step>=width*size &&
      !(offset%size) && !((v.offset+offset)%size) && offset+step*(n-1)+width*size<=v.bytes.length,'accessor bounds')
    const data=new DataView(v.bytes.buffer,v.bytes.byteOffset,v.bytes.length)
    return Array.from({length:n*width},(_,j)=>{
      const k=offset+Math.floor(j/width)*step+j%width*size
      return !integer ? scalar(data.getFloat32(k,true)) : size===1 ? data.getUint8(k) :
        size===2 ? data.getUint16(k,true) : data.getUint32(k,true)
    })
  }
  return {doc,views,read}
}

function matrix(node:RecordData) {
  if (node.matrix!==undefined) {
    ensure(!node.translation && !node.scale && !node.rotation,'mixed transforms')
    const a=vector(node.matrix,16)
    ensure(!a[3] && !a[7] && !a[11] && a[15]===1,'perspective matrix')
    return new Matrix4().fromArray(a)
  }
  const q=new Quaternion().fromArray(vector(node.rotation,4,[0,0,0,1]))
  ensure(Math.abs(q.length()-1)<.001,'quaternion')
  return new Matrix4().compose(new Vector3().fromArray(vector(node.translation,3,[0,0,0])),q,
    new Vector3().fromArray(vector(node.scale,3,[1,1,1])))
}

export async function importModel(bytes:Uint8Array,assetId:string,name:string,pool:ReturnType<typeof resourcePool>,id:()=>string) {
  const {doc,views,read}=documentData(bytes)
  const images:string[]=[]
  for (const image of list(doc.images,32).map(record)) {
    ensure((image.uri===undefined)!==(image.bufferView===undefined),'image source')
    const data=image.uri!==undefined ? inline(image.uri) : views[index(image.bufferView,views.length)].bytes
    images.push(await pool.image(data))
  }
  const textures=list(doc.textures,64).map(t=>images[index(record(t).source,images.length)])
  const materials:Surface[]=list(doc.materials,32).map(raw=>{
    const m=record(raw)
    const p=record(m.pbrMetallicRoughness ?? {})
    const maps:NonNullable<Surface['maps']>={}
    function assign(channel:keyof typeof maps,info:unknown) {
      if (info===undefined) return
      const ref=record(info)
      ensure((ref.texCoord ?? 0)===0 && !ref.extensions,'UV set')
      maps[channel]=textures[index(ref.index,textures.length)]
    }
    assign('color',p.baseColorTexture)
    assign('normal',m.normalTexture)
    assign('metallic',p.metallicRoughnessTexture)
    assign('roughness',p.metallicRoughnessTexture)
    assign('occlusion',m.occlusionTexture)
    assign('emissive',m.emissiveTexture)
    const color=vector(p.baseColorFactor,4,[1,1,1,1])
    const glow=vector(m.emissiveFactor,3,[0,0,0])
    ensure([...color,...glow].every(v=>v>=0 && v<=1) && !m.extensions &&
      (m.doubleSided===undefined || typeof m.doubleSided==='boolean'),'material')
    const alpha=m.alphaMode ?? 'OPAQUE'
    ensure(alpha==='OPAQUE' || alpha==='BLEND' || alpha==='MASK','alpha')
    return {id:id(),type:'plain',color:'#'+new Color().fromArray(color).getHexString(),maps,
      roughness:scalar(p.roughnessFactor ?? 1),metalness:scalar(p.metallicFactor ?? 1),
      ...(m.normalTexture ? {normalStrength:scalar(record(m.normalTexture).scale ?? 1)} : {}),
      occlusionStrength:scalar(record(m.occlusionTexture ?? {}).strength ?? 1),
      emissive:'#'+new Color().fromArray(glow).getHexString(),doubleSided:m.doubleSided ?? false,
      opacity:alpha==='BLEND' ? color[3] : 1,alphaTest:alpha==='MASK' ? scalar(m.alphaCutoff ?? .5) : 0}
  })
  const nodes=list(doc.nodes,512).map(record)
  const scenes=list(doc.scenes,64).map(record)
  const meshes=list(doc.meshes,128).map(record)
  const visited=new Set<number>()
  const pieces:{id:string,mesh:MeshData,material:string,center:Vector3}[]=[]
  const bounds=new Box3()
  const fallback:Surface={id:id(),type:'plain',color:'#ffffff',roughness:1,metalness:1}
  let needsDefault=false
  function visit(i:unknown,parent:Matrix4,depth:number) {
    const key=index(i,nodes.length)
    ensure(!visited.has(key) && depth<=32,'node graph')
    visited.add(key)
    const node=nodes[key]
    const transform=parent.clone().multiply(matrix(node))
    const det=transform.determinant()
    ensure(Number.isFinite(det) && det && !node.extensions && node.skin===undefined && !node.weights,'transform')
    if (node.mesh!==undefined) {
      const source=meshes[index(node.mesh,meshes.length)]
      const normalsMatrix=new Matrix3().getNormalMatrix(transform)
      for (const part of list(source.primitives,128).map(record)) {
        ensure((part.mode ?? 4)===4 && !part.extensions && !part.targets && pieces.length<128,'static triangles')
        const attrs=record(part.attributes)
        const positions=read(attrs.POSITION,'VEC3')
        const indices=part.indices===undefined ? Array.from({length:positions.length/3},(_,j)=>j) : read(part.indices,'SCALAR')
        const uv=attrs.TEXCOORD_0===undefined ? undefined : read(attrs.TEXCOORD_0,'VEC2')
        const normals=attrs.NORMAL===undefined ? undefined : read(attrs.NORMAL,'VEC3')
        ensure(!normals || normals.length===positions.length,'normal length')
        ensure(!uv || uv.length*3===positions.length*2,'UV length')
        const box=new Box3()
        const v=new Vector3()
        for (let j=0;j<positions.length;j+=3) {
          v.fromArray(positions,j).applyMatrix4(transform).toArray(positions,j)
          box.expandByPoint(v)
          if (normals) v.fromArray(normals,j).applyNormalMatrix(normalsMatrix).toArray(normals,j)
        }
        if (det<0) for (let j=0;j<indices.length;j+=3) [indices[j],indices[j+1]]=[indices[j+1],indices[j]]
        if (uv) for (let j=1;j<uv.length;j+=2) uv[j]=1-uv[j]
        bounds.union(box)
        const center=box.getCenter(new Vector3())
        for (let j=0;j<positions.length;j+=3) v.fromArray(positions,j).sub(center).toArray(positions,j)
        const material=part.material===undefined ? fallback : materials[index(part.material,materials.length)]
        if (material===fallback) needsDefault=true
        ensure(uv || !Object.keys(material.maps ?? {}).length,'missing texture coordinates')
        pieces.push({id:id(),mesh:{positions,indices,uv,normals},material:material.id,center})
      }
    }
    for (const child of list(node.children,512)) visit(child,transform,depth+1)
  }
  const scene=scenes[index(doc.scene ?? 0,scenes.length)]
  for (const root of list(scene.nodes,512)) visit(root,new Matrix4(),0)
  ensure(pieces.length,'empty scene')
  if (needsDefault) materials.push(fallback)
  const origin=bounds.getCenter(new Vector3())
  origin.y=bounds.min.y
  const dimensions=bounds.getSize(new Vector3()).toArray().map(x=>Math.max(.01,x)) as Position
  const definition:Definition={id:assetId,name,dimensions,materials,components:pieces.map(piece=>({
    id:piece.id,position:piece.center.sub(origin).toArray(),material:piece.material,
    geometry:{type:'meshRef',resourceId:pool.intern({type:'triangles',data:packMesh(piece.mesh)})}
  }))}
  return definition
}
