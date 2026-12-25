import { DoubleSide, FrontSide, MirroredRepeatWrapping, ClampToEdgeWrapping, SRGBColorSpace, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, Vector2, type MeshStandardMaterial, type Texture } from 'three'
import { decodeBytes, type Resource, textureKey, type Surface } from '@world/core'
import { finishFor } from './geometry'

const size = 256
const tau = 2*Math.PI

// Periodic value noise. Lattice wrapping keeps all octaves continuous across UV seams.
function noise(seed:number) {
  function hash(x:number,y:number) {
    let n = Math.imul(x,374761393) ^ Math.imul(y,668265263) ^ seed
    n = Math.imul(n ^ (n >>> 13),1274126177)
    return ((n ^ (n >>> 16)) >>> 0)/4294967296
  }
  function smooth(t:number) { return t*t*(3-2*t) }
  return (u:number,v:number,nx:number,ny=nx) => {
    const x = u*nx
    const y = v*ny
    const i = Math.floor(x)
    const j = Math.floor(y)
    const a = smooth(x-i)
    const b = smooth(y-j)
    const x0 = (i%nx+nx)%nx
    const y0 = (j%ny+ny)%ny
    const x1 = (x0+1)%nx
    const y1 = (y0+1)%ny
    return (1-b)*((1-a)*hash(x0,y0)+a*hash(x1,y0))+b*((1-a)*hash(x0,y1)+a*hash(x1,y1))
  }
}

function tile(bytes:Uint8ClampedArray,s:Surface) {
  const map = new DataTexture(new Uint8Array(bytes.buffer),size,size)
  map.wrapS = map.wrapT = s.wrap==='clamp' ? ClampToEdgeWrapping : s.wrap==='mirror' ? MirroredRepeatWrapping : RepeatWrapping
  map.magFilter = LinearFilter
  map.minFilter = LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.repeat.fromArray(s.textureScale ?? [1,1])
  map.center.set(.5,.5)
  map.rotation = s.orientation ?? 0
  map.offset.fromArray(s.offset ?? [0,0])
  map.needsUpdate = true
  return map
}

function generate(s:Surface) {
  const {weathering=0,variation=0,imperfections=0,normalStrength=0,bumpStrength=0} = s
  const sample = noise(Math.imul(s.seed ?? 0,2654435761))
  const pixels = new Uint8ClampedArray(size*size*4)
  const relief = new Float32Array(size*size)
  const micro = new Float32Array(size*size)
  for (let i=0;i<relief.length;i++) {
    const u = (i%size)/size
    const v = Math.floor(i/size)/size
    const field = sample(u,v,5)
    const chips = sample(u,v,23)
    const grit = sample(u,v,91)
    const dust = sample(u,v,256)
    const mottling = .53*field+.27*chips+.14*grit+.06*dust
    const pit = Math.max(0,(.25-grit)*4)
    const stain = weathering*Math.max(0,.54-mottling)*1.9
    let h = .5
    switch (s.type) {
      case 'wood': {
        const x = u+.035*(sample(u,v,6,2)-.5)+.009*(sample(u,v,20,4)-.5)
        const rings = Math.pow(.5+.5*Math.sin(tau*17*x+field*6),5)
        h = .23+.59*sample(x,v,107,5)+.29*sample(x,v,37,3)-.34*rings
        break
      }
      case 'stone': h = .6*mottling+.24*grit+.16*dust+.15*Math.abs(2*chips-1); break
      case 'plaster': h = .48+.17*(grit-.5)+.16*(dust-.5)-.35*imperfections*pit; break
      case 'slate': h = .48*mottling+.34*sample(u,v+.03*field,7,65)+.18*grit; break
      case 'metal': h = .44+.22*sample(u,v,4,178)-.16*imperfections*pit; break
      case 'marble': h = .78-.62*Math.pow(.5+.5*Math.sin(tau*(u*2+v)+field*6),10); break
    }
    const wear = imperfections*(.17*(dust-.5)-.4*pit)
    const tone = .77+.79*(h-.5)+variation*(mottling-.5)+wear-stain
    const oxide = s.type === 'metal' ? stain : 0
    pixels[i*4] = 255*(tone+oxide*.6)
    pixels[i*4+1] = 255*(tone-.04*stain)
    pixels[i*4+2] = 255*(tone-.18*stain-.3*oxide)
    pixels[i*4+3] = 255
    relief[i] = h-stain
    micro[i] = wear+.12*(dust-.5)+.3*(grit-.5)
  }
  const map = tile(pixels,s)
  if (!normalStrength && !bumpStrength) return {map}
  // Three gives tangent normals precedence over bump maps. Blend height gradients
  // into one tangent normal when both controls are active.
  const detail = new Uint8ClampedArray(pixels.length)
  const height = (i:number) => normalStrength*relief[i]+bumpStrength*micro[i]
  for (let i=0;i<relief.length;i++) {
    if (normalStrength) {
      const x = 3*(height(i%size ? i-1 : i+size-1)-height(i%size === size-1 ? i-size+1 : i+1))
      const y = 3*(height((i+relief.length-size)%relief.length)-height((i+size)%relief.length))
      const k = 127.5/Math.hypot(x,y,1)
      detail[i*4] = 127.5+x*k
      detail[i*4+1] = 127.5+y*k
      detail[i*4+2] = 127.5+k
    } else detail[i*4] = 255*(.5+micro[i])
    detail[i*4+3] = 255
  }
  return normalStrength ? {map,normalMap:tile(detail,s),normalScale:new Vector2(1,1)}
    : {map,bumpMap:tile(detail,s),bumpScale:bumpStrength*.06}
}

