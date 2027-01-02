import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { startServices } from './services.mjs'

function signalGroup(pid, signal) {
  try {
    return process.kill(-pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return false
  }
}

// Keep the Node owner alive while a standalone Bun, Node or shell command runs.
export async function runServices([profile, command, ...args], { environment = process.env, timeoutMs, onChildStart, onChildExit, onChildOutput } = {}) {
  if (!command || !['postgres', 'redis', 'cache'].includes(profile))
    throw new Error('Usage: node tooling/testing/run-services.mjs <postgres|redis|cache> <command> [args...]')
  const env = { ...environment }
  for (const key of ['AONIDA_TEST_SERVICES', 'AONIDA_CACHE_REDIS_URL', 'AONIDA_JOBS_REDIS_URL',
    'AONIDA_CACHE_VALKEY_URL', 'B_VALKEY', 'AONIDA_DASHBOARD_FIXTURE_DATABASE_URL', 'DATABASE_URL'])
    delete env[key]
  let dispose, pid, status, timer, escalation
  function stop(signal, code) {
    status ??= code
    if (!pid || !signalGroup(pid, signal) || escalation) return
    escalation = new Promise((resolve) => {
      timer = setTimeout(() => {
        signalGroup(pid, 'SIGKILL')
        resolve()
      }, 5000)
    })
  }
  const interrupt = () => stop('SIGINT', 130)
  const terminate = () => stop('SIGTERM', 143)
  const deadline = timeoutMs === undefined ? undefined : setTimeout(() => stop('SIGTERM', 124), timeoutMs)
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', terminate)
  try {
    const docker = spawnSync('docker', ['info'], { stdio: 'ignore', timeout: 10000 })
    if (docker.status !== 0) throw new Error('Local Docker unavailable. Verify docker info before running service checks.')
    if (status) return status
    dispose = await startServices(profile, env, { profiling: true })
    if (status) return status
    env.AONIDA_REFERENCE_BENCH_ADMIN_URL = env.AONIDA_RECOVERY_ADMIN_URL = env.AONIDA_TEST_POSTGRES_ADMIN_URL
    if (env.AONIDA_CACHE_VALKEY_URL) env.B_VALKEY = env.AONIDA_CACHE_VALKEY_URL
    const child = spawn(command, args, { env, stdio: onChildOutput ? ['inherit', 'pipe', 'pipe'] : 'inherit', detached: true })
    pid = child.pid
    if (onChildOutput) {
      child.stdout.on('data', chunk => onChildOutput(chunk, 'stdout'))
      child.stderr.on('data', chunk => onChildOutput(chunk, 'stderr'))
    }
    const closed = once(child, 'close')
    try {
      await Promise.resolve(onChildStart?.({ pid }))
    } catch (error) {
      stop('SIGTERM', 143)
      await closed
      if (escalation && pid && signalGroup(pid, 0)) await Promise.resolve(escalation)
      throw error
    }
    const [code, signal] = await closed
    // A shell may exit before descendants that ignored the signal.
    if (escalation && signalGroup(pid, 0)) await Promise.resolve(escalation)
    await Promise.resolve(onChildExit?.({ pid, code, signal }))
    return status ?? code ?? (signal === 'SIGINT' ? 130 : 143)
  } finally {
    clearTimeout(deadline)
    clearTimeout(timer)
    pid = undefined
    try {
      await dispose?.()
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', terminate)
    }
  }
}

if (import.meta.main) process.exitCode = await runServices(process.argv.slice(2))
