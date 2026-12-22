import { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from './content-http.js'
import type { AppServices } from 'aonida/internal'
import { ContentError } from '@aonida/modules/content'
import { bindContentCredential } from 'aonida/internal'
import type { AdminAuthentication } from '@aonida/modules/auth'
import type { RunAppRequest } from './execution.js'
import { Hono } from 'hono'

export function createContentHTTPAPI(runtime: AppServices, authentication: Pick<AdminAuthentication, 'actor'>, runRequest: RunAppRequest, anonymous = true): Hono {
  const app = new Hono()
  const handle = async (request: Request): Promise<Response> => {
    const requestId = crypto.randomUUID()
    const key = request.headers.get('x-api-key')
    if (key === null && !anonymous) return authError(401, 'API_KEY_REQUIRED', 'This Content API requires an API key.')
    if (key === null) return runRequest(undefined, 'local-api', () => createContentRequestHandler(runtime.content)(request, requestId), requestId, request)
    const resolved = await authentication.actor(request)
    if (resolved.status !== 'ok' || resolved.actor.type !== 'machine') return authError(401, 'UNAUTHENTICATED', 'Send a valid API key.')
    try {
      const redirect = new URL(request.url).pathname === CONTENT_REDIRECT_PATH
      return await runRequest(resolved.actor, 'local-api', actor => {
        if (!actor || actor.type !== 'machine') return authError(401, 'UNAUTHENTICATED', 'Send a valid API key.')
        const content = bindContentCredential(runtime.content, runtime.schema, actor, redirect,
          redirect && runtime.permissions.has('redirects:resolve'))
        return createContentRequestHandler(content)(request, requestId)
      }, requestId, request)
    } catch (error) {
      // The bundled framework and workspace module can resolve ContentError
      // through distinct package entry points. Preserve the public 403 contract
      // across that boundary using its stable error shape.
      if (error instanceof ContentError && error.status === 403) return authError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key does not grant the requested access.')
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403 &&
          'code' in error && typeof error.code === 'string' && 'message' in error && typeof error.message === 'string') {
        return authError(403, 'CONTENT_KEY_FORBIDDEN', 'This API key does not grant the requested access.')
      }
      throw error
    }
  }
  app.all(CONTENT_LOCALIZATION_PATH, context => handle(context.req.raw))
  app.all(CONTENT_REDIRECT_PATH, context => handle(context.req.raw))
  app.all(CONTENT_QUERY_PATH, context => handle(context.req.raw))
  return app
}

function authError(status: number, code: string, detail: string): Response {
  const requestId = crypto.randomUUID()
  return Response.json({ type: `urn:aonida:problem:${code.toLowerCase().replaceAll('_', '-')}`, title: status === 401 ? 'Unauthorized' : 'Forbidden', status, code, detail, requestId },
    { status, headers: { 'X-Request-Id': requestId, 'Cache-Control': 'private, no-store', 'Content-Type': 'application/problem+json; charset=UTF-8', 'X-Content-Type-Options': 'nosniff' } })
}
