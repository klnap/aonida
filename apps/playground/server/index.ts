import { serveStatic } from '@hono/bun'
import { compress } from 'hono/compress'
import { fileURLToPath } from 'node:url'
import { createHealthHandler, createRuntime, jsonLogger } from '@klnap/cms'
import { postgres } from '@klnap/database-postgres'
import { config } from '../config.js'
import { createAdminAPI } from './admin-api.js'
import { createAuthentication } from '@klnap/database-postgres/authentication'
import { createContentHTTPAPI } from './content-api.js'
import { mountRemoteMcp } from './remote-mcp.js'
import { createLocalPublicMediaAPI, localPublicMediaPolicy } from './public-media.js'

const configuredMutationSetting = process.env.DASHBOARD_LOCAL_MUTATIONS
const legacyMutationSetting = process.env.TBD_CMS_LOCAL_MUTATIONS
if (configuredMutationSetting !== undefined && legacyMutationSetting !== undefined && configuredMutationSetting !== legacyMutationSetting) {
  throw new Error('DASHBOARD_LOCAL_MUTATIONS and TBD_CMS_LOCAL_MUTATIONS must agree when both are set.')
}
const localMutationSetting = configuredMutationSetting ?? legacyMutationSetting
if (localMutationSetting !== undefined && localMutationSetting !== '0' && localMutationSetting !== '1') {
  const settingName = configuredMutationSetting === undefined ? 'TBD_CMS_LOCAL_MUTATIONS' : 'DASHBOARD_LOCAL_MUTATIONS'
  throw new Error(`${settingName} must be 0 (read-only) or 1 (writable).`)
}
// This package is the explicitly local Playground server: it refuses production mode,
// only binds loopback, and only connects to the dedicated loopback development database.
const allowLocalMutations = localMutationSetting !== '0'
const localSearchSetting = process.env.DASHBOARD_LOCAL_SEARCH ?? '0'
if (localSearchSetting !== '0' && localSearchSetting !== '1') throw new Error('DASHBOARD_LOCAL_SEARCH must be 0 (disabled) or 1 (enabled).')
const allowLocalSearch = localSearchSetting === '1'

if (process.env.NODE_ENV === 'production') {
  throw new Error('The local Dashboard server refuses to run with NODE_ENV=production. Configure authentication before production hosting.')
}

const databaseUrl = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
let parsedDatabaseUrl: URL
try { parsedDatabaseUrl = new URL(databaseUrl) } catch { throw new Error('Dashboard requires a valid local DATABASE_URL.') }
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsedDatabaseUrl.hostname) || parsedDatabaseUrl.port !== '55432' || parsedDatabaseUrl.pathname !== '/tbdcms') {
  throw new Error('Dashboard only accepts the dedicated local tbdcms database on 127.0.0.1:55432. No other database connection was attempted.')
}

