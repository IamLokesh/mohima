import { regionById, worldXZ, type Terrain, type Region, type XZ } from './geography'
import type { Definition, Entity, World, makeEntity } from './index'
import { bearing, clearance, distance, height, offset, route, type Plot, type Road } from './roads'
import kit from './landscape-kit.json'

export type LandscapeOptions = {
  name:string, center:XZ, seed:number, buildingCount:number, treeCount:number,
  radius?:number, density?:number, maxSlope?:number, roadWidth?:number, yaw?:number,
  buildingAssetIds?:string[], vegetationAssetIds?:string[], marketAssetId?:string,
  reuseUids?:string[], connections?:string[]
}

function footprint(e:Entity) {
  return Math.hypot(e.dimensions[0]*e.scale[0],e.dimensions[2]*e.scale[2])/2
}

function suitable(t:Terrain,p:XZ,r:number,grade:number) {
  const y = height(t,p)
  if (y<=t.waterLevel || Math.abs(p[0])+r>t.size[0]/2 || Math.abs(p[1])+r>t.size[1]/2) return false
  for (let i=0;i<8;i++) {
    const edge = height(t,offset(p,i*Math.PI/4,r))
    if (edge<=t.waterLevel || Math.abs(edge-y)>grade*r+1e-6) return false
  }
  return true
}

// Only the input seed drives layout. UID allocation is independent, including during preview.
function randomSource(state:number) {
  return () => {
    state = (Math.imul(state,1664525)+1013904223)>>>0
    return state/4294967296
  }
}

