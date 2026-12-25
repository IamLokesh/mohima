import type { Command, Kind, LandscapeOptions, Position, World, XZ } from '@world/core'
import { array, batch, commands, kind, landscapeOptions, matches, object, position, str, xz, portableWorld } from '../../../packages/core/src/schema.ts'

type Query = { kind?:Kind, name?:string, tag?:string, parent?:string, ancestor?:string, near?:Position, radius?:number }
const views = ['front','rear','side','top','perspective','current'] as const
export type CaptureRequest = {
  tool:'capture_view', regionUid?:string, view?:typeof views[number], uids?:string[], selected?:boolean, assetId?:string,
  componentIds?:string[], isolate?:boolean, revision?:string, selectionRevision?:string
}
const ids = { ...array(str,1,32),uniqueItems:true }
export type BinaryImport =
  | {tool:'import_texture',revision:string,data:string}
  | {tool:'import_model',revision:string,data:string,assetId:string,name:string,parent?:string,position?:Position}
export type Operation =
  | BinaryImport
  | {tool:'render_diagnostics'}
  | {tool:'inspect_mesh',resourceId:string,firstVertex?:number,firstTriangle?:number,count?:number}
  | CaptureRequest
  | {tool:'preview_landscape',revision:string,options:LandscapeOptions,view?:'top'|'perspective'}
  | {tool:'inspect_terrain',at?:XZ,regionUid?:string}
  | { tool:'inspect_world' | 'get_editor_context' | 'list_assets' }
  | { tool:'query_entities' } & Query
  | { tool:'get_entity' | 'list_children', uid:string }
  | { tool:'execute_batch', commands:Command[], revision:string, selectionRevision?:string }
  | { tool:'get_asset', assetId:string, componentId?:string }
  | { tool:'import_world', revision:string, world:World }
  | { tool:'undo', revision:string }

