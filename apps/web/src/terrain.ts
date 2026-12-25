import {
  Box3, Color, DataTexture, LinearMipmapLinearFilter, RepeatWrapping, Float32BufferAttribute, Group, LinearFilter,
  Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, SRGBColorSpace, Vector3
} from 'three'
import { localXZ, sampleTerrain, terrainIndex, type Cell, type Ground, type ReferenceMap, type Region, type Terrain } from '@world/core'

const palette:Record<Ground,Color> = {
  grass:new Color('#476e43'),meadow:new Color('#9c9d54'),earth:new Color('#846547'),
  rock:new Color('#827972'),snow:new Color('#f1f4fa'),gravel:new Color('#aca08c'),sand:new Color('#d7bd89')
}

export function regionBounds(t:Terrain,r?:Region) {
  const [x,z] = r?.center ?? [0,0]
  const rx = r?.radius ?? t.size[0]/2
  const rz = r?.radius ?? t.size[1]/2
  const b = new Box3()
  function include(wx:number,wz:number) {
    if (Math.abs(wx)>t.size[0]/2 || Math.abs(wz)>t.size[1]/2) return
    const height = Math.max(t.waterLevel,sampleTerrain(t,wx,wz).elevation)
    b.expandByPoint(new Vector3(wx,height,wz))
  }
  const steps = r ? 6 : 16
  for (let j=-steps;j<=steps;j++) for (let i=-steps;i<=steps;i++) include(x+rx*i/steps,z+rz*j/steps)
  for (const {center:[u,v]} of [...t.regions,...t.edits]) {
    if (Math.abs(u-x)<=rx && Math.abs(v-z)<=rz) include(u,v)
  }
  return b
}

function groundDetail() {
  const bytes = new Uint8ClampedArray(256*256*4)
  for (let i=0;i<256*256;i++) {
    const u = i%256*Math.PI/128
    const v = Math.floor(i/256)*Math.PI/128
    const noise = Math.sin(i*123.7)*43183.68
    const value = 200+22*Math.sin(6*u+Math.sin(v*9)+2*Math.cos(3*v))*Math.cos(8*v+Math.sin(u*5))
      +15*Math.sin(21*v+2*Math.cos(u*25))*Math.sin(17*u)+75*(noise-Math.floor(noise)-.5)
    bytes.set([value,value,value,255],i*4)
  }
  const map = new DataTexture(new Uint8Array(bytes.buffer),256,256)
  map.wrapS = map.wrapT = RepeatWrapping
  map.generateMipmaps = true
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.needsUpdate = true
  return map
}

function overlay(ref:ReferenceMap) {
  const {width,height} = ref
  const bytes = Uint8Array.from(atob(ref.rgba),c=>c.charCodeAt(0))
  // Transparent border prevents the edge texel repeating outside map bounds.
  const padded = new Uint8Array((width+2)*(height+2)*4)
  for (let y=0;y<height;y++) padded.set(bytes.subarray(y*width*4,(y+1)*width*4),((y+1)*(width+2)+1)*4)
  const map = new DataTexture(padded,width+2,height+2)
  map.channel = 1
  map.colorSpace = SRGBColorSpace
  map.magFilter = map.minFilter = LinearFilter
  map.needsUpdate = true
  return new MeshBasicMaterial({map,transparent:true,opacity:ref.opacity,depthWrite:false,
    polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,toneMapped:false})
}

function mapUV(g:PlaneGeometry,ref:ReferenceMap) {
  const {position} = g.attributes
  const uv = new Float32BufferAttribute(new Float32Array(position.count*2),2)
  g.setAttribute('uv1',uv)
  for (let i=0;i<position.count;i++) {
    const [x,z] = localXZ(ref.center,ref.yaw,[position.getX(i),position.getZ(i)])
    uv.setXY(i,.5+x/ref.metresPerPixel/(ref.width+2),.5+z/ref.metresPerPixel/(ref.height+2))
  }
  uv.needsUpdate = true
}

