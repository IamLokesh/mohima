import {
  ACESFilmicToneMapping, BasicShadowMap, DirectionalLight, FogExp2, InstancedMesh, Light, LinearToneMapping,
  Mesh, NeutralToneMapping, NoToneMapping, PCFShadowMap, PCFSoftShadowMap, PointLight, SpotLight, Texture,
  Vector2, type Camera, type Scene, type WebGLRenderer
} from 'three'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import type { Environment, World } from '@world/core'

export type Frame = {frameMs:number,calls:number,triangles:number,estimatedBytes:number,
  geometries:number,textures:number,width:number,height:number}
export const diagnostics=new WeakMap<World,Frame>()

export function addLighting(scene:Scene,env:Environment) {
  const lights=(env.lights ?? []).map(spec=>{
    const light=spec.type==='directional' ? new DirectionalLight(spec.color,spec.intensity) :
      spec.type==='point' ? new PointLight(spec.color,spec.intensity,spec.distance) :
      new SpotLight(spec.color,spec.intensity,spec.distance,spec.angle,spec.penumbra ?? .2)
    light.userData.lightId=spec.id
    light.position.fromArray(spec.position)
    if ('target' in light && 'target' in spec) {
      light.target.position.fromArray(spec.target)
      light.target.updateMatrixWorld()
    }
    light.castShadow=!!spec.shadow && env.shadows!==false
    const size=env.shadowSize ?? 1024
    light.shadow.mapSize.setScalar(light instanceof PointLight ? Math.min(size,1024) : size)
    light.shadow.radius=env.shadowRadius ?? 1
    light.shadow.bias=env.shadowBias ?? -.00015
    scene.add(light)
    return light
  })
  if (env.fog) scene.fog=new FogExp2(env.fog.color,env.fog.density)
  return ()=>{
    scene.fog=null
    for (const light of lights) {
      light.removeFromParent()
      light.dispose()
    }
  }
}

function estimate(scene:Scene) {
  const unique=new Set<unknown>()
  let total=0
  function add(key:unknown,bytes:number) {
    if (!unique.has(key)) total+=bytes
    unique.add(key)
  }
  scene.traverse(node=>{
    if (node instanceof Light && node.shadow?.map) {
      const map=node.shadow.map
      add(map,map.width*map.height*8)
    }
    if (!(node instanceof Mesh)) return
    if (node instanceof InstancedMesh) {
      add(node.instanceMatrix,node.instanceMatrix.array.byteLength)
      if (node.instanceColor) add(node.instanceColor,node.instanceColor.array.byteLength)
    }
    const g=node.geometry
    if (!unique.has(g)) {
      unique.add(g)
      for (const key of Object.keys(g.attributes)) total+=g.getAttribute(key).array.byteLength
      total+=g.index?.array.byteLength ?? 0
    }
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (unique.has(m)) continue
      unique.add(m)
      for (const t of Object.values(m)) if (t instanceof Texture && t.image) {
        const {width,height}=t.image
        if (width && height) add(t,width*height*4*(t.generateMipmaps ? 4/3 : 1))
      }
    }
  })
  return total
}

// The same fixed Three.js passes serve the viewport and temporary capture cameras.
export function pipeline(gl:WebGLRenderer,scene:Scene,camera:Camera,env:Environment) {
  const {occlusion,bloom}=env
  const composer=occlusion || bloom ? new EffectComposer(gl) : undefined
  if (composer) {
    composer.addPass(new RenderPass(scene,camera))
    if (occlusion) {
      const ao=new GTAOPass(scene,camera,1,1)
      ao.updateGtaoMaterial({radius:occlusion.radius,samples:occlusion.samples ?? 8})
      ao.blendIntensity=occlusion.intensity
      composer.addPass(ao)
    }
    if (bloom) composer.addPass(new UnrealBloomPass(new Vector2(1,1),bloom.strength,bloom.radius,bloom.threshold))
    composer.addPass(new OutputPass())
  }
  const size=new Vector2()
  let width=0,height=0,estimatedBytes=0,lastEstimate=-Infinity
  return {
    render(refresh=false):Frame {
      const start=performance.now()
      gl.toneMapping=({aces:ACESFilmicToneMapping,linear:LinearToneMapping,none:NoToneMapping,
        neutral:NeutralToneMapping} as const)[env.toneMapping ?? 'aces']
      gl.toneMappingExposure=env.exposure ?? 1
      gl.shadowMap.type=({basic:BasicShadowMap,pcf:PCFShadowMap,soft:PCFSoftShadowMap} as const)[
        env.shadowFilter ?? (env.shadowRadius===undefined ? 'soft' : 'pcf')]
      gl.getDrawingBufferSize(size)
      if (size.x!==width || size.y!==height) {
        width=size.x
        height=size.y
        if (composer) {
          composer.setPixelRatio(1)
          composer.setSize(width,height)
        }
        lastEstimate=-Infinity
      }
      const reset=gl.info.autoReset
      gl.info.autoReset=false
      gl.info.reset()
      try {
        if (composer) composer.render()
        else gl.render(scene,camera)
      } finally {
        gl.info.autoReset=reset
      }
      const frameMs=performance.now()-start
      if (refresh || start-lastEstimate>1000) {
        lastEstimate=start
        const targets=composer ? 24+(occlusion ? 28 : 0)+(bloom ? 10 : 0) : 0
        estimatedBytes=Math.round(estimate(scene)+width*height*targets)
      }
      const {calls,triangles}=gl.info.render
      return {frameMs,calls,triangles,estimatedBytes,width,height,...gl.info.memory}
    },
    dispose() {
      if (!composer) return
      for (const pass of composer.passes) {
        pass.dispose()
        if (pass instanceof GTAOPass) {
          pass.gtaoMaterial.dispose()
          pass.blendMaterial.dispose()
        }
      }
      composer.dispose()
    }
  }
}
