import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'

// Trim each cube face, bridge twelve edges and cap eight corners.
export function chamfer(width:number) {
  const points:number[] = []
  const uv:number[] = []
  const inner = .5-width
  function face(...vertices:Vector3[]) {
    const [a,b,c] = vertices
    const normal = b.clone().sub(a).cross(c.clone().sub(a))
    if (normal.dot(a)<0) vertices.reverse()
    const abs = normal.toArray().map(Math.abs)
    const axis = abs.indexOf(Math.max(...abs))
    for (let i=2;i<vertices.length;i++) {
      for (const p of [vertices[0],vertices[i-1],vertices[i]]) {
        points.push(...p.toArray())
        uv.push(.5+(axis === 0 ? -p.z : p.x),.5+(axis === 1 ? -p.z : p.y))
      }
    }
  }
  const signs = [-1,1]
  for (let i=0;i<3;i++) {
    const j = (i+1)%3
    const k = (i+2)%3
    function point(x:number,y:number,z:number) {
      return new Vector3().setComponent(i,x).setComponent(j,y).setComponent(k,z)
    }
    for (const x of signs) {
      const side = x*.5
      face(point(side,inner,inner),point(side,-inner,inner),point(side,-inner,-inner),point(side,inner,-inner))
      for (const y of signs) {
        face(point(side,y*inner,inner),point(side,y*inner,-inner),point(x*inner,y*.5,-inner),point(x*inner,y*.5,inner))
        if (i === 0) for (const z of signs) {
          face(point(side,y*inner,z*inner),point(x*inner,y*.5,z*inner),point(x*inner,y*inner,z*.5))
        }
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position',new Float32BufferAttribute(points,3))
  geometry.setAttribute('uv',new Float32BufferAttribute(uv,2))
  geometry.computeVertexNormals()
  return geometry
}
