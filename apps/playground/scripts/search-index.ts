import { createRuntime } from '@aonida/runtime/internal'
import { backfillPostgresSearch, preparePostgresSearch } from '@aonida/runtime/postgres'
import { config } from '../config.js'
import { playgroundDatabaseUrl } from '../local-postgres.js'

if (process.env.NODE_ENV === 'production') throw new Error('The Playground search command is restricted to local development.')
const url = playgroundDatabaseUrl()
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