const port = Number(process.env.DASHBOARD_PORT ?? 4173)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DASHBOARD_PORT must be a valid TCP port.')
const publicMediaUrl = localPublicMediaPolicy(port, process.env.DASHBOARD_PUBLIC_MEDIA_IDS)
let runtime: Awaited<ReturnType<typeof createRuntime>>
try {
  runtime = await createRuntime({ ...config, ...(publicMediaUrl ? { contentAPI: { ...config.contentAPI, publicMediaUrl, publicMediaCollections: ['assets'] } } : {}), logger: jsonLogger(), database: postgres({ url: databaseUrl, maxConnections: 2, migrations: { folder: fileURLToPath(new URL('../migrations', import.meta.url)) } }) })
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unknown startup error.'
  const kind = error instanceof Error && 'code' in error && error.code === 'DATABASE_MIGRATION_ERROR' ? 'schema unavailable or incompatible (apply the migrations explicitly with bun run db:migrate)' : 'could not connect or start'
  console.error(`Dashboard startup failed (${kind}): ${message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database URL]').replace(/\b(password|passwd|secret|token)=\S+/gi, '$1=[redacted]')}`)
  process.exit(1)
}
const dashboardOrigins = [port, 4176].flatMap(candidate => [`http://127.0.0.1:${candidate}`, `http://localhost:${candidate}`])
const authentication = createAuthentication({
  databaseUrl,
  baseURL: process.env.AUTH_BASE_URL ?? `http://127.0.0.1:${port}`,
  trustedOrigins: [...new Set([...dashboardOrigins, ...(process.env.AUTH_TRUSTED_ORIGINS?.split(',').map(origin => origin.trim()).filter(Boolean) ?? [])])],
  secret: process.env.BETTER_AUTH_SECRET,
  production: false,
  logger: runtime.logger,
  // Remote MCP is optional and off unless the canonical resource URL is configured, for example http://127.0.0.1:4173/mcp.
  ...(process.env.REMOTE_MCP_URL ? { remote: { resource: process.env.REMOTE_MCP_URL } } : {}),
  ...(process.env.AUTH_TRUSTED_PROXY_HEADER ? { trustedProxyHeader: process.env.AUTH_TRUSTED_PROXY_HEADER } : {}),
})
const app = createAdminAPI(runtime, {
  allowLocalEditorialFeed: true,
  allowLocalMutations,
  allowLocalSearch,
  allowQueryPlayground: true,
  authentication,
  // Comments are attributed to the authenticated administrator, never to a fixed development identity.
  comments: async request => {
    // Comments are a human editorial feature; machine credentials do not post them.
    const resolved = await authentication.humanPrincipal(request)
    if (resolved.status !== 'ok') return undefined
    const actor = { id: resolved.principal.id, name: resolved.principal.name }
    return { actor, allows: (_subject, action) => action === 'read' || allowLocalMutations, mentionable: async () => [actor] }
  },
})
// Minimal, unauthenticated probes for the hosting platform. Detailed diagnostics stay on the protected Management API.
// Ready also requires a readable authentication schema; an installation awaiting its first administrator is ready.
const health = createHealthHandler(async () => {
  const database = await runtime.ready()
  if (!database.ready) return database
  return { ready: (await authentication.status()).schema === 'available' }
})
app.on(['GET', 'HEAD'], ['/health/live', '/health/ready'], context => health(context.req.raw))
const remoteMcp = authentication.remote ? mountRemoteMcp(app, authentication.remote, { port, allowLocalMutations, logger: runtime.logger }) : undefined
app.route('/', createContentHTTPAPI(runtime))
if (publicMediaUrl) app.route('/', createLocalPublicMediaAPI(runtime))
const assets = fileURLToPath(new URL('../dist/dashboard/', import.meta.url))
app.get('/dashboard', context => context.redirect(`/dashboard/${new URL(context.req.url).search}`))
app.use('/dashboard/_assets/*', compress())
app.get('/dashboard/_assets/*', serveStatic({
  root: assets,
  rewriteRequestPath: path => path.slice('/dashboard/'.length),
  onFound: (path, context) => {
    if (/-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/i.test(path)) {
      context.header('Cache-Control', 'public, max-age=31536000, immutable')
    }
  },
}), context => context.notFound())
app.get('/dashboard/*', async context => {
  context.header('Cache-Control', 'no-cache')
  return context.html(await Bun.file(`${assets}/index.html`).text())
})
app.get('/', context => context.redirect('/dashboard/'))

const server = Bun.serve({ fetch: app.fetch, hostname: '127.0.0.1', port })
console.log(`Dashboard API listening on http://127.0.0.1:${port}/api/admin (${allowLocalMutations ? 'local mutations enabled' : 'read-only'})`)

let closing = false
const shutdown = async (): Promise<void> => {
  if (closing) return
  closing = true
  server.stop(true)
  await Promise.allSettled([remoteMcp?.close(), runtime.close(), authentication.close()])
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
