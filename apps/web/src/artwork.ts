import { encodeBytes, type Resource } from '@world/core'

export function dimensions(bytes:Uint8Array) {
  const info = imageHeader(bytes)
  const {width,height} = info
  if (!width || !height || width>4096 || height>4096 || width*height>4194304) throw Error('Image decode budget')
  return info
}

function imageHeader(bytes:Uint8Array) {
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  if (v.getUint32(0)===0x89504e47 && v.getUint32(4)===0x0d0a1a0a && v.getUint32(12)===0x49484452)
    return {width:v.getUint32(16),height:v.getUint32(20),type:'image/png'}
  if (v.getUint16(0)===0xffd8) {
    let i=2
    while (i+9<bytes.length && bytes[i]===255) {
      const code=bytes[i+1]
      const length=v.getUint16(i+2)
      if (length<2) break
      if ([192,193,194].includes(code)) return {width:v.getUint16(i+7),height:v.getUint16(i+5),type:'image/jpeg'}
      i+=length+2
    }
  }
  throw Error('Expected PNG or JPEG')
}

type Payload = Omit<Extract<Resource,{type:'rgba'}>,'id'> | {type:'triangles',data:string}
export function resourcePool(existing:Resource[],id:()=>string) {
  const added:Resource[]=[]
  let pixels=0
  function intern(payload:Payload) {
    const match=[...existing,...added].find(r=>r.data===payload.data && r.type===payload.type &&
      (r.type!=='rgba' || payload.type==='rgba' && r.width===payload.width && r.height===payload.height))
    if (match) return match.id
    const resource={...payload,id:id()}
    added.push(resource)
    return resource.id
  }
  async function image(bytes:Uint8Array) {
    const {width,height,type}=dimensions(bytes)
    pixels+=width*height
    if (pixels>4194304) throw Error('Image decode budget')
    const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type}),{imageOrientation:'none',colorSpaceConversion:'none'})
    try {
      if (bitmap.width!==width || bitmap.height!==height) throw Error('Image size mismatch')
      const canvas=document.createElement('canvas')
      canvas.width=width
      canvas.height=height
      const ctx=canvas.getContext('2d')!
      ctx.drawImage(bitmap,0,0)
      const data=encodeBytes(new Uint8Array(ctx.getImageData(0,0,width,height).data.buffer))
      return intern({type:'rgba',width,height,data})
    } finally {
      bitmap.close()
    }
  }
  return {added,image,intern}
}
