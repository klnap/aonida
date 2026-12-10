import { createRuntime } from '@aonida/runtime/internal'
import { postgres } from '@aonida/runtime/postgres'
import { config } from '../config.js'
import { playgroundDatabaseUrl } from '../local-postgres.js'

const url = playgroundDatabaseUrl()
const runtime = await createRuntime({ ...config, database: postgres({ url }) })
try {
  const report = await runtime.media.reconcile()
  console.log(JSON.stringify(report, null, 2))
  if (report.issues.some(issue => issue.status === 'index-failed' || issue.status === 'cleanup-failed')) process.exitCode = 1
} finally {
  await runtime.close()
}
