import { getRequestListener } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { compress } from 'hono/compress'
import { resolve } from 'node:path'
import { createHealthHandler } from '../execution/health.js'
import { atApiPath } from '../api/route-prefix.js'
import { createAdminAPI, createContentHTTPAPI, createLocalPublicMediaAPI, localPublicMediaPolicy, mountRemoteMcp } from '../api/index.js'
import { dashboardRedirect } from './dashboard-redirect.js'
import { createAppHost } from './instance.js'
import { deploymentPaths, requireProductionLogin, type AppConfig } from './config.js'

const browserPolicy = "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

export interface AppServerOptions {
  readonly root: string
  readonly production: boolean
  readonly assets?: string
  /** Public port for development. The API listens on a separate private address when Vite is active. */
  readonly port: number
  readonly developmentProxy?: boolean
}

export async function startApp(config: AppConfig, options: AppServerOptions) {
  if (options.production) requireProductionLogin(config)
  const { dashboard, administration, delivery } = config
  const { apiPath, dashboardPath } = deploymentPaths(config)
  const allowWrites = administration?.readOnly !== true
  if (options.production && delivery?.localAssetIds?.length) throw new Error('Loopback media delivery is available only in development.')
  const publicMediaUrl = delivery?.localAssetIds?.length ? localPublicMediaPolicy(options.port, delivery.localAssetIds.join(','), apiPath) : undefined
  let application: Awaited<ReturnType<typeof createAppHost>> | undefined
  let endpoint: ReturnType<typeof mountRemoteMcp> | undefined
  let server: ReturnType<typeof createServer> | undefined
  let closed: Promise<void> | undefined

  const close = () => closed ??= (async () => {
    const stopped = server?.listening ? new Promise<void>((done, reject) => {
      server!.close(error => error ? reject(error) : done())
    }) : Promise.resolve()
    const serverResult = await Promise.allSettled([stopped])
    const endpointResult = await Promise.allSettled([endpoint?.close()])
    const resourceResult = await Promise.allSettled([application?.close()])
    for (const result of [...serverResult, ...endpointResult, ...resourceResult]) if (result.status === 'rejected') throw result.reason
  })()

  try {
    const appInstance = application = await createAppHost({
      ...config,
      ...(publicMediaUrl ? { contentAPI: { ...config.contentAPI, publicMediaUrl, publicMediaCollections: ['assets'] } } : {}),
    }, { root: options.root, production: options.production, developmentPort: options.port, startOutboxWorker: true })
    const { services, authentication: auth, origin } = appInstance

    const app = createAdminAPI(services, {
      authentication: auth,
      runRequest: appInstance.runRequest,
      execute: appInstance.app.api.execute,
      origin,
      apiPath,
      production: options.production,
      allowLocalMutations: allowWrites,
      allowLocalEditorialFeed: dashboard?.developerTools?.editorialFeed ?? true,
      allowLocalSearch: dashboard?.developerTools?.search ?? true,
      allowQueryPlayground: dashboard?.developerTools?.queryPlayground ?? true,
      comments: async (_request, actor) => {
        const commentActor = { id: actor.id, name: actor.name }
        return {
          actor: commentActor,
          allows: (_subject, action) => action === 'read' || allowWrites,
          mentionable: async (_subject, _anchor, query) => (await services.accessManagement.lookupActiveUsers({ ...(query ? { query } : {}), limit: 100 })).map(user => ({ id: `user:${user.id}`, name: user.name })),
        }
      },
    })
    const health = createHealthHandler(async () => ({ ready: await appInstance.ready() }))
    app.on(['GET', 'HEAD'], ['/health/live', '/health/ready'], context => health(context.req.raw))
    if (auth.remote) endpoint = mountRemoteMcp(app, auth.remote, {
      port: options.port, origin, allowLocalMutations: allowWrites, logger: services.logger,
    })
    app.route('/', createContentHTTPAPI(services, auth, appInstance.runRequest, config.contentAPI?.anonymous !== false, config.telemetry ? services.logger : undefined))
    if (publicMediaUrl) app.route('/', createLocalPublicMediaAPI(services))
    if (options.assets) {
      const assets = options.assets
      const base = dashboardPath
      app.on(['GET', 'HEAD'], ['/', base, base + '/*'], (context, next) => {
        const { pathname, search } = new URL(context.req.url)
        const redirect = dashboardRedirect(pathname, search, base)
        return redirect ? context.redirect(redirect.location, redirect.status) : next()
      })
      app.use(base + '/_assets/*', compress())
      app.get(base + '/_assets/*', serveStatic({
        root: assets,
        rewriteRequestPath: path => path.slice(base.length + 1),
        onFound: (path, context) => {
          if (/-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/i.test(path)) context.header('Cache-Control', 'public, max-age=31536000, immutable')
        },
      }), context => context.notFound())
      app.on(['GET', 'HEAD'], [base, base + '/*'], async context => {
        context.header('Cache-Control', 'no-cache')
        const html = await readFile(resolve(assets, 'index.html'), 'utf8')
        // Only the built-in theme bootstrap needs inline execution.
        const nonce = randomBytes(24).toString('base64')
        context.header('Content-Security-Policy', `${browserPolicy}; script-src 'self' 'nonce-${nonce}'; worker-src 'self' blob:`)
        return context.html(html.replace('<script>', `<script nonce="${nonce}">`))
      })
    }
    const routes = atApiPath(app, apiPath)
    const hostname = '127.0.0.1'
    const handleRequest = getRequestListener((request, { incoming }) => {
      const address = incoming.socket.remoteAddress
      return appInstance.dispatch(() => routes.fetch(request, { requestIP: () => address ? { address } : null }))
    })
    const listener = server = createServer((request, response) => {
      // The Dashboard and sandboxed media supply their own response-specific CSP.
      response.setHeader('Content-Security-Policy', `${browserPolicy}; script-src 'none'`)
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Referrer-Policy', 'no-referrer')
      return handleRequest(request, response)
    })
    await new Promise<void>((ready, reject) => {
      listener.once('error', reject)
      listener.listen(options.developmentProxy ? 0 : options.port, hostname, () => {
        listener.off('error', reject)
        ready()
      })
    })
    const address = listener.address()
    if (!address || typeof address === 'string') throw new Error('The local API did not open a TCP listener.')
    return { url: new URL(`http://${hostname}:${address.port}`), close }
  } catch (error) {
    await close().catch(() => undefined)
    throw error
  }
}
