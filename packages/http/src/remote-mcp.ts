import type { Hono } from 'hono'
import { createRemoteMcpEndpoint } from '@klnap/cms-mcp'
import type { Runtime } from '@klnap/cms-backend'
import type { RemoteMcp } from '@klnap/database-postgres/authentication'
import { request as managementRequest } from '@klnap/cms-mcp/management-client'
import { trustInternalRequest } from './admin-api.js'

/**
 * Composes Remote MCP into this server: the discovery documents and the endpoint, both outside /api/admin. Tool calls
 * reach the existing Management API in-process, with the principal established by the access-token check and no other:
 * the request object itself is registered as trusted, so no header, cookie or body can supply an identity.
 */
export function mountRemoteMcp(app: Hono, remote: RemoteMcp, options: { readonly port: number; readonly origin?: string; readonly allowLocalMutations: boolean; readonly logger: Runtime['logger'] }): { readonly close: () => Promise<void> } {
  const resource = new URL(remote.resource)
  const internal = new URL(options.origin ?? `http://127.0.0.1:${options.port}`)
  const endpoint = createRemoteMcpEndpoint({
    protect: (request, serve) => remote.protect(request, serve),
    callFor: principal => (method, path, body, signal) => managementRequest(internal, method, path, body, signal, async (input, init) => {
      const headers = new Headers(init.headers)
      headers.set('host', internal.host)
      return app.fetch(trustInternalRequest(new Request(input, { ...init, headers }), principal))
    }) as never,
    allowedHosts: [...new Set([resource.host, `127.0.0.1:${options.port}`, `localhost:${options.port}`])],
    allowWrites: options.allowLocalMutations,
    onError: error => options.logger({ level: 'warn', component: 'remote-mcp', event: 'protocol.error', message: error.message.slice(0, 200) }),
  })
  app.on(['GET', 'HEAD'], [...remote.discoveryPaths], context => remote.discovery(context.req.raw))
  app.all(resource.pathname, context => endpoint.fetch(context.req.raw))
  return endpoint
}
