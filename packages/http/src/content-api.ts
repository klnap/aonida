import { CONTENT_LOCALIZATION_PATH, CONTENT_QUERY_PATH, createContentRequestHandler } from '@klnap/cms'
import type { Runtime } from '@klnap/cms'
import { Hono } from 'hono'

export function createContentHTTPAPI(runtime: Runtime): Hono {
  const app = new Hono()
  const handle = createContentRequestHandler(runtime.content)
  app.all(CONTENT_LOCALIZATION_PATH, context => handle(context.req.raw))
  app.all(CONTENT_QUERY_PATH, context => handle(context.req.raw))
  return app
}
