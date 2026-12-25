import { sampleTerrain, type Terrain, type XZ } from './geography'

export type Plot = { point:XZ, radius:number }
export type Road = { start:XZ, end:XZ, width:number }
export const distance = (a:XZ,b:XZ) => Math.hypot(a[0]-b[0],a[1]-b[1])
export const bearing = (a:XZ,b:XZ) => Math.atan2(b[0]-a[0],b[1]-a[1])
export function offset([x,z]:XZ,angle:number,along:number,across=0):XZ {
  return [x+along*Math.sin(angle)+across*Math.cos(angle),z+along*Math.cos(angle)-across*Math.sin(angle)]
}

export function clearance({start,end,width}:Road,[x,z]:XZ) {
  const u = end[0]-start[0]
  const v = end[1]-start[1]
  const s = Math.min(1,Math.max(0,((x-start[0])*u+(z-start[1])*v)/(u*u+v*v)))
  return Math.hypot(x-start[0]-s*u,z-start[1]-s*v)-width/2
}

export function height(t:Terrain,[x,z]:XZ) {
  return sampleTerrain(t,x,z).elevation
}

// Sample both shoulders and the centreline every metre. Stay within a small
// vertical tolerance of the pitched roadbed, including at terrain transitions.
function segment(original:Terrain,t:Terrain,line:Road,external:boolean) {
  const {start,end,width} = line
  const angle = bearing(start,end)
  const span = distance(start,end)
  const y0 = height(t,start)
  const rise = height(t,end)-y0
  if (Math.abs(rise)>span*.65) return
  const steps = Math.ceil(span)
  let cost = span+4*rise*rise/span
  for (let step=0;step<=steps;step++) {
    const f = step/steps
    for (const side of [-.5,0,.5]) {
      const q = offset(start,angle,span*f,side*width)
      if (Math.abs(q[0])>t.size[0]/2 || Math.abs(q[1])>t.size[1]/2) return
      const y = height(t,q)
      const error = Math.abs(y-y0-rise*f)
      if (height(original,q)<=original.waterLevel || y<=t.waterLevel || error>(external ? .55 : .05)) return
      cost += error*.2
    }
  }
  return {line,cost,angle,span,rise,midpoint:offset(start,angle,span/2),y:y0+rise/2}
}

// Compare a bounded fan of curved corridors with the direct route. Do not
// excavate obstacles or substitute an unrequested bridge when all routes fail.
export function route(original:Terrain,t:Terrain,plots:Plot[],road:Road,external:boolean) {
  const {start,end,width} = road
  const angle = bearing(start,end)
  const length = distance(start,end)
  if (length<1 || length>800) throw Error('Road length must be 1–800 metres')
  const count = Math.ceil(length/(external ? 3 : 80))
  let best:NonNullable<ReturnType<typeof segment>>[] = []
  let cost = Infinity
  const nearby = plots.filter(p=>clearance(road,p.point)<=p.radius+length*.25+1)
  for (const bend of external ? [0,.08,-.08,.16,-.16,.24,-.24] : [0]) {
    let a = start
    const path = []
    for (let i=1;i<=count;i++) {
      const f = i/count
      const b = i===count ? end : offset(start,angle,length*f,bend*length*Math.sin(Math.PI*f)**2)
      const line = {start:a,end:b,width}
      if (nearby.some(p=>clearance(line,p.point)<=p.radius+.3)) break
      const slice = segment(original,t,line,external)
      if (!slice) break
      path.push(slice)
      a = b
    }
    const score = path.reduce((total,s)=>total+s.cost,0)
    if (path.length===count && score<cost) {
      cost = score
      best = path
    }
  }
  if (!best.length) throw Error('No clear dry road across this terrain')
  return best
}