export class Surfaces {
  private recipes = new Map<string,ReturnType<typeof generate>>()

  private artwork = new Map<string,DataTexture>()

  private map(id:string,s:Surface,resources:Resource[],srgb:boolean) {
    const key=JSON.stringify([id,s.textureScale,s.orientation,s.offset,s.wrap,srgb])
    let map=this.artwork.get(key)
    if (map) return map
    const r=resources.find(r=>r.id===id)
    if (r?.type!=='rgba') throw Error('Missing texture')
    map=new DataTexture(decodeBytes(r.data),r.width,r.height)
    if (srgb) map.colorSpace=SRGBColorSpace
    map.flipY=true
    map.wrapS=map.wrapT=s.wrap==='clamp' ? ClampToEdgeWrapping : s.wrap==='mirror' ? MirroredRepeatWrapping : RepeatWrapping
    map.minFilter=LinearMipmapLinearFilter
    map.magFilter=LinearFilter
    map.generateMipmaps=true
    map.center.set(.5,.5)
    map.repeat.fromArray(s.textureScale ?? [1,1])
    map.rotation=s.orientation ?? 0
    map.offset.fromArray(s.offset ?? [0,0])
    map.needsUpdate=true
    this.artwork.set(key,map)
    return map
  }

  finish(s:Surface,resources:Resource[]=[]) {
    const base=this.procedural(s)
    const {maps={},opacity=1}=s
    const read=(id?:string,srgb=false)=>id ? this.map(id,s,resources,srgb) : null
    const strength=s.normalStrength ?? 1
    return {...base,opacity,transparent:opacity<1,depthWrite:opacity===1,alphaTest:s.alphaTest ?? 0,
      side:s.doubleSided ? DoubleSide : FrontSide,
      map:read(maps.color,true) ?? base.map,
      ...(maps.normal ? {normalMap:read(maps.normal),normalScale:new Vector2(strength,strength)} : {}),
      aoMap:read(maps.occlusion),aoMapIntensity:s.occlusionStrength ?? 1,
      roughnessMap:read(maps.roughness),metalnessMap:read(maps.metallic),
      emissiveMap:read(maps.emissive,true) ?? base.emissiveMap,
      emissive:s.emissive ?? (maps.emissive ? '#ffffff' : base.emissive),emissiveIntensity:s.emissiveIntensity ?? 1}
  }

  private procedural(s:Surface) {
    const key = textureKey(s)
    const base = finishFor(s)
    if (!key) return base
    let maps = this.recipes.get(key)
    if (!maps) {
      maps = generate(s)
      this.recipes.set(key,maps)
    }
    return {...base,...maps,emissiveMap:null,emissive:'#000000'}
  }

  sweep(materials:Iterable<MeshStandardMaterial> = []) {
    const live = new Set<Texture|null>()
    for (const m of materials) {
      for (const t of [m.map,m.emissiveMap,m.normalMap,m.aoMap,m.roughnessMap,m.metalnessMap]) live.add(t)
    }
    for (const [key,map] of this.artwork) if (!live.has(map)) {
      map.dispose()
      this.artwork.delete(key)
    }
    for (const [key,maps] of this.recipes) if (!live.has(maps.map)) {
      maps.map.dispose()
      maps.normalMap?.dispose()
      maps.bumpMap?.dispose()
      this.recipes.delete(key)
    }
  }
}
