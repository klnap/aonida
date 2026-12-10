import { createRuntime } from '@aonida/runtime/internal'
import { compilePostgresSchema, diffSchema, postgres } from '@aonida/runtime/postgres'
import { config } from '../aonida.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

/**
 * Proves the compiled model schema and the migrated database agree: a fresh database built from the frozen history must
 * need no change to its model-owned tables. Run with `bun run schema:check`.
 */
await withIsolatedFixture(async ({ url }) => {
  const runtime = await createRuntime({ ...config, database: postgres({ url, maxConnections: 2 }) })
  try {
    const diff = await diffSchema({ url, schema: compilePostgresSchema(runtime.schema) })
    if (diff.length) {
      console.error(`Schema check failed: ${diff.length} pending change(s):\n${diff.join(';\n')};`)
      process.exitCode = 1
    } else console.log('Schema check passed: model-owned tables match the compiled schema.')
  } finally { await runtime.close() }
})
