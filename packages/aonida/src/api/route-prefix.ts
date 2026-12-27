import { Hono } from 'hono'

/** Exposes an assembled canonical /api router at the application's configured API base. */
export function atApiPath(app: Hono, apiPath = '/api'): Hono {
  const base = apiPath === '/' ? '' : apiPath.replace(/\/$/, '')
  if (!base || base === '/api') return app

  const mounted = new Hono()
  mounted.all('*', context => {
    const request = context.req.raw
    const url = new URL(request.url)
    if (url.pathname === base || url.pathname.startsWith(base + '/')) {
      url.pathname = '/api' + url.pathname.slice(base.length)
      // A stream needs a writable RequestInit in the Node adapter. Never buffer uploads.
      const { method, headers, body, signal } = request
      const init = { method, headers, body, signal, duplex: 'half' as const }
      return app.fetch(new Request(url, init), context.env)
    }
    // Hono matches decoded segments, including percent-encoded aliases of /api.
    const path = context.req.path
    if (path === '/api' || path.startsWith('/api/')) return context.notFound()
    return app.fetch(request, context.env)
  })
  return mounted
}
