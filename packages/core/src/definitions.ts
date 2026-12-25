import { checkMesh, inspectResources, type MeshData, type Resource, type Budgets } from './resources'
import type { Position } from './assets'

type Point = [number,number]
export type Geometry =
  | ({type:'mesh'} & MeshData)
  | {type:'meshRef',resourceId:string}
  | {type:'sweep',profile:Point[],path:Position[],steps:number}
  | {type:'relief',rows:number,columns:number,heights:number[]}
  | { type:'box', bevel?:number, edge?:'round'|'chamfer' }
  | { type:'sphere'|'cylinder'|'cone'|'octahedron' }
  | { type:'lathe', profile:Point[] }
  | { type:'tube', path:Position[], radius:number }
  | { type:'extrude', start:Point, segments:{ to:Point, controls?:[Point,Point] }[], depth:number, bend?:number, bevel?:number }

export type Surface = {
  id:string, type:'wood'|'stone'|'marble'|'metal'|'plain'|'plaster'|'slate', color:string,
  maps?:Partial<Record<'color'|'normal'|'roughness'|'metallic'|'occlusion'|'emissive',string>>,
  opacity?:number,alphaTest?:number,doubleSided?:boolean,emissive?:string,emissiveIntensity?:number,
  occlusionStrength?:number,offset?:Point,wrap?:'repeat'|'mirror'|'clamp',
  roughness?:number, metalness?:number, textureScale?:Point, orientation?:number,
  seed?:number, weathering?:number, variation?:number, imperfections?:number,
  normalStrength?:number, bumpStrength?:number
}
export type Component = {
  id:string, parent?:string, position?:Position, rotation?:Position, scale?:Position,
  geometry?:Geometry, material?:string, assetId?:string
}
export type ComponentOverride = Omit<Component,'parent'|'assetId'> & { color?:string, surface?:Partial<Omit<Surface,'id'|'color'>> }
export type Definition = {
  id:string, name:string, dimensions:Position, materials:Surface[], components:Component[]
}

export function instanceComponents(asset:Definition, overrides:ComponentOverride[] = []): (Component & Pick<ComponentOverride,'color'|'surface'>)[] {
  if (!overrides.length) return asset.components
  const byId = new Map(overrides.map(o => [o.id,o]))
  return asset.components.map(c => byId.has(c.id) ? { ...c,...byId.get(c.id) } : c)
}

function cost(shape:Geometry,meshCosts:Map<string,number>) {
  switch (shape.type) {
    case 'mesh': return checkMesh(shape)
    case 'meshRef': {
      const n=meshCosts.get(shape.resourceId)
      if (!n) throw Error('Unknown mesh resource')
      return n
    }
    case 'relief':
      if (shape.heights.length!==shape.columns*shape.rows) throw Error('Invalid relief grid')
      return 2*(shape.columns-1)*(shape.rows-1)
    case 'sweep': {
      const {profile,path,steps}=shape
      const area=profile.reduce((a,[x,y],i)=>a+x*profile[(i+1)%profile.length][1]-y*profile[(i+1)%profile.length][0],0)
      if (Math.abs(area)<1e-9 || path.some((p,i)=>i && p.every((x,j)=>x===path[i-1][j]))) throw Error('Invalid sweep')
      return 2*profile.length*(steps+1)
    }
    case 'tube':
      if (shape.path.some((p,i) => i && p.every((x,j) => x === shape.path[i-1][j]))) throw Error('Repeated path point')
      return 24*Math.max(16,shape.path.length*3)
    case 'lathe':
      if (!shape.profile.some(([r]) => r > 0) || shape.profile.some(([r,y],i) =>
        r < 0 || (i && r === shape.profile[i-1][0] && y === shape.profile[i-1][1]))) throw Error('Invalid lathe profile')
      return 64*shape.profile.length
    case 'extrude': {
      const points = shape.segments.flatMap(s => [...s.controls ?? [],s.to])
      const [x,y] = shape.start
      const next = points.find(([u,v]) => x !== u || y !== v)
      if (!next || !points.some(([u,v]) => Math.abs((u-x)*(next[1]-y)-(v-y)*(next[0]-x)) > 1e-8))
        throw Error('Degenerate profile')
      const edges = shape.segments.reduce((n,s) => n+(s.controls ? 12 : 1),1)
      if (shape.bevel && shape.bevel >= shape.depth/2) throw Error('Bevel exceeds depth')
      return edges*(shape.bevel ? 8 : 4)*(shape.bend ? 64 : 1)
    }
    case 'sphere': return 576
    case 'octahedron': return 8
    case 'box': return !shape.bevel ? 12 : shape.edge === 'chamfer' ? 44 : 108
    default: return 128
  }
}

