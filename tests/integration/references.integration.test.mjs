import { createRequire } from 'node:module'
import { expect, test, vi } from 'vite-plus/test'
import {
  createAppServices,
  allSecretFieldPermissions,
  actorOperationContext,
} from 'aonida/internal'
import { migrate, postgres } from 'aonida/database/postgres'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import { runManagementCLI } from '../../packages/cli/src/index.js'
import { createManagementMcpServer } from '../../packages/mcp/src/index.js'
import { request } from '../../packages/mcp/src/management-client.js'

const { InMemoryTransport } = createRequire(
  new URL('../../packages/mcp/package.json', import.meta.url),
)('@modelcontextprotocol/server')

test('a live field grant change affects the same incoming reference through HTTP, CLI and local MCP', async () => {
  await withDatabase(async (url) => {
    await migrate({ url, folder: playgroundMigrations })
    const runtime = await createAppServices({
      models: [
        { id: 'categories', localization: 'none', fields: [{ name: 'identifier', type: 'text' }] },
        {
          id: 'articles',
          localization: 'none',
          fields: [{ name: 'category', type: 'relationship', relationTo: 'categories' }],
        },
      ],
      database: postgres({ url, maxConnections: 4 }),
    })
    const origin = new URL('http://127.0.0.1:4173')
    const credential = crypto.randomUUID()
    const actor = {
      type: 'machine',
      kind: 'secret',
      id: 'key:test',
      access: {
        permissions: ['references:read', 'content:draft', 'documents:read'],
        models: '*',
        locales: '*',
        fields: runtime.schema.models.map((m) => ({
          model: m.id,
          fields: m.fields.map((f) => ({ path: f.path, read: true, write: false })),
        })),
      },
    }
    const app = createAdminAPI(runtime, {
      authentication: {
        actor: async (req) =>
          req.headers.get('x-api-key') === credential
            ? { status: 'ok', actor, setCookies: [] }
            : { status: 'unauthenticated' },
      },
      runRequest: (actor, source, work) =>
        runtime.execution.run(
          {
            actor,
            context: actorOperationContext(
              actor,
              source,
              allSecretFieldPermissions(runtime.schema.models, actor),
            ),
          },
          () => work(actor),
        ),
    })
    const server = createManagementMcpServer({
      allowWrites: false,
      allowTranslation: false,
      call: (...args) => request(origin, ...args),
    })
    const [client, peer] = InMemoryTransport.createLinkedPair()
    let sequence = 0
    async function send(method, params) {
      const reply = Promise.withResolvers()
      client.onmessage = (message) =>
        'result' in message
          ? reply.resolve(message.result)
          : reply.reject(Error('Unexpected MCP response'))
      await client.send({ jsonrpc: '2.0', id: ++sequence, method, params })
      return reply.promise
    }
    try {
      const category = await runtime.api.create({
        model: 'categories',
        data: { identifier: 'target' },
      })
      const source = await runtime.api.create({
        model: 'articles',
        data: { category: category.id },
      })
      await runtime.api.reindexReferences({
        model: 'articles',
        context: { source: 'system', actor: { type: 'system' } },
      })
      const args = { model: 'categories', id: category.id, direction: 'incoming', stage: 'draft' }
      const expected = [expect.objectContaining({ sourceId: source.id })]
      expect((await runtime.api.inspectDependencies(args)).entries).toEqual(expected)
      await server.connect(peer)
      await client.start()
      await send('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
      await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      vi.stubEnv('AONIDA_API_KEY', credential)
      vi.stubGlobal('fetch', async (url, init) => {
        const headers = new Headers(init.headers)
        headers.set('host', origin.host)
        return app.request(String(url), { ...init, headers })
      })
      for (const read of [true, false, true]) {
        actor.access.fields.find((g) => g.model === 'articles').fields[0].read = read
        const http = await fetch(
          new URL(
            '/api/admin/management/v1/models/categories/documents/' +
              category.id +
              '/dependencies?direction=incoming&stage=draft',
            origin,
          ),
          { headers: { 'x-api-key': credential } },
        )
        const mcp = await send('tools/call', { name: 'aonida_get_references', arguments: args })
        const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
        let exit, cli
        try {
          exit = await runManagementCLI([
            'documents',
            'refs',
            'categories',
            category.id,
            '--direction',
            'incoming',
            '--stage',
            'draft',
            '--json',
            '--url',
            origin.origin,
          ])
          cli = JSON.parse(String(output.mock.calls.at(-1)[0]))
        } finally {
          output.mockRestore()
        }
        expect(http.status).toBe(read ? 200 : 403)
        expect(exit).toBe(read ? 0 : 1)
        expect(Boolean(mcp.isError)).toBe(!read)
        for (const result of [await http.json(), cli, mcp.structuredContent]) {
          if (read)
            expect(result).toMatchObject({
              contractVersion: 1,
              direction: 'incoming',
              stage: 'draft',
              entries: expected,
            })
          else {
            expect(result).toMatchObject({ error: { code: 'FORBIDDEN' } })
            expect(JSON.stringify(result)).not.toContain(source.id)
          }
          expect(JSON.stringify(result)).not.toContain(credential)
        }
      }
      expect((await runtime.api.inspectDependencies(args)).entries).toEqual(expected)
    } finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      await server.close()
      await client.close()
      await runtime.close()
    }
  })
}, 30000)
