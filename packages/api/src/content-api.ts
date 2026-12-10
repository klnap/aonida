import { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from '@aonida/runtime'
import type { Runtime } from '@aonida/runtime'
import { ContentError } from '@aonida/runtime'
import { bindContentCredential } from '@aonida/runtime/internal'
import type { AdminAuthentication } from '@aonida/modules/auth'
import type { RunManagedRequest } from './execution.js'
import { Hono } from 'hono'

export function createContentHTTPAPI(runtime: Runtime, authentication: Pick<AdminAuthentication, 'principal'>, runRequest: RunManagedRequest, anonymous = true): Hono {
  const app = new Hono()
  const handle = async (request: Request): Promise<Response> => {
    const key = request.headers.get('x-api-key')
    if (key === null && !anonymous) return authError(401, 'API_KEY_REQUIRED', 'This Content API requires an API key.')
    if (key === null) return runRequest(undefined, 'local-api', () => createContentRequestHandler(runtime.content)(request))
    const resolved = await authentication.principal(request)
    if (resolved.status !== 'ok' || resolved.principal.type !== 'machine') return authError(401, 'UNAUTHENTICATED', 'Send a valid API key.')
    try {
      const redirect = new URL(request.url).pathname === CONTENT_REDIRECT_PATH
      return await runRequest(resolved.principal, 'local-api', principal => {
        if (!principal || principal.type !== 'machine') return authError(401, 'UNAUTHENTICATED', 'Send a valid API key.')
        const content = bindContentCredential(runtime.content, runtime.schema, principal, redirect,
          redirect && runtime.permissions.has('redirects:resolve'))
        return createContentRequestHandler(content)(request)
      })
    } catch (error) {
      if (error instanceof ContentError && error.status === 403) return authError(403, error.code, error.message)
      throw error
    }
  }
  app.all(CONTENT_LOCALIZATION_PATH, context => handle(context.req.raw))
  app.all(CONTENT_REDIRECT_PATH, context => handle(context.req.raw))
  app.all(CONTENT_QUERY_PATH, context => handle(context.req.raw))
  return app
}

function authError(status: number, code: string, detail: string): Response {
  return Response.json({ type: 'about:blank', title: status === 401 ? 'Unauthorized' : 'Forbidden', status, code, detail, requestId: crypto.randomUUID() },
    { status, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/problem+json; charset=UTF-8', 'X-Content-Type-Options': 'nosniff' } })
}
