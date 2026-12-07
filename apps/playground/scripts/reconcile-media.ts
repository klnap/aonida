import { createRuntime } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../config.js'

const url = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
const parsed = new URL(url)
if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
    parsed.port !== '55432' || parsed.pathname !== '/tbdcms') {
  throw new Error('Media reconciliation is restricted to the dedicated local tbdcms playground.')
}
const runtime = await createRuntime({ ...config, database: postgres({ url }) })
try {
  const report = await runtime.media.reconcile()
  console.log(JSON.stringify(report, null, 2))
  if (report.issues.some(issue => issue.status === 'index-failed' || issue.status === 'cleanup-failed')) process.exitCode = 1
} finally {
  await runtime.close()
}
