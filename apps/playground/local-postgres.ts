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

export function verificationAdminUrl(): string {
  const value = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
  const admin = value && URL.parse(value)
  if (!admin || admin.host !== process.env.AONIDA_TEST_POSTGRES_HOST ||
      admin.username !== 'postgres' || !['postgres:', 'postgresql:'].includes(admin.protocol) ||
      !['localhost', playgroundPostgres.host, '[::1]'].includes(admin.hostname) ||
      !admin.port || !admin.password || admin.pathname !== '/postgres' || admin.search || admin.hash) {
    throw new Error('Run Playground verification through the Testcontainers runner.')
  }
  return value
}

export function playgroundDatabaseUrl(value = process.env.DATABASE_URL ?? playgroundPostgres.databaseUrl): string {
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error('Use a PostgreSQL URL for the local Aonida Playground.') }
  // Verification must target the disposable cluster, never the development database.
  const verification = process.env.AONIDA_VERIFICATION_DATABASE === '1'
  const admin = verification && new URL(verificationAdminUrl())
  const taskDatabase = admin &&
    (url.pathname === '/aonida_stabilization' || /^\/aonida_verification_[a-f0-9]{12}$/.test(url.pathname)) &&
    url.host === admin.host
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash ||
    !['localhost', host, '[::1]'].includes(url.hostname) || (verification ? !taskDatabase : url.port !== String(port) || url.pathname !== `/${name}`)) {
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
