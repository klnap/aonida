import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { RedisContainer } from '@testcontainers/redis'
import { afterEach, expect, test, vi } from 'vite-plus/test'
import setup from '../testing/services.mjs'
import { verificationAdminUrl } from '../../apps/playground/local-postgres.ts'
import { LocalPostgres, LocalRedis } from '../testing/local-containers.mjs'

test('dynamic service ports bind only to loopback and reject wildcard publication', async () => {
  for (const service of [new LocalPostgres('postgres:18'), new LocalRedis('redis:7-alpine')]) {
    await service.beforeContainerCreated()
    expect(Object.values(service.hostConfig.PortBindings).flat()).toEqual([{ HostIp: '127.0.0.1', HostPort: '0' }])
    const inspect = hostIp => ({ ports: { '1234/tcp': [{ hostIp, hostPort: 30301 }] } })
    await service.containerStarting(inspect('127.0.0.1'), false)
    await expect(service.containerStarting(inspect('0.0.0.0'), false)).rejects.toThrow('loopback')
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

test('verification rejects ambient, mismatched and development PostgreSQL endpoints', async () => {
  for (const [user, host] of [['postgres', undefined], ['postgres', '127.0.0.1:30002'], ['aonida', '127.0.0.1:55432']]) {
    vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', `postgres://${user}:test@127.0.0.1:55432/postgres`)
    vi.stubEnv('AONIDA_TEST_POSTGRES_HOST', host)
    expect(verificationAdminUrl).toThrow('Testcontainers')
    vi.resetModules()
    await expect(import('../testing/postgres/support.ts')).rejects.toThrow('Testcontainers')
  }
  vi.resetModules()
  vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', 'postgres://postgres:test@127.0.0.1:55432/postgres')
  expect((await import('../testing/postgres/support.ts')).playgroundAdminUrl).toBe(verificationAdminUrl())
})

test('workers refuse missing or nonlocal endpoints before suites can skip', async () => {
  vi.stubEnv('AONIDA_TEST_SERVICES', 'redis')
  vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', 'postgres://postgres:test@127.0.0.1:30001/postgres')
  vi.stubEnv('AONIDA_CACHE_REDIS_URL', undefined)
  await expect(import('../testing/require-services.mjs')).rejects.toThrow('Missing test service endpoint: AONIDA_CACHE_REDIS_URL')
  vi.resetModules()
  vi.stubEnv('AONIDA_CACHE_REDIS_URL', 'redis://:test@example.invalid:30002')
  await expect(import('../testing/require-services.mjs')).rejects.toThrow('Invalid local test service endpoint: AONIDA_CACHE_REDIS_URL')
})

test('one cache suite publishes shared endpoints and releases them in reverse order', async () => {
  vi.stubEnv('AONIDA_TEST_SERVICES', 'cache')
  vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', 'previous')
  vi.stubEnv('AONIDA_CACHE_REDIS_URL', undefined)
  const stopped = []
  const pg = vi.spyOn(PostgreSqlContainer.prototype, 'start').mockResolvedValue({
    getId: () => 'postgres-test',
    getConnectionUri: () => 'postgres://localhost:30001/postgres',
    [Symbol.asyncDispose]: async () => {
      stopped.push('postgres')
    },
  })
  const redis = vi.spyOn(RedisContainer.prototype, 'start')
  for (const port of [30002, 30003]) {
    redis.mockResolvedValueOnce({
      getId: () => `cache-${port}`,
      getConnectionUrl: () => `redis://localhost:${port}`,
      [Symbol.asyncDispose]: async () => {
        stopped.push(port)
      },
    })
  }
  const teardown = await setup()
  try {
    expect(pg).toHaveBeenCalledTimes(1)
    expect(redis).toHaveBeenCalledTimes(2)
    expect(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL).toBe('postgres://localhost:30001/postgres')
    expect(process.env.AONIDA_TEST_POSTGRES_HOST).toBe('localhost:30001')
    expect(process.env.AONIDA_CACHE_REDIS_URL).toBe('redis://localhost:30002')
    expect(process.env.AONIDA_JOBS_REDIS_URL).toBe(process.env.AONIDA_CACHE_REDIS_URL)
    expect(process.env.AONIDA_CACHE_VALKEY_URL).toBe('redis://localhost:30003')
  } finally {
    await teardown()
  }
  expect(stopped).toEqual([30003, 30002, 'postgres'])
  expect(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL).toBe('previous')
  expect(process.env.AONIDA_CACHE_REDIS_URL).toBeUndefined()
})

test('a Redis startup failure still stops PostgreSQL', async () => {
  vi.stubEnv('AONIDA_TEST_SERVICES', 'redis')
  const stop = vi.fn()
  vi.spyOn(PostgreSqlContainer.prototype, 'start').mockResolvedValue({
    getId: () => 'postgres-test',
    getConnectionUri: () => 'postgres://localhost:30001/postgres',
    [Symbol.asyncDispose]: stop,
  })
  vi.spyOn(RedisContainer.prototype, 'start').mockRejectedValue(new Error('Redis unavailable'))
  await expect(setup()).rejects.toThrow('Redis unavailable')
  expect(stop).toHaveBeenCalledTimes(1)
})

test('a missing container runtime explains the Docker prerequisite', async () => {
  vi.stubEnv('AONIDA_TEST_SERVICES', 'postgres')
  const cause = new Error('Could not find a working container runtime strategy')
  vi.spyOn(PostgreSqlContainer.prototype, 'start').mockRejectedValue(cause)
  await expect(setup()).rejects.toMatchObject({ cause, message: expect.stringContaining('docker info') })
})
