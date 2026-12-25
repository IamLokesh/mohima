import { createInterface } from 'node:readline'
import { tools, parseOperation } from './src/operations.ts'

const endpoint = new URL('/__world_operator', 'http://127.0.0.1:5173')
if (process.env.WORLD_STUDIO_PORT) {
  const port = Number(process.env.WORLD_STUDIO_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid local port')
  endpoint.port = String(port)
}

async function call(name: unknown, args: unknown) {
  try {
    parseOperation(name, args)
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-world-client': 'stdio' },
      body: JSON.stringify({ name, arguments: args }), redirect: 'error', signal: AbortSignal.timeout(name === 'capture_view' || name === 'preview_landscape' || String(name).startsWith('import_') ? 65000 : 10000)
    })
    const { error, result } = await response.json()
    if (error || !response.ok || !result) throw Error(error || 'Invalid editor response')
    if (name === 'capture_view' || name === 'preview_landscape' && result.image !== undefined) {
      const { image, ...metadata } = result
      if (typeof image !== 'string' || image.length > 2097152 || !image.startsWith('/9j/') ||
          !/^[a-zA-Z0-9+/]+={0,2}$/.test(image)) throw Error('Invalid JPEG response')
      return { content: [
        { type:'text', text:JSON.stringify(metadata) },
        { type:'image', mimeType:'image/jpeg', data:image }
      ] }
    }
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: String(error) }] }
  }
}

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
let initialized = false
async function dispatch(line: string) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return { id: null, error: { code: -32700, message: 'Parse error' } }
  }
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || ('id' in message && !['string', 'number'].includes(typeof message.id))) {
    return { id: null, error: { code: -32600, message: 'Invalid request' } }
  }
  const { id, method, params } = message
  if (id === undefined) return
  if (method === 'ping') return { id, result: {} }
  if (method === 'initialize' && typeof params?.protocolVersion === 'string') {
    initialized = true
    return { id, result: {
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'world-studio', version: '1.0.0' }
    } }
  }
  if (!initialized) return { id, error: { code: -32002, message: 'Initialize first' } }
  if (method === 'tools/list') return { id, result: { tools } }
  if (method === 'tools/call') {
    return { id, result: await call(params?.name, params?.arguments === undefined ? {} : params.arguments) }
  }
  return { id, error: { code: -32601, message: 'Method not found' } }
}

for await (const line of createInterface({ input: process.stdin })) {
  const reply = await dispatch(line)
  if (reply) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...reply }) + '\n')
}
