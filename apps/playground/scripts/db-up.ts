import { playgroundPostgres, playgroundPostgresBinding } from '../local-postgres.js'

const { container, host, port, name, password, label, volume } = playgroundPostgres

const inspection = Bun.spawnSync(['docker', 'inspect', '--format', '{{.State.Running}}', container], { stdout: 'pipe', stderr: 'ignore' })
if (inspection.exitCode !== 0) {
  const run = Bun.spawnSync([
    'docker', 'run', '-d', '--name', container, '--restart', 'unless-stopped', '--label', `${label}=true`,
    '--volume', `${volume}:/var/lib/postgresql`,
    '--publish', `${host}:${port}:5432`,
    '--env', `POSTGRES_DB=${name}`, '--env', `POSTGRES_USER=${name}`, '--env', `POSTGRES_PASSWORD=${password}`,
    'postgres:18',
  ], { stdout: 'ignore', stderr: 'pipe' })
  if (run.exitCode !== 0) throw new Error(`Could not create the dedicated Dashboard PostgreSQL container: ${new TextDecoder().decode(run.stderr).trim()}`)
  console.log('Created the persistent local Dashboard PostgreSQL container.')
} else {
  if (!playgroundPostgresBinding().startsWith('true ')) throw new Error(`Container name ${container} is already in use and is not labeled as owned by the Playground. It was left untouched.`)
  if (new TextDecoder().decode(inspection.stdout).trim() === 'false') {
    const start = Bun.spawnSync(['docker', 'start', container], { stdout: 'ignore', stderr: 'pipe' })
    if (start.exitCode !== 0) throw new Error(`Could not start ${container}: ${new TextDecoder().decode(start.stderr).trim()}`)
    console.log('Started the existing local Dashboard PostgreSQL container.')
  } else {
    console.log('The dedicated local Dashboard PostgreSQL container is already running.')
  }
}

for (let attempt = 0; attempt < 45; attempt += 1) {
  const ready = Bun.spawnSync(['docker', 'exec', container, 'pg_isready', '-U', name, '-d', name], { stdout: 'ignore', stderr: 'ignore' })
  if (ready.exitCode === 0) {
    console.log(`PostgreSQL is ready on ${host}:${port}/${name}.`)
    process.exit(0)
  }
  await new Promise(resolve => setTimeout(resolve, 1000))
}
throw new Error(`PostgreSQL did not become ready. The container ${container} remains available for inspection.`)
export {}