// Runtime expansion only. Source IDs and local material namespaces stay intact on disk.
export type Expanded = Definition & { scopes:Map<string,Definition> }
const cache = new WeakMap<Definition[],Map<string,Expanded>>()

function expand(definitions:Definition[]) {
  const result = new Map<string,Expanded>()
  const sources = new Map(definitions.map(d => [d.id,d]))
  if (sources.size !== definitions.length) throw Error('Duplicate asset ID')
  const visiting = new Set<string>()
  function visit(id:string):Expanded {
    const known = result.get(id)
    if (known) return known
    const source = sources.get(id)
    if (!source) throw Error('Unknown asset reference')
    if (visiting.has(id)) throw Error('Asset reference cycle')
    visiting.add(id)
    const scopes = new Map<string,Definition>()
    const components:Component[] = []
    const locals = new Set(source.components.map(p => p.id))
    function add(part:Component, scope:Definition) {
      if (scopes.has(part.id) || part.id.length > 128) throw Error('Duplicate or excessive component path')
      if (components.length >= 4096) throw Error('Expanded component budget')
      scopes.set(part.id,scope)
      components.push(part)
    }
    for (const part of source.components) {
      if (part.parent && !locals.has(part.parent)) throw Error('Invalid component hierarchy')
      add(part,source)
      if (!part.assetId) continue
      if (part.geometry || part.material) throw Error('Reference cannot contain geometry or material')
      const child = visit(part.assetId)
      const prefix = part.id+'/'
      for (const c of child.components) add({ ...c,id:prefix+c.id,parent:c.parent ? prefix+c.parent : part.id },child.scopes.get(c.id)!)
    }
    const parts = new Map(components.map(c => [c.id,c]))
    for (const part of components) {
      let node = part
      let depth = 0
      while (node.parent) {
        if (++depth > 8) throw Error('Invalid component hierarchy')
        node = parts.get(node.parent)!
      }
    }
    const asset = { ...source,components,scopes }
    result.set(id,asset)
    visiting.delete(id)
    return asset
  }
  for (const asset of definitions) visit(asset.id)
  return result
}

export function resolveAsset(definitions:Definition[], id:string) {
  let assets = cache.get(definitions)
  if (!assets) {
    assets = expand(definitions)
    cache.set(definitions,assets)
  }
  const asset = assets.get(id)
  if (!asset) throw Error('Unknown asset')
  return asset
}

// A texture recipe never includes the tint, which stays in the instance buffer.
export function textureKey(s:Surface) {
  if (s.maps && Object.keys(s.maps).length) return ''
  if (s.type !== 'slate' && s.type !== 'plaster' && s.textureScale === undefined &&
      s.offset === undefined && s.wrap === undefined && s.orientation === undefined && s.seed === undefined && s.weathering === undefined &&
      s.variation === undefined && s.imperfections === undefined &&
      s.normalStrength === undefined && s.bumpStrength === undefined) return ''
  return JSON.stringify([s.type,s.wrap,s.offset,s.textureScale ?? [1,1],s.orientation ?? 0,s.seed ?? 0,
    s.weathering ?? 0,s.variation ?? 0,s.imperfections ?? 0,s.normalStrength ?? 0,s.bumpStrength ?? 0])
}

