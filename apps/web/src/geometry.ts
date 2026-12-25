import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { chamfer } from './chamfer'
import {
  BufferGeometry, Float32BufferAttribute, PlaneGeometry, BoxGeometry, CatmullRomCurve3, ConeGeometry, CylinderGeometry, DataTexture, ExtrudeGeometry,
  LinearFilter, OctahedronGeometry, RepeatWrapping, Shape, SphereGeometry, LatheGeometry,
  TubeGeometry, Vector2, Vector3
} from 'three'
import { TessellateModifier } from 'three/examples/jsm/modifiers/TessellateModifier.js'
import { unpackMesh, type Geometry, type Surface, type Resource } from '@world/core'

export function geometryFor(shape:Geometry,resources:Resource[]=[]) {
  switch (shape.type) {
    case 'meshRef':
    case 'mesh': {
      const data=shape.type==='mesh' ? shape : unpackMesh(resources.find(r=>r.id===shape.resourceId)!.data)
      const g=new BufferGeometry()
      g.setAttribute('position',new Float32BufferAttribute(data.positions,3))
      g.setIndex(data.indices)
      if (data.uv) g.setAttribute('uv',new Float32BufferAttribute(data.uv,2))
      else {
        const uv:number[]=[]
        for (let i=0;i<data.positions.length;i+=3) uv.push(data.positions[i],data.positions[i+1])
        g.setAttribute('uv',new Float32BufferAttribute(uv,2))
      }
      if (data.normals) g.setAttribute('normal',new Float32BufferAttribute(data.normals,3))
      else g.computeVertexNormals()
      return g
    }
    case 'relief': {
      const g=new PlaneGeometry(1,1,shape.columns-1,shape.rows-1)
      shape.heights.forEach((h,i)=>g.attributes.position.setZ(i,h))
      g.computeVertexNormals()
      return g
    }
    case 'sweep': {
      const profile=new Shape(shape.profile.map(p=>new Vector2(...p)))
      const path=new CatmullRomCurve3(shape.path.map(p=>new Vector3(...p)))
      return new ExtrudeGeometry(profile,{steps:shape.steps,extrudePath:path,bevelEnabled:false})
    }
    case 'box':
      if (!shape.bevel) return new BoxGeometry()
      return shape.edge === 'chamfer' ? chamfer(shape.bevel) : new RoundedBoxGeometry(1,1,1,1,shape.bevel)
    case 'sphere': return new SphereGeometry(.5,24,12)
    case 'cone': return new ConeGeometry(.5,1,24)
    case 'cylinder': return new CylinderGeometry(.5,.5,1,32)
    case 'octahedron': return new OctahedronGeometry(.5)
    case 'lathe': return new LatheGeometry(shape.profile.map(([r,y]) => new Vector2(r,y)),32)
    case 'tube': {
      const curve = new CatmullRomCurve3(shape.path.map(p => new Vector3(...p)))
      return new TubeGeometry(curve,Math.max(16,shape.path.length*3),shape.radius,12)
    }
    case 'extrude': {
      const path = new Shape()
      path.moveTo(...shape.start)
      for (const { controls,to } of shape.segments) {
        if (controls) path.bezierCurveTo(...controls[0],...controls[1],...to)
        else path.lineTo(...to)
      }
      path.closePath()
      const b = shape.bevel ?? 0
      const blank = new ExtrudeGeometry(path,{ depth:shape.depth-2*b,bevelEnabled:b>0,
        bevelThickness:b,bevelSize:b,bevelOffset:-b,bevelSegments:1,curveSegments:12 })
      if (b) blank.translate(0,0,b)
      if (!shape.bend) return blank
      const mesh = new TessellateModifier(.12,6).modify(blank)
      const points = mesh.attributes.position
      for (let i=0;i<points.count;i++) points.setZ(i,points.getZ(i)+shape.bend*points.getX(i)**2)
      mesh.computeVertexNormals()
      return mesh
    }
  }
}

// A fixed set of tileable CPU textures shared across every document.
function texture(sample:(u:number,v:number,grain:number)=>number) {
  const size = 256
  const pixels = new Uint8ClampedArray(size*size*4)
  for (let i=0;i<size*size;i++) {
    const grain = Math.sin(i*137.13)*43758.5453
    const value = 255*sample(2*Math.PI*(i%size)/size,2*Math.PI*Math.floor(i/size)/size,grain-Math.floor(grain))
    pixels.set([value,value,value,255],i*4)
  }
  const map = new DataTexture(new Uint8Array(pixels.buffer),size,size)
  map.wrapS = map.wrapT = RepeatWrapping
  map.magFilter = map.minFilter = LinearFilter
  map.needsUpdate = true
  return map
}

const { sin,cos } = Math
const maps = {
  wood:texture((u,v,g) => .71+.13*sin(u*19+2*cos(v)+sin(4*u+v))+.14*g),
  stone:texture((u,v,g) => .58+.26*g+.09*cos(7*u+sin(9*v))+.06*sin(13*v+2*cos(u*14))),
  metal:texture((_u,v,g) => .92+.04*sin(v*83)+.04*g),
  marble:texture((u,v,g) => {
    const vein = sin(2*u+v+sin(2*v+sin(u))+.15*sin(12*u+4*v)+.04*sin(35*v+u))
    return Math.exp(-Math.abs(vein)*17)*(.7+.3*g)
  })
}

export function finishFor(surface:Surface) {
  const type = surface.type
  const metal = type === 'metal'
  return {
    roughness:surface.roughness ?? (metal || type === 'marble' ? .25 : .72),
    metalness:surface.metalness ?? (metal ? .48 : 0),
    map:type === 'wood' || type === 'stone' || type === 'metal' ? maps[type] : null,
    emissiveMap:type === 'marble' ? maps.marble : null,
    emissive:type === 'marble' ? '#666879' : '#000000'
  }
}

let users = 0
export function retainTextures() {
  users++
  return () => {
    if (!--users) for (const map of Object.values(maps)) map.dispose()
  }
}
