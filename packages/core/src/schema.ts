import { assets, finishes } from './assets.ts'

export interface Schema {
  type?: string
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: false
  items?: Schema
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  enum?: string[]
  oneOf?: Schema[]
  description?: string
}

export function object(required: Record<string, Schema>, optional: Record<string, Schema> = {}): Schema {
  return { type: 'object', properties: { ...required, ...optional }, required: Object.keys(required), additionalProperties: false }
}

export function matches(s: Schema, value: unknown): boolean {
  if (s.type === 'boolean') return typeof value === 'boolean'
  if (s.type === 'null') return value === null
  if (s.oneOf) return s.oneOf.some(option => matches(option, value))
  if (s.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    return s.required!.every(key => Object.hasOwn(value,key)) &&
      Object.entries(value).every(([key,v]) => Object.hasOwn(s.properties!,key) && matches(s.properties![key],v))
  }
  if (s.type === 'array') return Array.isArray(value) && value.length >= s.minItems! &&
    value.length <= s.maxItems! && (!s.uniqueItems || new Set(value).size === value.length) &&
    Array.from(value).every(item => matches(s.items!,item))
  if (s.type === 'integer' && !Number.isInteger(value)) return false
  if (s.type === 'number' || s.type === 'integer') return typeof value === 'number' && Number.isFinite(value) &&
    value >= s.minimum! && value <= s.maximum!
  return typeof value === 'string' && value.length >= (s.minLength ?? 1) && value.length <= (s.maxLength ?? 128) &&
    (!s.enum || s.enum.includes(value)) && (!s.pattern || new RegExp(s.pattern).test(value))
}

export const str = { type:'string', minLength:1, maxLength:128 }
export function array(items: Schema, minItems: number, maxItems: number) {
  return { type:'array', items, minItems, maxItems }
}
const vector = (minimum: number, maximum: number) => array({ type:'number', minimum, maximum },3,3)
export const position = vector(-10000,10000)
export const kind = { ...str, enum:Object.keys(assets) }
export const fields = {
  position, rotation: { ...position, description:'Local XYZ Euler radians' },
  scale:vector(.01,100), dimensions:vector(.01,100),
  color:{ ...str, pattern:'^#[a-fA-F0-9]{6}$' }, material:{ ...str, enum:Object.keys(finishes) },
  name:str, tags:{ ...array(str,0,32), uniqueItems:true }
}
const number = (minimum:number, maximum:number) => ({ type:'number', minimum, maximum })
const point = array(number(-100,100),2,2)
const tag = (...values:string[]) => ({ ...str, enum:values })
const integer = (low:number,high:number) => ({type:'integer',minimum:low,maximum:high})
const floats = (min:number,max:number)=>array(number(-10000,10000),min,max)
const geometry = { oneOf:[
  object({type:tag('mesh'),positions:floats(9,300000),indices:array(integer(0,99999),3,300000)},
    {uv:floats(6,200000),normals:floats(9,300000)}),
  object({type:tag('meshRef'),resourceId:str}),
  object({type:tag('sweep'),profile:array(point,3,64),path:array(vector(-100,100),2,64),steps:integer(1,256)}),
  object({type:tag('relief'),columns:integer(2,192),rows:integer(2,192),heights:array(number(-100,100),4,36864)}),
  object({ type:tag('box') },{ bevel:number(0,.49),edge:tag('round','chamfer') }),
  object({ type:tag('sphere','cylinder','cone','octahedron') }),
  object({ type:tag('lathe'), profile:array(point,2,64) }),
  object({ type:tag('tube'), path:array(vector(-100,100),2,64), radius:number(.001,20) }),
  object({ type:tag('extrude'), start:point, depth:number(.001,100),
    segments:array(object({ to:point },{ controls:array(point,2,2) }),1,32) },{ bend:number(-2,2),bevel:number(0,1) })
] }
const componentFields = {
  parent:str, position:vector(-100,100), rotation:fields.rotation, scale:vector(.001,100),
  geometry, material:str, assetId:str
}
const unit = number(0,1)
const surfaceType = tag('wood','stone','marble','metal','plain','plaster','slate')
const maps = object({},{color:str,normal:str,roughness:str,metallic:str,occlusion:str,emissive:str})
const detail = {
  maps,offset:point,wrap:tag('repeat','mirror','clamp'),opacity:unit,alphaTest:unit,doubleSided:{type:'boolean'},
  emissive:fields.color,emissiveIntensity:number(0,50),occlusionStrength:unit,
  roughness:unit, metalness:unit, textureScale:{...array(number(.01,64),2,2),description:'UV repeats [U,V]'},
  orientation:{...number(-100,100),description:'UV rotation in radians'},seed:{...number(0,2147483647),type:'integer'},
  weathering:unit, variation:unit, imperfections:unit, normalStrength:number(0,3), bumpStrength:number(0,3)
}
const light = {id:str,color:fields.color,intensity:number(0,10000),position}
const shadow = {shadow:{type:'boolean'}}
const distance = number(.01,10000)
const lights = array({oneOf:[
  object({...light,type:tag('directional'),target:position},shadow),
  object({...light,type:tag('point'),distance},shadow),
  object({...light,type:tag('spot'),distance,target:position,angle:number(.01,1.57)},{...shadow,penumbra:unit})
]},0,12)
const environment = object({},{
  showRoom:{type:'boolean'},lights,fog:object({color:fields.color,density:number(0,2)}),
  toneMapping:tag('none','linear','aces','neutral'),exposure:number(.01,10),
  bloom:object({strength:number(0,5),threshold:number(0,20),radius:unit}),
  occlusion:object({radius:number(.001,100),intensity:unit},{samples:integer(2,32)}),
  resolutionScale:number(.25,2),shadowFilter:tag('basic','pcf','soft'),
  sky:fields.color, ground:fields.color, background:fields.color, ambientIntensity:number(0,10),
  sunColor:fields.color, sunIntensity:number(0,20), sunPosition:vector(-100,100),
  shadows:{type:'boolean'}, shadowBias:number(-.01,.01), shadowRadius:number(0,10),
  shadowSize:{oneOf:[512,1024,2048].map(n => number(n,n))}
})
const instanceFields = {
  position:componentFields.position, rotation:fields.rotation, scale:componentFields.scale,
  color:fields.color, material:str, geometry, surface:object({},{type:surfaceType,...detail})
}
const componentOverrides = array(object({ id:str },instanceFields),1,128)
export const definition = object({
  id:str, name:str, dimensions:fields.dimensions,
  materials:array(object({ id:str, type:surfaceType, color:fields.color },detail),1,32),
  components:array(object({ id:str },componentFields),1,128)
})
export const definitions = array(definition,0,48)
const builtin = { ...kind, enum:kind.enum.filter(k => k !== 'custom') }
export const xz = array(number(-8192,8192),2,2)
const radius = number(2,4096)
const yaw = number(-100,100)
const surface = tag('grass','meadow','earth','sand','rock','snow','gravel')
const region = {name:str,kind:tag('hill','mountain','valley','plain','settlement','lake','region'),center:xz,radius}
const settings = {height:number(-500,1000),yaw,surface}
const brush = object({center:xz,radius},{raise:number(-300,300),flatten:number(-500,1000),surface})
const alignment = {center:xz,metresPerPixel:number(.001,8192),yaw,opacity:unit}
const pixels = {type:'integer',minimum:1,maximum:512}
const reference = object({...alignment,width:pixels,height:pixels,rgba:{type:'string',minLength:8,maxLength:1398104}})
const generation = {name:str,size:array(number(64,4096),2,2),seed:detail.seed,base:number(-500,500),
  relief:number(0,250),waterLevel:number(-500,500)}