export function generateLandscape(world:World,o:LandscapeOptions,id:()=>string,create:typeof makeEntity):World {
  if (!world.terrain) throw Error('Create terrain first')
  const original = world.terrain
  const {center,buildingCount,treeCount,radius=60,density=.8,roadWidth=3,reuseUids=[]} = o
  worldXZ(original,center)
  if (!buildingCount && (!treeCount || o.connections || o.marketAssetId || o.buildingAssetIds))
    throw Error('Request vegetation or a settlement with buildings')
  if (reuseUids.length>buildingCount) throw Error('Reused buildings exceed count')
  const root = world.entities.find(e=>!e.parent)!
  const existing = world.entities.filter(e=>e.parent===root.uid)
  const reuse = reuseUids.map(uid=>{
    const e = existing.find(e=>e.uid===uid)
    if (!e?.assetId || e.rotation[0] || e.rotation[2] || e.tags.some(t=>t.startsWith('site:')))
      throw Error('Reuse an upright, unassigned top-level custom assembly')
    return e
  })
  const lanes = existing.filter(e=>e.kind==='floor' && e.tags.includes('lane'))
  const plots:Plot[] = existing.filter(e=>!reuse.includes(e) && !lanes.includes(e)).map(e=>({
    point:[e.position[0],e.position[2]],radius:footprint(e)
  }))
  const laneEnds = lanes.map(e=>{
    const midpoint:XZ = [e.position[0],e.position[2]]
    const angle = e.rotation[1]+Math.PI/2
    const half = e.dimensions[0]*e.scale[0]/2
    return {start:offset(midpoint,angle,-half),end:offset(midpoint,angle,half),width:e.dimensions[2]*e.scale[2]}
  })
  const roads:Road[] = [...laneEnds]
  const vacant = (p:XZ,r:number) => plots.every(plot=>{
    const limit = r+plot.radius+.2
    return (p[0]-plot.point[0])**2+(p[1]-plot.point[1])**2>limit*limit
  }) && roads.every(line=>clearance(line,p)>r+.2)
  const grade = Math.tan((o.maxSlope ?? 18)*Math.PI/180)
  const destinations = (o.connections ?? []).map(uid=>regionById(original,uid))
  const yaw = o.yaw ?? (destinations.length ? bearing(center,destinations[0].center) : 0)
  const region:Region = {uid:id(),name:o.name,kind:'region',center,radius,yaw}
  if (buildingCount) {
    if (!vacant(center,radius)) throw Error('Settlement grading would disturb existing objects')
    region.kind = 'settlement'
    region.height = height(original,center)
  }
  const terrain = {...original,regions:[...original.regions,region]}
  const definitions = [...world.definitions]
  function asset(key:string) {
    const known = definitions.find(d=>d.id===key)
    if (known) return known
    const recipe = kit.find(d=>d.id===key)
    if (!recipe) throw Error('Missing landscape asset '+key)
    const added = structuredClone(recipe) as Definition
    definitions.push(added)
    return added
  }
  const random = randomSource(o.seed)
  const pick = <T>(items:T[])=>items[Math.floor(random()*items.length)]
  const generated:Entity[] = []
  function place(e:Entity,role:string,[x,z]:XZ,angle:number) {
    generated.push({...e,rotation:[0,angle,0],position:[x,height(terrain,[x,z]),z],
      tags:[...new Set([...e.tags,'site:'+region.uid,role])]})
    plots.push({point:[x,z],radius:footprint(e)})
  }
  function instance(d:Definition,scale:number,n:number):Entity {
    return {...create(id(),'custom',root.uid,[]),assetId:d.id,dimensions:d.dimensions,
      name:(d.name+' '+n).slice(0,128),scale:[scale,scale,scale]}
  }

  function road(start:XZ,end:XZ,name:string,external:boolean) {
    const path = route(original,terrain,plots,{start,end,width:roadWidth},external)
    if (generated.length+path.length>400) throw Error('Road segment budget')
    const group = id()
    for (const [i,{line,midpoint,y,rise,angle,span}] of path.entries()) {
      roads.push(line)
      const tags = ['site:'+region.uid,'road','route:'+group]
      if (!external) tags.push('lane')
      generated.push({...create(i ? id() : group,'floor',root.uid,[]),name:name.slice(0,128),
        tags,color:external ? '#ad855c' : '#b59268',material:'matte',
        position:[midpoint[0],y-(external ? .24 : .06),midpoint[1]],
        rotation:[0,angle-Math.PI/2,Math.atan2(rise,span)],
        dimensions:[Math.hypot(span,rise)+(external ? .24 : 0),external ? .39 : .13,roadWidth]})
    }
  }

  if (buildingCount) {
    const market = instance(asset(o.marketAssetId ?? 'village.market'),1,1)
    const plaza = footprint(market)
    const gate = radius*.57
    if (!suitable(original,center,plaza,grade) || !suitable(terrain,center,plaza,.005) || plaza>=gate)
      throw Error('No suitable dry, level marketplace')
    const avenues = [0,1,2,3].map(i=>yaw+i*Math.PI/2+(i ? (random()-.5)*.35 : 0))
    const gates = avenues.map(angle=>offset(center,angle,gate))
    for (const [i,angle] of avenues.entries())
      road(offset(center,angle,Math.min(market.dimensions[0],market.dimensions[2])*.48),gates[i],'Market lane '+(i+1),false)
    for (const destination of destinations) {
      const nearest = gates.slice().sort((a,b)=>distance(a,destination.center)-distance(b,destination.center))[0]
      if (distance(center,destination.center)<=gate) throw Error('Connection must be outside the lanes')
      const entrances = laneEnds.filter((_,i)=>lanes[i].tags.includes('site:'+destination.uid))
        .map(lane=>lane.end).sort((a,b)=>distance(nearest,a)-distance(nearest,b))
      road(nearest,entrances[0] ?? destination.center,'Road to '+destination.name,true)
    }
    place(market,'market',center,yaw)
    const houses = reuse.length===buildingCount ? [] : (o.buildingAssetIds ?? ['village.croft','village.hall','village.gable']).map(asset)
    const rows = avenues.flatMap(angle=>[-1,1].map(side=>({angle,side,next:plaza})))
    for (let i=0;i<buildingCount;i++) {
      const house = reuse[i] ?? instance(pick(houses),.83+random()*.25,i+1)
      const r = footprint(house)
      const candidates = rows.map(row=>({row,rank:row.next+random()*3})).sort((a,b)=>a.rank-b.rank)
      let placed = false
      for (const {row} of candidates) {
        const setback = row.side*(roadWidth/2+r+.55+random()*1.6)
        for (let along=row.next+r;along<=gate;along+=.8) {
          const p = offset(center,row.angle,along,setback)
          if (distance(p,center)+r>radius*.65 || !vacant(p,r) ||
              !suitable(original,p,r,grade) || !suitable(terrain,p,r,.005)) continue
          const facing = row.angle-row.side*Math.PI/2
          const pathStart = offset(p,facing,house.dimensions[2]*house.scale[2]/2)
          const pathEnd = offset(center,row.angle,along,row.side*roadWidth*.45)
          const path = {start:pathStart,end:pathEnd,width:1.25}
          if (plots.some(plot=>clearance(path,plot.point)<plot.radius)) continue
          const mid = offset(pathStart,facing,distance(pathStart,pathEnd)/2)
          generated.push({...create(id(),'floor',root.uid,[]),name:('Path to '+house.name).slice(0,128),
            tags:['site:'+region.uid,'path','access:'+house.uid],material:'matte',color:'#ac895f',
            position:[mid[0],height(terrain,mid)-.06,mid[1]],rotation:[0,facing,0],
            dimensions:[path.width,.1,distance(pathStart,pathEnd)]})
          roads.push(path)
          place(house,'building',p,facing+(random()-.5)*.14)
          row.next = along+r+.4+(1-density)*10
          placed = true
          break
        }
        if (placed) break
      }
      if (!placed) throw Error('Only '+i+' suitable plots. Increase radius or density, or reduce building count.')
    }
  }
  if (treeCount) {
    const trees = (o.vegetationAssetIds ?? ['village.pine','village.oak']).map(asset)
    let planted = 0
    for (let i=0;i<treeCount*40 && planted<treeCount;i++) {
      const d = pick(trees)
      const scale = .65+random()*.65
      const r = Math.hypot(d.dimensions[0],d.dimensions[2])*scale/2
      const p = offset(center,random()*2*Math.PI,Math.sqrt(random())*(radius-r))
      if (r>=radius || !vacant(p,r) || !suitable(terrain,p,r,grade)) continue
      const tree = instance(d,scale,++planted)
      tree.color = pick(['#ffffff','#f3ffd8','#d4e4cf','#f9eacd'])
      place(tree,'vegetation',p,random()*2*Math.PI)
    }
    if (planted<treeCount) throw Error('Insufficient dry, clear vegetation sites ('+planted+')')
  }
  return {...world,terrain,definitions,entities:[...world.entities.filter(e=>!reuse.includes(e)),...generated]}
}
