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
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash ||
    !['localhost', host, '[::1]'].includes(url.hostname) || url.port !== String(port) || url.pathname !== `/${name}`) {
    throw new Error(`The Playground uses the local database ${name} on ${host}:${port}.`)
  }
  return value
}

export function playgroundPostgresBinding(): string {
  const { container, label } = playgroundPostgres
  const format = `{{index .Config.Labels "${label}"}} {{.State.Running}}{{range index .NetworkSettings.Ports "5432/tcp"}} {{.HostIp}}:{{.HostPort}}{{end}}`
  const result = Bun.spawnSync(['docker', 'inspect', '--format', format, container], { stderr: 'ignore' })
  return result.exitCode === 0 ? result.stdout.toString().trim() : ''
}