function distanceLevel(t:Terrain,c:Cell,eye:Vector3) {
  const {dx,dz} = terrainIndex(t)
  const x = Math.max(c.x,Math.min(c.x+dx,eye.x))
  const z = Math.max(c.z,Math.min(c.z+dz,eye.z))
  const horizontal = Math.hypot(x-eye.x,z-eye.z)
  const distant = t.size[0]*t.size[1]<=4194304 ? 16 : 8
  if (horizontal>570) return distant
  const height = sampleTerrain(t,x,z).elevation
  const d = Math.hypot(horizontal,eye.y-height)
  return d<100 ? 64 : d<290 ? 32 : d<570 ? 16 : distant
}

function ground(t:Terrain,c:Cell,n:number,edges:number[]) {
  const {dx,dz} = terrainIndex(t)
  const g = new PlaneGeometry(dx,dz,n,n)
  const {position,normal,uv} = g.attributes
  const colors = new Float32BufferAttribute(new Float32Array(position.count*3),3)
  const paint = new Color()
  const slope = new Vector3()
  const elevation = (x:number,z:number) => sampleTerrain(t,x,z).elevation
  const blend = (x:number) => Math.max(0,Math.min(1,x))
  let wet = false
  for (let j=0;j<=n;j++) for (let i=0;i<=n;i++) {
    const k = j*(n+1)+i
    const x = c.x+dx*i/n
    const z = c.z+dz*j/n
    const s = sampleTerrain(t,x,z)
    position.setXYZ(k,x,s.elevation,z)
    wet ||= s.waterDepth>0
    uv.setXY(k,x/14,z/14)
    // Use a world-space derivative on both sides of a boundary, independent of LOD.
    slope.set(elevation(x-4,z)-elevation(x+4,z),8,elevation(x,z-4)-elevation(x,z+4)).normalize()
    normal.setXYZ(k,slope.x,slope.y,slope.z)
    if (s.painted) paint.copy(palette[s.surface])
    else {
      paint.copy(palette.grass).lerp(palette.meadow,blend(.4+.66*s.moisture))
      paint.lerp(palette.rock,blend(Math.max((s.altitude-90)/70,(.86-slope.y)*3)))
      paint.lerp(palette.snow,blend((s.altitude-210)/55)*blend((slope.y-.38)*2))
      paint.lerp(palette.sand,blend((t.waterLevel+4-s.elevation)/4))
    }
    paint.multiplyScalar(s.tone*(.72+.47*slope.y))
    colors.setXYZ(k,paint.r,paint.g,paint.b)
  }
  // The finer edge interpolates the coarser edge exactly, including material colour.
  for (let side=0;side<4;side++) {
    const step = n/edges[side]
    if (step<=1) continue
    const slot = (i:number) => [i,n*(n+1)+i,i*(n+1),i*(n+1)+n][side]
    for (let i=1;i<n;i++) {
      const k = i%step
      if (!k) continue
      const a = slot(i-k)
      const b = slot(i-k+step)
      const v = k/step
      position.setY(slot(i),position.getY(a)*(1-v)+position.getY(b)*v)
      for (const attr of [colors,normal]) for (let ch=0;ch<3;ch++) attr.setComponent(slot(i),ch,
        attr.getComponent(a,ch)*(1-v)+attr.getComponent(b,ch)*v)
    }
  }
  g.setAttribute('color',colors)
  g.userData.wet = wet
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

// Clip the water grid to triangles touching a submerged sample, letting the land
// itself determine the exact coastline through depth testing.
function waterSurface(g:PlaneGeometry,level:number) {
  const water = g.clone()
  const {position,normal,color} = water.attributes
  const indices:number[] = []
  const shallow = new Color('#57b9af')
  const deep = new Color('#185478')
  const paint = new Color()
  const source = g.index!
  for (let i=0;i<source.count;i+=3) {
    const triangle = [source.getX(i),source.getX(i+1),source.getX(i+2)]
    if (triangle.some(k=>position.getY(k)<level)) indices.push(...triangle)
  }
  for (let i=0;i<position.count;i++) {
    const d = Math.max(0,level-position.getY(i))
    paint.copy(shallow).lerp(deep,1-Math.exp(-d/6))
    position.setY(i,level)
    normal.setXYZ(i,0,1,0)
    color.setXYZ(i,paint.r,paint.g,paint.b)
  }
  water.setIndex(indices)
  water.computeBoundingBox()
  water.computeBoundingSphere()
  return water
}

type Tile = {mesh:Mesh<PlaneGeometry>,label:string,cell:Cell,water?:Mesh<PlaneGeometry>,overlay?:Mesh<PlaneGeometry>}
function releaseTile(tile:Tile) {
  tile.mesh.removeFromParent()
  tile.mesh.geometry.dispose()
  tile.water?.geometry.dispose()
  tile.overlay?.geometry.dispose()
}
export class TerrainLayer {
  readonly root = new Group()
  private land = new MeshLambertMaterial({vertexColors:true,map:groundDetail()})
  private water = new MeshLambertMaterial({vertexColors:true})
  private image?:MeshBasicMaterial
  private tiles:Tile[] = []
  private last?:Terrain
  private eye = new Vector3(Infinity,Infinity,Infinity)

  constructor() {
    this.root.userData.terrainLayer = true
  }

  private clearTiles() {
    for (const tile of this.tiles) {
      releaseTile(tile)
    }
    this.tiles = []
  }

  update(t:Terrain,eye:Vector3) {
    const old = this.last
    if (t===old && this.eye.distanceToSquared(eye)<1) return
    this.eye.copy(eye)
    const resized = !old || old.size[0]!==t.size[0] || old.size[1]!==t.size[1]
    if (resized) this.clearTiles()
    const refresh = resized || old?.seed!==t.seed || old?.relief!==t.relief ||
      old?.base!==t.base || old?.waterLevel!==t.waterLevel
    const ref = t.reference
    const changedMap = old?.reference!==ref
    if (changedMap) {
      this.image?.map?.dispose()
      this.image?.dispose()
      this.image = ref?.opacity ? overlay(ref) : undefined
    }
    const {cells,nx} = terrainIndex(t)
    const levels = cells.map(c=>distanceLevel(t,c,eye))
    for (let i=0;i<cells.length;i++) {
      const n = levels[i]
      const edges = [levels[i-nx] ?? n,levels[i+nx] ?? n,i%nx ? levels[i-1] : n,(i+1)%nx ? levels[i+1] : n]
      const label = [n,...edges.map(v=>Math.min(n,v))].join('/')
      const cell = cells[i]
      let tile = this.tiles[i]
      const rebuild = refresh || tile?.label!==label || tile.cell.features.length!==cell.features.length ||
        cell.features.some((f,j)=>f!==tile.cell.features[j])
      if (!rebuild && !changedMap) continue
      if (rebuild) {
        const g = ground(t,cell,n,edges)
        if (tile) {
          releaseTile(tile)
        }
        const mesh = new Mesh(g,this.land)
        mesh.receiveShadow = true
        mesh.userData.ground = true
        this.root.add(mesh)
        this.tiles[i] = tile = {mesh,label,cell}
        if (g.userData.wet) {
          const water = new Mesh(waterSurface(g,t.waterLevel),this.water)
          water.userData.ground = true
          mesh.add(water)
          tile.water = water
        }
      }
      tile.overlay?.geometry.dispose()
      tile.overlay?.removeFromParent()
      tile.overlay = undefined
      if (this.image && ref) {
        const g = tile.mesh.geometry.clone()
        const p = g.attributes.position
        for (let k=0;k<p.count;k++) p.setY(k,Math.max(t.waterLevel,p.getY(k)))
        g.computeBoundingSphere()
        mapUV(g,ref)
        const image = new Mesh(g,this.image)
        image.raycast = () => {}
        tile.overlay = image
        tile.mesh.add(image)
      }
    }
    this.last = t
  }

  dispose() {
    this.root.removeFromParent()
    this.clearTiles()
    this.image?.map?.dispose()
    this.image?.dispose()
    this.water.dispose()
    this.land.map?.dispose()
    this.land.dispose()
  }
}
