import { createRuntime } from '@aonida/cms'
import { backfillPostgresSearch, preparePostgresSearch } from '@aonida/database-postgres'
import { config } from '../config.js'

if (process.env.NODE_ENV === 'production') throw new Error('The Playground search command is restricted to local development.')
const url = process.env.DATABASE_URL ?? 'postgres://tbdcms:tbdcms-local@127.0.0.1:55432/tbdcms'
const target = new URL(url)
if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.port !== '55432' || target.pathname !== '/tbdcms') {
  throw new Error('Search provisioning is restricted to the dedicated local tbdcms Playground database.')
}
const [command, argument, ...extra] = process.argv.slice(2)
if (extra.length || command === 'prepare' && argument !== undefined && argument !== '--rebuild' ||
    command === 'backfill' && argument !== undefined && !/^\d+$/.test(argument) ||
    command !== 'prepare' && command !== 'backfill') {
  throw new Error('Use search:index prepare [--rebuild] or search:index backfill [batch-size].')
}
const runtime = await createRuntime(config)
try {
  const options = { url, schema: runtime.schema }
  if (command === 'prepare') {
    await preparePostgresSearch(options, { rebuild: argument === '--rebuild' })
    console.log('Content search schema prepared. Run backfill to completion if the index is new or changed.')
  } else {
    const progress = await backfillPostgresSearch(options, argument === undefined ? undefined : Number(argument))
    console.log(JSON.stringify(progress))
  }
} finally { await runtime.close() }
