import { parseOperation } from './src/operations'
import { randomUUID } from 'node:crypto'
import type { Plugin, WebSocketClient } from 'vite'

export function operatorBridge(): Plugin {
  return {
    name: 'world-studio-operator',
    apply: 'serve',
    configureServer(server) {
      const editors = new Set<WebSocketClient>()
      const pending = new Map<string, { editor: WebSocketClient, finish: (data: unknown) => void }>()
      server.ws.on('world:ready', (_, editor) => {
        if (editors.has(editor)) return
        editors.add(editor)
        editor.socket.once('close', () => {
          editors.delete(editor)
          for (const call of pending.values()) {
            if (call.editor === editor) call.finish({ error: 'Editor disconnected. Inspect again.' })
          }
        })
      })
      server.ws.on('world:reply', (reply, editor) => {
        const call = pending.get(reply?.id)
        if (call && call.editor === editor) call.finish(reply)
      })
      server.middlewares.use('/__world_operator', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        function fail(error: string, status = 400) {
          res.statusCode = status
          res.end(JSON.stringify({ error }))
        }
        if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== '127.0.0.1:' + req.socket.localPort
          || req.headers.origin || req.headers['sec-fetch-site'] || req.method !== 'POST'
          || req.headers['content-type'] !== 'application/json' || req.headers['x-world-client'] !== 'stdio') {
          return fail('Local operator only', 403)
        }
        try {
          if (pending.size >= 8) return fail('Operator busy',429)
          let body = ''
          req.setEncoding('utf8')
          for await (const chunk of req) {
            body += chunk
            if (Buffer.byteLength(body) > 48*1024*1024) return fail('Request too large', 413)
          }
          const { name, arguments: args } = JSON.parse(body)
          if (Buffer.byteLength(body)>2097152 && !['import_world','import_model','import_texture','add_resources','execute_batch'].includes(name))
            return fail('Request too large',413)
          const request = parseOperation(name, args)
          if (editors.size !== 1) return fail('Open exactly one Mohima editor tab', 409)
          const [editor] = editors
          if (pending.size >= 8) return fail('Operator busy',429)
          const id = randomUUID()
          const timeout = request.tool === 'capture_view' || request.tool === 'preview_landscape' || request.tool.startsWith('import_') ? 60000 : 8000
          const deadline = Date.now() + timeout
          const timer = setTimeout(() => finish({ error: 'Editor timed out. Inspect again.' }), timeout)
          function finish(data: unknown) {
            clearTimeout(timer)
            pending.delete(id)
            res.end(JSON.stringify(data))
          }
          pending.set(id, { editor, finish })
          editor.send('world:request', { id, request, deadline })
        } catch {
          fail('Invalid operator request')
        }
      })
    }
  }
}
