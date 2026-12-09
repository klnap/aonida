import { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, CONTENT_REDIRECT_PATH, createContentRequestHandler } from '@aonida/backend'
import type { Runtime } from '@aonida/backend'
import { Hono } from 'hono'

export function createContentHTTPAPI(runtime: Runtime): Hono {
  const app = new Hono()
  const handle = createContentRequestHandler(runtime.content)
  app.all(CONTENT_LOCALIZATION_PATH, context => handle(context.req.raw))
  app.all(CONTENT_REDIRECT_PATH, context => handle(context.req.raw))
  app.all(CONTENT_QUERY_PATH, context => handle(context.req.raw))
  return app
}
