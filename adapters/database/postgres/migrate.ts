import { migrate } from './src/migrations.js'
import config from '../../../apps/playground/migrations.config.js'

/** Explicit, application-run migration for the Playground. See `migrate()` for locking, adoption and failure behaviour. */
try {
  const result = await migrate({ ...config, onProgress: message => console.log(message) })
  console.log(result.applied.length ? `Applied ${result.applied.length} migration(s): ${result.applied.join(', ')}` : 'The database is up to date.')
} catch (error) {
  console.error(`Migration failed: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}`)
  console.error('No migration was recorded as applied unless it is listed above. Fix the cause and run it again.')
  process.exitCode = 1
}
