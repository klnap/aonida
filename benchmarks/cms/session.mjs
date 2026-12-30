import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { LocalPostgres } from '../../tooling/testing/local-containers.mjs'

const cluster = randomUUID()
await using postgres = await new LocalPostgres('postgres:18')
  .withUsername('postgres')
  .withPassword(randomUUID())
  .withDatabase('postgres')
  .withEnvironment({ POSTGRES_INITDB_ARGS: '--no-locale -E UTF8' })
  .withCommand([
    'postgres',
    '-c',
    'shared_preload_libraries=pg_stat_statements',
    '-c',
    `cluster_name=${cluster}`,
  ])
  .start()
const url = new URL(postgres.getConnectionUri())
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  throw new Error('Local Docker required')
url.pathname = '/stage12_app'
const shell = spawn('bash', ['--noprofile', '--norc', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    PGHOST: postgres.getHost(),
    PGPORT: String(postgres.getPort()),
    PGDATABASE: postgres.getDatabase(),
    PGUSER: postgres.getUsername(),
    PGPASSWORD: postgres.getPassword(),
    BENCH_CLUSTER: cluster,
    DATABASE_URL: url.href,
  },
})
const [status] = await once(shell, 'exit')
process.exitCode = status ?? 1