const binary={...str,maxLength:22369624,pattern:'^[A-Za-z0-9+/]+={0,2}$'}
const start={type:'integer',minimum:0,maximum:100000}
const reads = {
  inspect_mesh:object({resourceId:str},{firstVertex:start,firstTriangle:start,count:{...start,minimum:1,maximum:1024}}),
  import_texture:object({revision:str,data:binary}),
  import_model:object({revision:str,data:binary,name:str,assetId:str},{parent:str,position}),
  render_diagnostics:object({}),
  preview_landscape:object({revision:str,options:landscapeOptions},{view:{...str,enum:['top','perspective']}}),
  inspect_terrain:object({},{at:xz,regionUid:str}),
  capture_view:object({},{
    regionUid:str,view:{ ...str,enum:[...views] },uids:ids,selected:{ type:'boolean' },assetId:str,
    componentIds:ids,isolate:{ type:'boolean' },revision:str,selectionRevision:str
  }),
  get_asset:object({ assetId:str },{ componentId:str }),
  import_world:object({ revision:str, world:portableWorld }),
  inspect_world: object({}),
  get_editor_context: object({}),
  list_assets: object({}),
  get_entity: object({ uid:str }),
  list_children: object({ uid:str }),
  query_entities: object({}, { kind,name:str,tag:str,parent:str,ancestor:str,near:position,
    radius:{ type:'number',minimum:0,maximum:100000 } }),
  undo: object({ revision:str })
}
const descriptions = {
  inspect_mesh:'Read decoded meshRef positions, UVs, normals and triangle indices. Zero-based firstVertex and firstTriangle with count per stream (default 128).',
  import_texture:'Decode base64 PNG or JPEG bytes. Reuses identical pixels. Use returned resourceId in surface maps.',
  import_model:'Import static self-contained GLB or glTF 2.0 bytes as base64. Each triangle primitive becomes a component. Optional parent creates an instance in the same undo step.',
  render_diagnostics:'Inspect viewport frame times, draws, triangles, approximate resident memory, stored resources and limits.',
  preview_landscape:'Plan generate_landscape without editing. Returns temporary IDs, placements and optionally a rendered JPEG when view is provided. Reuse the same revision and options to commit.',
  inspect_terrain:'List terrain settings, region UIDs and edits. Sample at [x,z] in metres, optionally local to regionUid. Returns elevation, water depth, material, coordinates and reference pixel.',
  capture_view:'Return rendered JPEG pixels and revision metadata. Default current camera. Use regionUid to frame geography. Choose uids, selected:true or an isolated definition by assetId. componentIds frame subtrees of one instance or definition. isolate:true hides other objects. Front +Z, side +X. Optional revision guards.',
  get_asset:'Inspect a custom definition or one of its components by ID.',
  import_world:'Replace current world with a portable v3 document. One undo. Does not save.',
  inspect_world:'Read saved-format live data and revision.',
  get_editor_context:'Read selected entity UIDs and precise selectedComponent including its component path, effective overrides and ancestry. For contextual edits supply both revisions and selected targets. Clarify empty or ambiguous references.',
  list_assets:'Local XYZ, Y up. Dimensions are unscaled. Pivot is height fraction above base (table 1, candle 0). dark_wood sets brown unless color supplied.',
  get_entity:'Inspect one UID including world position and bounds.',
  list_children:'Inspect direct children.',
  query_entities:'Combine exact filters. ancestor matches descendants. Pair near (world XYZ) with radius for origin distance.',
  undo:'Reverse the last edit or batch.'
}
const edits = {
  add_resources:['resources','Register unique RGBA8 or packed mesh records. Use import_model or import_texture for files.'],
  remove_resource:['remove_resource','Remove a resource if unused.'],
  set_resource_budgets:['budgets','Replace stored triangle, image pixel and binary byte limits. Empty object restores defaults.'],
  generate_landscape:['landscape','Generate a named site at world [x,z] metres. Set buildingCount (includes reuseUids of existing custom roots) to 0 for woodland. Otherwise grade a terrace with market, four lanes and optional roads to region UIDs in connections. Radius in metres (60), density (.8), maxSlope in degrees (18), roadWidth in metres (3), yaw in radians. Optional shared asset IDs replace defaults. Query site:<regionUid>, building, vegetation, market, road or route:<firstSegmentUid> tags then update_entities by UID. One undo.'],
  create_terrain:['terrain','Create geography once. Size [width,depth] in metres about origin, Y up. Room becomes untransformed root. Base and waterLevel are absolute elevations, relief scales seeded hills.'],
  add_region:['region','Name a circle at [x,z]. Height is rise for hill/mountain, depth for valley/lake, absolute elevation for plain/settlement. Region is a neutral landmark. Yaw in radians.'],
  update_region:['update_region','Patch a named geographic feature by persistent UID. Does not move placed entities.'],
  edit_terrain:['brush','Append a radial raise (negative lowers), flatten to absolute elevation or paint surface. Center in world XZ or local to regionUid.'],
  place_on_terrain:['place','Snap a top-level object or assembly to dry terrain at [x,z]. Optional regionUid uses local axes, yaw in radians, offset above ground.'],
  set_reference_map:['map','Embed up to 512 by 512 RGBA8 pixels as raw base64, top row north. Center [x,z], metresPerPixel, yaw radians, opacity. Null clears.'],
  align_reference_map:['align_map','Patch embedded image alignment and opacity.'],
  set_environment:['environment','Replace lighting, fog, bloom, occlusion, shadow, resolution and tone mapping settings. Empty environment restores defaults. Sun points toward origin.'],
  update_material:['material','Patch a shared material. maps contains image resource IDs. Occlusion uses red, roughness green, metallic blue. Texture scale is UV repeats, orientation in radians. Use update_instance_component with surface for local edits.'],
  define_asset:['define','Register a new definition. Indexed mesh uses flat XYZ and triangle indices, optional normals and UV. Relief uses row-major heights. Sweep carries a closed XY profile along XYZ points. Unit primitives are centered. Omit geometry and material for groups. Parent references component ID. Use assetId on a group to embed another definition in local units. Address nested parts as referenceId/partId.'],
  replace_asset:['replace','Replace a complete shared definition keeping its ID. Affects all instances.'],
  update_instance_component:['instance_component','Override a component on one entity UID only. Local transform, color, material ID or geometry. Use both revisions for a selection.'],
  reset_instance_component:['reset_instance_component','Remove all overrides on one instance component and inherit the shared definition.'],
  update_component:['component','Patch one shared component by ID. Applies to all instances.'],
  instantiate_asset:['instantiate','Create an independent entity using a shared definition. Parent is an entity UID. Color multiplies surface colors.'],
  create_entity:['create','Create under a parent UID. Use list_assets for defaults.'],
  duplicate_entity:['duplicate','Copy a subtree with optional root overrides.'],
  update_entities:['update','Apply changes to one or more UIDs.'],
  delete_entity:['delete','Remove a UID and its descendants.']
} as const
const selectionRevision = { ...str, description:'Pass for contextual edits from get_editor_context.' }
export const tools = [
  ...Object.entries(reads).map(([name,inputSchema]) => ({ name,inputSchema,description:descriptions[name as keyof typeof reads] })),
  ...Object.entries(edits).map(([name,[op,description]]) => {
    const schema = commands[op]
    return { name,description,inputSchema:{ ...schema,required:[...schema.required!,'revision'],
      properties:{ ...schema.properties,revision:str,selectionRevision } } }
  }),
  { name:'execute_batch',description:'Apply 1–64 ordered asset and entity operations atomically. One undo.',
    inputSchema:object({ revision:str,commands:batch },{ selectionRevision }) }
]

export function parseOperation(name:unknown, args:unknown):Operation {
  const spec = tools.find(t => t.name === name)
  if (!spec || !matches(spec.inputSchema,args)) throw Error('Invalid arguments or tool')
  const data = args as Record<string,unknown>
  if (name==='import_model' && data.position && !data.parent) throw Error('Position requires parent')
  if (name === 'capture_view') {
    const { uids,selected,assetId,componentIds,isolate,regionUid } = data as CaptureRequest
    if ([uids,selected,assetId,regionUid].filter(Boolean).length > 1 ||
        (componentIds && !assetId && !selected && uids?.length !== 1) ||
        (isolate && !uids && !selected && !assetId) || (assetId && isolate === false) || (regionUid && isolate))
      throw Error('Invalid capture target')
  }
  if (name === 'query_entities' && (('near' in data) !== ('radius' in data))) throw Error('Supply near and radius together')
  if (Object.hasOwn(edits,spec.name)) {
    const { revision,selectionRevision,...fields } = data
    return { tool:'execute_batch',revision,selectionRevision,
      commands:[{ op:edits[spec.name as keyof typeof edits][0],...fields }] } as Operation
  }
  return { tool:spec.name,...data } as Operation
}
