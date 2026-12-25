import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

test('stdio negotiates MCP, lists tools and rejects malformed edits before contacting a room', () => {
  const input = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'update_entities', arguments: { uid: 'b', color: 'green' } } },
    { id: 4, method: 'ping' }
  ].map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n'
  const file = fileURLToPath(new URL('./operator.ts', import.meta.url))
  const proc = spawnSync(process.execPath, ['--experimental-strip-types', file], { input, encoding: 'utf8', timeout: 4000 })
  expect(proc.status, proc.stderr).toBe(0)
  const replies = proc.stdout.trim().split('\n').map(line => JSON.parse(line))
  expect(replies.map(r => r.id)).toEqual([1, 2, 3, 4])
  expect(replies[0].result.protocolVersion).toBe('2025-06-18')
  expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toEqual([
    'inspect_mesh','import_texture','import_model','render_diagnostics','preview_landscape', 'inspect_terrain', 'capture_view', 'get_asset', 'import_world', 'inspect_world', 'get_editor_context', 'list_assets', 'get_entity', 'list_children', 'query_entities', 'undo',
    'add_resources','remove_resource','set_resource_budgets','generate_landscape','create_terrain','add_region','update_region','edit_terrain','place_on_terrain','set_reference_map','align_reference_map',
    'set_environment', 'update_material', 'define_asset', 'replace_asset', 'update_instance_component', 'reset_instance_component', 'update_component', 'instantiate_asset', 'create_entity', 'duplicate_entity', 'update_entities', 'delete_entity', 'execute_batch'
  ])
  expect(replies[2].result.isError).toBe(true)
  expect(replies[2].result.content[0].text).toContain('Invalid arguments')
  expect(replies[3].result).toEqual({})
})

test('stdio delivers the rendered JPEG as an MCP image block separate from metadata', async () => {
  const jpeg = readFileSync(new URL('../../fixtures/test.jpg',import.meta.url))
  const metadata = { revision:'room:2',entityUids:['relic'],view:'front',width:640,height:640 }
  const server = createServer((req,res) => {
    req.resume()
    res.end(JSON.stringify({ result:{ ...metadata,image:jpeg.toString('base64') } }))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing loopback port')
    const proc = spawn(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('./operator.ts',import.meta.url))],{
      env:{ ...process.env,WORLD_STUDIO_PORT:String(address.port) },timeout:4000
    })
    let stdout = ''
    proc.stdout.setEncoding('utf8').on('data',chunk => { stdout += chunk })
    const closed = once(proc,'close')
    proc.stdin.end([
      { id:1,method:'initialize',params:{ protocolVersion:'2025-06-18' } },
      { id:2,method:'tools/call',params:{ name:'capture_view',arguments:{ view:'front',uids:['relic'] } } }
    ].map(m => JSON.stringify({jsonrpc:'2.0',...m})).join('\n')+'\n')
    expect((await closed)[0]).toBe(0)
    const [text,image] = JSON.parse(stdout.trim().split('\n')[1]).result.content
    expect(text.type).toBe('text')
    expect(JSON.parse(text.text)).toEqual(metadata)
    expect(image).toMatchObject({type:'image',mimeType:'image/jpeg'})
    expect(Buffer.from(image.data,'base64').equals(jpeg)).toBe(true)
  } finally {
    server.close()
  }
})
