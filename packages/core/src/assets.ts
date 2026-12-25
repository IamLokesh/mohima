export type Position = [number, number, number]
export const finishes = {
  wood: [.75, 0], dark_wood: [.54, 0], metal: [.32, .78],
  wax: [.48, 0], matte: [.95, 0], gloss: [.22, 0]
}
export type Material = keyof typeof finishes
type Part = { shape: 'box' | 'sphere' | 'cylinder', at: Position, size: Position, accent?: string }
function part(at: Position, size: Position, shape: Part['shape'] = 'box', accent?: string): Part {
  return { at, size, shape, accent }
}
function legs(height: number) {
  return [-.41,.41].flatMap(x => [-.39,.39].map(z =>
    part([x,height/2,z],[.11,height,.12])))
}
function asset(dimensions: Position, color: string, material: Material, parts: Part[], pivot = 0) {
  return { dimensions, color, material, parts, pivot }
}
const solid = (shape: Part['shape']) => [part([0,.5,0],[1,1,1],shape)]
// Parts occupy a unit envelope. Pivot is the origin's fraction above the base.
export const assets = {
  custom: asset([1,1,1],'#ffffff','matte',[]),
  room: asset([8,4,6],'#c2d1c2','matte',[]),
  apple: asset([.46,.53,.46],'#ce382b','gloss',[],.405),
  basket: asset([1.62,.42,1.62],'#ca8846','wood',[]),
  box: asset([1,1,1],'#cccccc','matte',solid('box')),
  sphere: asset([1,1,1],'#cccccc','matte',solid('sphere')),
  cylinder: asset([1,1,1],'#cccccc','matte',solid('cylinder')),
  wall: asset([3,3,.14],'#e9decc','matte',solid('box')),
  beam: asset([3,.2,.2],'#86502e','wood',solid('box')),
  column: asset([.35,3,.35],'#dbd1bf','matte',solid('cylinder')),
  floor: asset([4,.12,4],'#c69a69','wood',solid('box')),
  table: asset([3.9,1.55,2.4],'#ac6237','wood',[
    ...legs(.89), part([0,.942,0],[1,.116,1])
  ],1),
  chair: asset([.92,1.92,.96],'#b47a49','wood',[
    ...legs(.44), part([0,.47,0],[1,.06,1]),
    ...[-.41,.41].map(x => part([x,.75,-.39],[.11,.5,.12])),
    ...[.76,.94].map(y => part([0,y,-.39],[.82,.12,.09]))
  ]),
  shelf: asset([1.8,2.4,.56],'#b78452','wood',[
    ...[-.47,.47].map(x => part([x,.5,0],[.06,1,1])),
    ...[.025,.34,.66,.975].map(y => part([0,y,0],[.88,.05,1]))
  ]),
  barrel: asset([1,1.35,1],'#a66434','wood',[
    part([0,.5,0],[.94,1,.94],'cylinder'),
    ...[.1,.5,.9].map(y => part([0,y,0],[1,.065,1],'cylinder','#413937'))
  ]),
  candle: asset([.2,.54,.2],'#ffe6ad','wax',[
    part([0,.435,0],[1,.87,1],'cylinder'), part([0,.935,0],[.07,.13,.07],'cylinder','#3b2920')
  ])
}
export type Kind = keyof typeof assets
