import { getRequestListener } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { compress } from 'hono/compress'
import { resolve } from 'node:path'
import { createHealthHandler } from '@aonida/runtime'
import { createAdminAPI, createContentHTTPAPI, createLocalPublicMediaAPI, localPublicMediaPolicy, mountRemoteMcp } from '@aonida/api'
import { dashboardRedirect } from './dashboard-redirect.js'
import { createManagedApplication } from './managed/application-instance.js'
import type { ApplicationConfig } from './managed/config.js'

export interface ApplicationOptions {
  readonly root: string
  readonly production: boolean
  readonly assets?: string
  /** Public port for development. The API listens on a separate private address when Vite is active. */
  readonly port: number
  readonly developmentProxy?: boolean
}

export async function startApplication(config: ApplicationConfig, options: ApplicationOptions) {
  const { dashboard, administration, delivery } = config
  const allowWrites = administration?.readOnly !== true
  if (options.production && delivery?.localAssetIds?.length) throw new Error('Loopback media delivery is available only in development.')
  const publicMediaUrl = delivery?.localAssetIds?.length ? localPublicMediaPolicy(options.port, delivery.localAssetIds.join(',')) : undefined
  let application: Awaited<ReturnType<typeof createManagedApplication>> | undefined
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
    const managed = application = await createManagedApplication({
      ...config,
      ...(publicMediaUrl ? { contentAPI: { ...config.contentAPI, publicMediaUrl, publicMediaCollections: ['assets'] } } : {}),
    }, { root: options.root, production: options.production, developmentPort: options.port })
    const { runtime: cms, authentication: auth, origin } = managed

    const app = createAdminAPI(cms, {
      authentication: auth,
      runRequest: managed.runRequest,
      origin,
      production: options.production,
      allowLocalMutations: allowWrites,
      allowLocalEditorialFeed: dashboard?.developerTools?.editorialFeed ?? true,
      allowLocalSearch: dashboard?.developerTools?.search ?? false,
      allowQueryPlayground: dashboard?.developerTools?.queryPlayground ?? true,
      comments: async (_request, principal) => {
        const actor = { id: principal.id, name: principal.name }
        return {
          actor,
          allows: (_subject, action) => action === 'read' || allowWrites,
          mentionable: async (_subject, _anchor, query) => (await cms.accessManagement.lookupActiveUsers({ ...(query ? { query } : {}), limit: 100 })).map(user => ({ id: `user:${user.id}`, name: user.name })),
        }
      },
    })
    const health = createHealthHandler(async () => ({ ready: await managed.ready() }))
    app.on(['GET', 'HEAD'], ['/health/live', '/health/ready'], context => health(context.req.raw))
    if (auth.remote) endpoint = mountRemoteMcp(app, auth.remote, {
      port: options.port, origin, allowLocalMutations: allowWrites, logger: cms.logger,
    })
    app.route('/', createContentHTTPAPI(cms, auth, managed.runRequest, config.contentAPI?.anonymous !== false))
    if (publicMediaUrl) app.route('/', createLocalPublicMediaAPI(cms))
    if (options.assets) {
      const assets = options.assets
      app.on(['GET', 'HEAD'], ['/', '/dashboard', '/dashboard/*'], (context, next) => {
        const { pathname, search } = new URL(context.req.url)
        const redirect = dashboardRedirect(pathname, search)
        return redirect ? context.redirect(redirect.location, redirect.status) : next()
      })
      app.use('/dashboard/_assets/*', compress())
      app.get('/dashboard/_assets/*', serveStatic({
        root: assets,
        rewriteRequestPath: path => path.slice('/dashboard/'.length),
        onFound: (path, context) => {
          if (/-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/i.test(path)) context.header('Cache-Control', 'public, max-age=31536000, immutable')
        },
      }), context => context.notFound())
      app.on(['GET', 'HEAD'], ['/dashboard', '/dashboard/*'], async context => {
        context.header('Cache-Control', 'no-cache')
        return context.html(await readFile(resolve(assets, 'index.html'), 'utf8'))
      })
    }
    const hostname = '127.0.0.1'
    const listener = server = createServer(getRequestListener((request, { incoming }) => {
      const address = incoming.socket.remoteAddress
      return managed.dispatch(() => app.fetch(request, { requestIP: () => address ? { address } : null }))
    }))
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