export function checkDefinitions(definitions:Definition[], instances:{kind:string,assetId?:string,componentOverrides?:ComponentOverride[]}[],resources?:Resource[],settings?:Budgets) {
  const binary = inspectResources(resources,settings)
  // Revalidate external data even when a caller has mutated an input array in place.
  const resolved = expand(definitions)
  const recipes = new Set<string>()
  const samplers=new Set<string>()
  let sampledPixels=0
  function budget(s:Surface) {
    for (const [channel,ref] of Object.entries(s.maps ?? {})) {
      const pixels=binary.images.get(ref)
      if (!pixels) throw Error('Unknown texture resource')
      const sampler=JSON.stringify([ref,s.textureScale,s.orientation,s.offset,s.wrap,channel==='color' || channel==='emissive'])
      if (!samplers.has(sampler)) sampledPixels+=pixels
      samplers.add(sampler)
      if (sampledPixels>16777216) throw Error('Texture sampler budget')
    }
    const key = textureKey(s)
    if (key) recipes.add(key)
    if (recipes.size > 64) throw Error('Procedural texture budget')
  }
  const costs = new Map<string,number>()
  let attributes = 0
  function charge(shape:Geometry) {
    if (shape.type==='mesh') attributes+=shape.positions.length+(shape.normals?.length ?? 0)+(shape.uv?.length ?? 0)+shape.indices.length
    if (shape.type==='relief') attributes+=shape.heights.length
    if (attributes>1250000) throw Error('Inline geometry budget')
  }
  let stored = 0
  let unique = binary.triangles
  for (const asset of resolved.values()) {
    asset.materials.forEach(budget)
    const surfaces = new Set(asset.materials.map(m => m.id))
    if (surfaces.size !== asset.materials.length) throw Error('Duplicate material ID')
    let triangles = 0
    for (const part of asset.components) {
      if (part.geometry) {
        const scope = asset.scopes.get(part.id)!
        if (!scope.materials.some(m => m.id === part.material)) throw Error('Unknown material')
        const n = cost(part.geometry,binary.meshCosts)
        triangles += n
        if (scope.id === asset.id) {
          charge(part.geometry)
          stored += n
          if (part.geometry.type!=='meshRef') unique+=n
        }
      } else if (part.material) throw Error('Group cannot have material')
    }
    if (!triangles || triangles > 100000 || stored > 500000) throw Error('Asset geometry budget')
    costs.set(asset.id,triangles)
  }
  let builtins = 0
  let total = 0
  let nodes = 0
  for (const e of instances) {
    if (e.kind !== 'custom') {
      if (++builtins > 512) throw Error('Built-in entity budget')
      if (e.assetId !== undefined || e.componentOverrides !== undefined) throw Error('Unexpected asset reference')
      continue
    }
    if (!e.assetId || !costs.has(e.assetId)) throw Error('Unknown asset')
    const asset = resolved.get(e.assetId)!
    let triangles = costs.get(e.assetId)!
    const seen = new Set<string>()
    for (const change of e.componentOverrides ?? []) {
      const part = asset.components.find(c => c.id === change.id)
      if (!part || seen.has(change.id) || Object.keys(change).length === 1) throw Error('Invalid component override')
      seen.add(change.id)
      if (change.material && (!part.geometry || !asset.scopes.get(part.id)!.materials.some(m => m.id === change.material)))
        throw Error('Invalid instance material')
      if (change.surface) {
        if (!part.geometry || !Object.keys(change.surface).length) throw Error('Invalid surface override')
        const base = asset.scopes.get(part.id)!.materials.find(m => m.id === (change.material ?? part.material))!
        budget({...base,...change.surface})
      }
      if (change.geometry) {
        if (!part.geometry) throw Error('Group cannot override geometry')
        const extra = cost(change.geometry,binary.meshCosts)
        charge(change.geometry)
        stored += extra
        if (change.geometry.type!=='meshRef') unique+=extra
        triangles += extra-cost(part.geometry,binary.meshCosts)
      }
    }
    if (triangles > 100000) throw Error('Instance geometry budget')
    total += triangles
    nodes += asset.components.length
    if (stored > 750000 || total > 20000000 || nodes > 160000) throw Error('Scene geometry budget')
  }
  if (unique>binary.budget.triangles) throw Error('Stored triangle budget')
  return {triangles:unique,texturePixels:binary.pixels,resourceBytes:binary.bytes}
}
