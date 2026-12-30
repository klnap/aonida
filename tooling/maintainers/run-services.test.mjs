import { afterEach, expect, test, vi } from 'vite-plus/test'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { runServices } from '../testing/run-services.mjs'

vi.mock('node:child_process', async (original) => {
  const actual = await original()
  return { ...actual, spawn: vi.fn(actual.spawn), spawnSync: vi.fn() }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

test('a failed Docker preflight never starts a service or falls back to an ambient URL', async () => {
  vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', 'unrelated')
  vi.mocked(spawnSync).mockReturnValue({ status: 1 })
  const start = vi.spyOn(PostgreSqlContainer.prototype, 'start').mockRejectedValue(new Error('unexpected start'))
  await expect(runServices(['postgres', process.execPath, '-v'])).rejects.toThrow('docker info')
  expect(start).not.toHaveBeenCalled()
})

function mockPostgres() {
  vi.mocked(spawnSync).mockReturnValue({ status: 0 })
  const dispose = vi.fn()
  vi.spyOn(PostgreSqlContainer.prototype, 'start').mockResolvedValue({
    getId: () => 'postgres-test',
    getConnectionUri: () => 'postgres://postgres:test@127.0.0.1:30001/postgres',
    [Symbol.asyncDispose]: dispose,
  })
  return dispose
}

test.each([['SIGINT', 130], ['SIGTERM', 143]])('%s during startup skips launch and disposes', async (signal, status) => {
  const dispose = mockPostgres()
  const before = process.listeners(signal)
  vi.mocked(spawn).mockClear()
  const result = runServices(['postgres', process.execPath, '-v'])
  process.listeners(signal).at(-1)()
  expect(await result).toBe(status)
  expect(spawn).not.toHaveBeenCalled()
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(process.listeners(signal)).toEqual(before)
})

test.each([true, false])('escalates to the whole group when the leader exits early: %s', async (early) => {
  const dispose = mockPostgres()
  vi.useFakeTimers()
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
  const child = Object.assign(new EventEmitter(), { pid: 12345 })
  const launched = Promise.withResolvers()
  vi.mocked(spawn).mockImplementationOnce(() => {
    launched.resolve()
    return child
  })
  const result = runServices(['postgres', 'command'])
  await launched.promise
  expect(spawn).toHaveBeenLastCalledWith('command', [], expect.objectContaining({ detached: true }))
  process.listeners('SIGTERM').at(-1)()
  expect(kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
  if (early) child.emit('close', 0)
  await vi.advanceTimersByTimeAsync(4999)
  expect(dispose).not.toHaveBeenCalled()
  expect(kill).not.toHaveBeenCalledWith(-child.pid, 'SIGKILL')
  await vi.advanceTimersByTimeAsync(1)
  expect(kill).toHaveBeenCalledWith(-child.pid, 'SIGKILL')
  if (!early) child.emit('close', null, 'SIGKILL')
  expect(await result).toBe(143)
  expect(dispose).toHaveBeenCalledTimes(1)
})

test('standalone checks isolate endpoints, preserve child status and dispose after failures', async () => {
  vi.stubEnv('AONIDA_TEST_POSTGRES_ADMIN_URL', 'unrelated')
  vi.stubEnv('AONIDA_CACHE_REDIS_URL', 'unrelated')
  const dispose = mockPostgres()
  const probe = `
    const env = process.env
    if (new URL(env.AONIDA_TEST_POSTGRES_ADMIN_URL).port !== '30001') process.exit(1)
    if (env.AONIDA_CACHE_REDIS_URL || env.AONIDA_TEST_SERVICES) process.exit(2)
    if (env.AONIDA_REFERENCE_BENCH_ADMIN_URL !== env.AONIDA_TEST_POSTGRES_ADMIN_URL) process.exit(3)
    process.exit(17)
  `
  expect(await runServices(['postgres', process.execPath, '-e', probe])).toBe(17)
  expect(process.env.AONIDA_TEST_POSTGRES_ADMIN_URL).toBe('unrelated')
  expect(dispose).toHaveBeenCalledTimes(1)
  await expect(runServices(['postgres', '/missing/aonida-command'])).rejects.toMatchObject({ code: 'ENOENT' })
  expect(dispose).toHaveBeenCalledTimes(2)
})
