import { spawnSync } from 'node:child_process'

const host = '127.0.0.1'
const port = 55432
const name = 'aonida'
const password = 'aonida-local'
const origin = `postgres://${name}:${password}@${host}:${port}`

export const playgroundPostgres = {
  host, port, name, password,
  container: 'aonida-playground-postgres',
  volume: 'aonida-playground-pgdata',
  label: 'com.aonida.playground',
  adminUrl: `${origin}/postgres`,
  databaseUrl: `${origin}/${name}`,
} as const

export function playgroundDatabaseUrl(value = process.env.DATABASE_URL ?? playgroundPostgres.databaseUrl): string {
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error('Use a PostgreSQL URL for the local Aonida Playground.') }
  // Keep the task-owned verification database on the same labeled local-only PostgreSQL container.
  const verification = process.env.AONIDA_VERIFICATION_DATABASE === '1'
  const isolatedAdmin = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
  let isolatedCluster = false
  if (isolatedAdmin) {
    try {
      const admin = new URL(isolatedAdmin)
      isolatedCluster = ['postgres:', 'postgresql:'].includes(admin.protocol) &&
        ['localhost', host, '[::1]'].includes(admin.hostname) && Boolean(admin.port) &&
        ['/postgres', '/template1'].includes(admin.pathname) && !admin.search && !admin.hash &&
        url.hostname === admin.hostname && url.port === admin.port
    } catch { isolatedCluster = false }
  }
  const taskDatabase = verification &&
    (url.pathname === '/aonida_stabilization' || /^\/aonida_verification_[a-f0-9]{12}$/.test(url.pathname)) &&
    (playgroundPostgresBinding() === 'true true 127.0.0.1:55432' || isolatedCluster)
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash ||
    !['localhost', host, '[::1]'].includes(url.hostname) || (verification ? !isolatedCluster && url.port !== String(port) : url.port !== String(port)) || (verification ? !taskDatabase : url.pathname !== `/${name}`)) {
    throw new Error(`The Playground uses the local database ${name} on ${host}:${port}.`)
  }
  return value
}

export function playgroundPostgresBinding(): string {
  const { container, label } = playgroundPostgres
  const format = `{{index .Config.Labels "${label}"}} {{.State.Running}}{{range index .NetworkSettings.Ports "5432/tcp"}} {{.HostIp}}:{{.HostPort}}{{end}}`
  const result = spawnSync('docker', ['inspect', '--format', format, container], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return result.status === 0 ? result.stdout.trim() : ''
}
