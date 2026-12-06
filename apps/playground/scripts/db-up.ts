const container = 'tbd-cms-playground-postgres'
const database = 'tbdcms'
const user = 'tbdcms'
const password = 'tbdcms-local'
const hostPort = 55432

const inspection = Bun.spawnSync(['docker', 'inspect', '--format', '{{.State.Running}}', container], { stdout: 'pipe', stderr: 'ignore' })
if (inspection.exitCode !== 0) {
  const run = Bun.spawnSync([
    'docker', 'run', '-d', '--name', container, '--restart', 'unless-stopped', '--label', 'com.tbdcms.playground=true',
    '--volume', 'tbd-cms-playground-pgdata:/var/lib/postgresql',
    '--publish', `127.0.0.1:${hostPort}:5432`,
    '--env', `POSTGRES_DB=${database}`, '--env', `POSTGRES_USER=${user}`, '--env', `POSTGRES_PASSWORD=${password}`,
    'postgres:18',
  ], { stdout: 'ignore', stderr: 'pipe' })
  if (run.exitCode !== 0) throw new Error(`Could not create the dedicated Dashboard PostgreSQL container: ${new TextDecoder().decode(run.stderr).trim()}`)
  console.log('Created the persistent local Dashboard PostgreSQL container.')
} else {
  const ownership = Bun.spawnSync(['docker', 'inspect', '--format', '{{ index .Config.Labels "com.tbdcms.playground" }}', container], { stdout: 'pipe', stderr: 'ignore' })
  if (new TextDecoder().decode(ownership.stdout).trim() !== 'true') throw new Error(`Container name ${container} is already in use and is not labeled as owned by the Playground. It was left untouched.`)
  if (new TextDecoder().decode(inspection.stdout).trim() === 'false') {
  const start = Bun.spawnSync(['docker', 'start', container], { stdout: 'ignore', stderr: 'pipe' })
  if (start.exitCode !== 0) throw new Error(`Could not start ${container}: ${new TextDecoder().decode(start.stderr).trim()}`)
  console.log('Started the existing local Dashboard PostgreSQL container.')
  } else {
  console.log('The dedicated local Dashboard PostgreSQL container is already running.')
  }
}

for (let attempt = 0; attempt < 45; attempt += 1) {
  const ready = Bun.spawnSync(['docker', 'exec', container, 'pg_isready', '-U', user, '-d', database], { stdout: 'ignore', stderr: 'ignore' })
  if (ready.exitCode === 0) {
    console.log(`PostgreSQL is ready on 127.0.0.1:${hostPort}; data persists in Docker volume tbd-cms-playground-pgdata.`)
    process.exit(0)
  }
  await new Promise(resolve => setTimeout(resolve, 1000))
}
throw new Error(`PostgreSQL did not become ready. The container ${container} remains available for inspection.`)
export {}

