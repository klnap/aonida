import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.NODE_ENV === 'production') {
  throw new Error('The local Dashboard refuses to run with NODE_ENV=production.')
}

const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dashboardPort = readPort('DASHBOARD_PORT', 5173)
const apiPort = readPort('DASHBOARD_API_PORT', 4173)
if (dashboardPort === apiPort) throw new Error('Dashboard and API must use distinct loopback ports.')

const server = Bun.spawn(['bun', '--watch', '--tsconfig-override', 'tsconfig.dashboard-dev.json', 'server/index.ts'], {
  cwd: appRoot,
  env: { ...process.env, DASHBOARD_PORT: String(apiPort) },
  stdout: 'inherit',
  stderr: 'inherit',
})
const vite = Bun.spawn(['node', resolve(appRoot, 'node_modules/vite/bin/vite.js'), '--config', 'vite.config.ts'], {
  cwd: appRoot,
  env: { ...process.env, DASHBOARD_PORT: String(dashboardPort), DASHBOARD_API_PORT: String(apiPort) },
  stdout: 'inherit',
  stderr: 'inherit',
})

console.log(`Starting local Dashboard at http://127.0.0.1:${dashboardPort}/dashboard/`)
let shuttingDown = false
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return
  shuttingDown = true
  vite.kill('SIGTERM')
  server.kill('SIGTERM')
  await Promise.all([vite.exited, server.exited])
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
const finished = await Promise.race([vite.exited.then(code => ({ name: 'Vite', code })), server.exited.then(code => ({ name: 'Hono', code }))])
if (!shuttingDown) {
  await shutdown()
  if (finished.code !== 0) throw new Error(`${finished.name} exited with code ${finished.code}.`)
}
function readPort(name: 'DASHBOARD_PORT' | 'DASHBOARD_API_PORT', fallback: number): number {
  const port = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a valid TCP port.`)
  return port
}

