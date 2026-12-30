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
export async function runServices([profile, command, ...args]) {
  if (!command || !['postgres', 'redis', 'cache'].includes(profile))
    throw new Error('Usage: node tooling/testing/run-services.mjs <postgres|redis|cache> <command> [args...]')
  const env = { ...process.env }
  for (const key of ['AONIDA_TEST_SERVICES', 'AONIDA_CACHE_REDIS_URL', 'AONIDA_JOBS_REDIS_URL',
    'AONIDA_CACHE_VALKEY_URL', 'B_VALKEY', 'AONIDA_DASHBOARD_FIXTURE_DATABASE_URL', 'DATABASE_URL'])
    delete env[key]
  let dispose, pid, status, timer, escalation
  function stop(signal) {
    status ??= signal === 'SIGINT' ? 130 : 143
    if (!pid || !signalGroup(pid, signal) || escalation) return
    escalation = new Promise((resolve) => {
      timer = setTimeout(() => {
        signalGroup(pid, 'SIGKILL')
        resolve()
      }, 5000)
    })
  }
  const interrupt = () => stop('SIGINT')
  const terminate = () => stop('SIGTERM')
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
    const child = spawn(command, args, { env, stdio: 'inherit', detached: true })
    pid = child.pid
    const [code, signal] = await once(child, 'close')
    // A shell may exit before descendants that ignored the signal.
    if (escalation && signalGroup(pid, 0)) await escalation
    return status ?? code ?? (signal === 'SIGINT' ? 130 : 143)
  } finally {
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
