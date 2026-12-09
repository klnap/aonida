import { serveStatic } from '@hono/bun'
import { compress } from 'hono/compress'
import { resolve } from 'node:path'
import { createHealthHandler, jsonLogger } from '@aonida/backend'
import { createAdminAPI, createContentHTTPAPI, createLocalPublicMediaAPI, localPublicMediaPolicy, mountRemoteMcp } from '@aonida/http'
import { createAuthentication } from '@aonida/database-postgres/authentication'
import { dashboardRedirect } from './dashboard-redirect.js'
import { migrationOptions } from './config.js'
import { createApplicationRuntime } from './runtime.js'
import type { ApplicationConfig } from './config.js'

export interface ApplicationOptions {
  readonly root: string
  readonly production: boolean
  readonly assets?: string
  /** Public port for development. The API listens on a separate private address when Vite is active. */
  readonly port: number
  readonly developmentProxy?: boolean
}

export async function startApplication(config: ApplicationConfig, options: ApplicationOptions) {
  const { dashboard, administration, delivery, authentication: authConfig, remoteMcp: remoteConfig } = config
  const allowWrites = administration?.readOnly !== true
  const logger = config.logger ?? jsonLogger()
  const originValue = authConfig?.baseURL ?? process.env.AUTH_BASE_URL ??
    (options.production ? undefined : `http://127.0.0.1:${options.port}`)
  if (!originValue) throw new Error('Production requires AUTH_BASE_URL with the public HTTPS origin.')
  let origin: URL
  try { origin = new URL(originValue) }
  catch { throw new Error('AUTH_BASE_URL must be an absolute HTTP(S) origin.') }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password ||
    origin.pathname !== '/' || origin.search || origin.hash) throw new Error('AUTH_BASE_URL must be an HTTP(S) origin without credentials or a path.')

  if (options.production && delivery?.localAssetIds?.length) throw new Error('Loopback media delivery is available only in development.')
  const publicMediaUrl = delivery?.localAssetIds?.length ? localPublicMediaPolicy(options.port, delivery.localAssetIds.join(',')) : undefined
  const { url } = migrationOptions(config, options.root)
  let authentication: ReturnType<typeof createAuthentication> | undefined
  let runtime: Awaited<ReturnType<typeof createApplicationRuntime>> | undefined
  let endpoint: ReturnType<typeof mountRemoteMcp> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  let closed: Promise<void> | undefined

  const close = () => closed ??= (async () => {
    await server?.stop(true)
    const settled = await Promise.allSettled([endpoint?.close(), runtime?.close(), authentication?.close()])
    for (const result of settled) if (result.status === 'rejected') throw result.reason
  })()

  try {
    const cms = await createApplicationRuntime({
      ...config,
      logger,
      ...(publicMediaUrl ? { contentAPI: { ...config.contentAPI, publicMediaUrl, publicMediaCollections: ['assets'] } } : {}),
    }, { root: options.root })
    runtime = cms
    const auth = createAuthentication({
      ...authConfig,
      databaseUrl: url,
      baseURL: origin.origin,
      trustedOrigins: authConfig?.trustedOrigins ?? [origin.origin],
      availablePermissions: cms.permissions.all().map(permission => permission.id),
      secret: authConfig?.secret ?? process.env.BETTER_AUTH_SECRET,
      production: options.production,
      logger,
      email: cms.email,
      ...(authConfig?.passwordRecovery === undefined ? {} : { passwordRecovery: authConfig.passwordRecovery }),
      ...(authConfig?.emailOtp === undefined ? {} : { emailOtp: authConfig.emailOtp }),
      ...(remoteConfig ? { remote: remoteConfig } : {}),
    })
    authentication = auth
    if (options.production && cms.schema.models.some(model => model.upload?.storage === 'local') &&
      !config.storage?.some(provider => provider.id === 'local' && provider.durable === true)) {
      throw new Error('Production LocalStorage requires an explicitly configured durable filesystem provider, for example localStorage({ directory, durable: true }).')
    }
    const usable = async () => {
      const [databaseStatus, authStatus] = await Promise.all([cms.ready(), auth.status()])
      return databaseStatus.ready && authStatus.schema === 'available'
    }
    const migration = await cms.database!.operations!.migrationStatus()
    if (migration.state !== 'up-to-date') {
      throw new Error(`Migration history is ${migration.state}. ${migration.detail ?? ''} Check with aonida migration:status and apply reviewed migrations with aonida migrate.`)
    }
    if (!await usable()) throw new Error('The database or authentication schema is unavailable. Check the connection and apply the application migrations.')

    const app = createAdminAPI(cms, {
      authentication: auth,
      origin: origin.origin,
      production: options.production,
      allowLocalMutations: allowWrites,
      allowLocalEditorialFeed: dashboard?.developerTools?.editorialFeed ?? true,
      allowLocalSearch: dashboard?.developerTools?.search ?? false,
      allowQueryPlayground: dashboard?.developerTools?.queryPlayground ?? true,
      comments: async request => {
        const resolved = await auth.humanPrincipal(request)
        if (resolved.status !== 'ok') return undefined
        const actor = { id: resolved.principal.id, name: resolved.principal.name }
        return {
          actor,
          allows: (_subject, action) => action === 'read' || allowWrites,
          mentionable: async (_subject, _anchor, query) => (await cms.accessManagement.lookupActiveUsers({ ...(query ? { query } : {}), limit: 100 })).map(user => ({ id: user.id, name: user.name })),
        }
      },
    })
    const health = createHealthHandler(async () => ({ ready: await usable() }))
    app.on(['GET', 'HEAD'], ['/health/live', '/health/ready'], context => health(context.req.raw))
    if (auth.remote) endpoint = mountRemoteMcp(app, auth.remote, {
      port: options.port, origin: origin.origin, allowLocalMutations: allowWrites, logger,
    })
    app.route('/', createContentHTTPAPI(cms, auth, config.contentAPI?.anonymous !== false))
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
        return context.html(await Bun.file(resolve(assets, 'index.html')).text())
      })
    }
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: options.developmentProxy ? 0 : options.port,
      fetch: (request, socket) => app.fetch(request, socket),
    })
    return { url: server.url, close }
  } catch (error) {
    await close().catch(() => undefined)
    throw error
  }
}
