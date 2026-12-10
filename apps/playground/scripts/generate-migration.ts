import { createRuntime } from '@aonida/runtime/internal'
import { compilePostgresSchema, createMigration, postgres } from '@aonida/runtime/postgres'
import { config } from '../aonida.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

/**
 * Writes a reviewable migration for the difference between the compiled model schema and the migrated history.
 * It builds a disposable database from the committed migrations, so it never reads or changes the working database.
 * Usage: `bun run db:generate [name]`.
 */
const folder = new URL('../migrations', import.meta.url).pathname
await withIsolatedFixture(async ({ url }) => {
  const runtime = await createRuntime({ ...config, database: postgres({ url, maxConnections: 2 }) })
  try {
    const file = await createMigration({ url, schema: compilePostgresSchema(runtime.schema), folder, ...(process.argv[2] ? { name: process.argv[2] } : {}) })
    console.log(file ? `Created ${file}. Review it, then apply it with bun run db:migrate.` : 'The compiled schema matches the migration history. Nothing to generate.')
  } finally { await runtime.close() }
})