const terrain = object({...generation,regions:array(object({uid:str,...region},settings),0,128),
  edits:array(brush,0,256)},{reference})

const data = {...str,maxLength:22369624}
const resources = array({oneOf:[
  object({id:str,type:tag('rgba'),width:integer(1,4096),height:integer(1,4096),data}),
  object({id:str,type:tag('triangles'),data})
]},0,128)
const budgets = object({},{texturePixels:integer(1,4194304),triangles:integer(1,750000),resourceBytes:integer(1,16777216)})
export const portableWorld = object({ version:number(3,3), definitions,
  entities:array(object({ uid:str,kind,...fields,parent:{ oneOf:[str,{ type:'null' }] } },{ assetId:str,componentOverrides }),1,6000) },{environment,terrain,resources,budgets})
const count = (limit:number) => ({type:'integer',minimum:0,maximum:limit})
const references = (limit:number) => ({...array(str,1,limit),uniqueItems:true})
export const landscapeOptions = object({
  name:str,center:xz,seed:detail.seed,buildingCount:count(40),treeCount:count(500)
},{
  radius:number(25,250),density:number(.2,1),maxSlope:number(0,45),roadWidth:number(1,5),yaw,
  buildingAssetIds:references(12),vegetationAssetIds:references(12),marketAssetId:str,
  reuseUids:references(40),connections:references(4)
})
export const commands = {
  resources:object({resources}),
  remove_resource:object({resourceId:str}),
  budgets:object({budgets}),
  landscape:object({options:landscapeOptions}),
  terrain:object({terrain:object(generation)}),
  region:object({region:object(region,settings)}),
  update_region:object({uid:str,changes:object({},{...region,...settings})}),
  brush:object({edit:brush},{regionUid:str}),
  place:object({uid:str,at:xz},{regionUid:str,offset:number(-100,100),yaw}),
  map:object({reference:{oneOf:[reference,{type:'null'}]}}),
  align_map:object({changes:object({},alignment)}),
  environment:object({environment}),
  material:object({assetId:str,materialId:str,changes:object({},{type:surfaceType,color:fields.color,...detail})}),
  define:object({ definition }),
  replace:object({ assetId:str, definition }),
  instance_component:object({ uid:str,componentId:str,changes:object({},instanceFields) }),
  reset_instance_component:object({ uid:str,componentId:str }),
  component:object({ assetId:str, componentId:str, changes:object({},componentFields) }),
  instantiate:object({ assetId:str, parent:str },fields),
  create: object({ kind:builtin, parent:str },fields),
  duplicate: object({ uid:str },{ ...fields,parent:str }),
  update: object({ uids:{ ...array(str,1,6000), uniqueItems:true }, changes:object({}, { ...fields,parent:str }) }),
  delete: object({ uid:str })
}
export const batch = array({ oneOf:Object.entries(commands).map(([op,s]) =>
  object({ op:{ ...str, enum:[op] }, ...Object.fromEntries(s.required!.map(k => [k,s.properties![k]])) },s.properties))
},1,64)
