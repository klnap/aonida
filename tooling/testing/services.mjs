import { randomUUID } from 'node:crypto'
import { LocalPostgres, LocalRedis } from './local-containers.mjs'
import { Wait } from 'testcontainers'

// Vitest snapshots process.env for workers after global setup, before test collection.
export default async function setup() {
  return startServices(process.env.AONIDA_TEST_SERVICES, process.env)
}

export async function startServices(profile, target, { profiling = false } = {}) {
  const resources = new AsyncDisposableStack()
  if (!['postgres', 'redis', 'cache'].includes(profile))
    throw new Error('Invalid AONIDA_TEST_SERVICES')
  const env = {}
  const containers = []
  function track(service, container) {
    resources.use(container)
    containers.push(`${service}:${container.getId().slice(0, 12)}`)
    return container
  }
  try {
    const database = new LocalPostgres('postgres:18')
      .withDatabase('postgres')
      .withUsername('postgres')
      .withPassword(randomUUID())
    if (profiling) database.withCommand(['postgres', '-c', 'shared_preload_libraries=pg_stat_statements'])
    const postgres = track('postgres', await database.start())
    env.AONIDA_TEST_POSTGRES_ADMIN_URL = postgres.getConnectionUri()

    if (profile === 'redis' || profile === 'cache') {
      const redis = track('redis',
        await new LocalRedis('redis:7-alpine').withPassword(randomUUID()).start(),
      )
      env.AONIDA_CACHE_REDIS_URL = env.AONIDA_JOBS_REDIS_URL = redis.getConnectionUrl()
    }
    if (profile === 'cache') {
      const valkey = track('valkey',
        await new LocalRedis('valkey/valkey:8-alpine')
          .withCommand(['valkey-server'])
          .withPassword(randomUUID())
          .withWaitStrategy(Wait.forListeningPorts())
          .start(),
      )
      env.AONIDA_CACHE_VALKEY_URL = valkey.getConnectionUrl()
    }
    const postgresHost = new URL(env.AONIDA_TEST_POSTGRES_ADMIN_URL).host
    const previousHost = target.AONIDA_TEST_POSTGRES_HOST
    resources.defer(() => {
      if (previousHost === undefined) delete target.AONIDA_TEST_POSTGRES_HOST
      else target.AONIDA_TEST_POSTGRES_HOST = previousHost
    })
    target.AONIDA_TEST_POSTGRES_HOST = postgresHost
    for (const [key, value] of Object.entries(env)) {
      if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)) {
        throw new Error('Service tests require local Docker')
      }
      const original = target[key]
      resources.defer(() => {
        if (original === undefined) delete target[key]
        else target[key] = original
      })
      target[key] = value
    }
    console.error('Test containers:', containers.join(' '))
    return () => resources.disposeAsync()
  } catch (error) {
    await resources.disposeAsync()
    if (error?.message === 'Could not find a working container runtime strategy') {
      throw new Error('Service tests require local Docker. Start Docker and verify docker info in the test environment.', { cause: error })
    }
    throw error
  }
}
