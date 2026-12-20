import { InMemoryTransport } from '@modelcontextprotocol/server'
import { expect, test } from 'vite-plus/test'
import { createManagementMcpServer, ManagementClientError } from '../src/index.js'

test('advertises valid tool contracts and preserves translation field limits', async () => {
  const bodies: unknown[] = []
  const paths: string[] = []
  const server = createManagementMcpServer({
    allowWrites: true, allowTranslation: true,
    async call<T>(_method: string, path: string, body: unknown) {
      bodies.push(body)
      paths.push(path)
      if (path.endsWith('/models')) throw new ManagementClientError('Denied', 'FORBIDDEN', 1, 'not_applicable', 403)
      if (path.endsWith('/documents')) throw new ManagementClientError('Unavailable', 'LIFECYCLE_ACTION_DISABLED', 1, 'rejected', 400)
      return { contractVersion: 1 } as T
    },
  })
  const [client, peer] = InMemoryTransport.createLinkedPair()
  let id = 0
  async function send<T = unknown>(method: string, params: Record<string, unknown>) {
    const result = new Promise<T>((resolve, reject) => {
      client.onmessage = message => {
        if ('result' in message) resolve(message.result as T)
        else reject(new Error('Expected an MCP result'))
      }
    })
    await client.send({ jsonrpc: '2.0', id: ++id, method, params })
    return result
  }
  try {
    await server.connect(peer)
    await client.start()
    await send('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    type Tool = { inputSchema: { required?: string[] }; outputSchema: { required: string[] } }
    const { tools } = await send<{ tools: Tool[] }>('tools/list', {})
    for (const model of ['asset', ['asset'], ['asset', 'image', 'asset']])
      await send('tools/call', { name: 'aonida_list_media', arguments: { model, search: 'blue' } })
    expect(paths.map(path => new URL(path, 'https://example.test').search)).toEqual([
      '?model=asset&search=blue', '?model=asset&search=blue', '?model=asset%2Cimage&search=blue',
    ])
    for (const invalid of [{ model: [] }, { models: ['asset'] }, { model: 'asset,image' }])
      expect(await send('tools/call', { name: 'aonida_list_media', arguments: invalid })).toMatchObject({ isError: true })
    expect(paths).toHaveLength(3)
    const args = { model: 'article', id: 'article_1', sourceLocale: 'en', targetLocale: 'pl', fields: ['title'] }
    for (const mode of ['document', 'missing']) {
      const result = await send<{ isError?: boolean }>('tools/call', { name: 'aonida_translate', arguments: { ...args, mode } })
      expect(result.isError).toBeFalsy()
      expect(bodies.at(-1)).toEqual({ sourceLocale: 'en', targetLocale: 'pl', fields: ['title'] })
    }
    await send('tools/call', { name: 'aonida_list_tags', arguments: { search:'Editorial' } })
    expect(bodies.at(-1)).toEqual({ action:'list', search:'Editorial' })
    const command = { action:'create', name:'Editorial', color:'#113355' }
    await send('tools/call', { name: 'aonida_tags', arguments: { command } })
    expect(bodies.at(-1)).toEqual(command)
    const denied = await send<{ content: [{ text: string }]; structuredContent: unknown }>('tools/call', { name: 'aonida_list_models', arguments: {} })
    expect(denied).toMatchObject({ isError: true, structuredContent: { contractVersion: 1, error: { code: 'FORBIDDEN' } } })
    expect(JSON.parse(denied.content[0].text)).toEqual(denied.structuredContent)
    const disabled = await send('tools/call', { name: 'aonida_create_document', arguments: { model: 'article', data: { title: 'Draft' } } })
    expect(disabled).toMatchObject({ isError: true, structuredContent: { error: { code: 'LIFECYCLE_ACTION_DISABLED', outcome: 'rejected', retrySafe: false } } })
    for (const tool of tools) {
      const required = tool.inputSchema.required ?? []
      expect(required).toEqual([...new Set(required)])
      expect(tool.outputSchema.required).toEqual(['contractVersion'])
    }
  } finally { await server.close(); await client.close() }
})
