import { Client } from 'pg'
import { Model } from '../../packages/aonida/src/index.js'
import { text, group, select } from '../../packages/aonida/src/fields.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema } from '../../packages/aonida/src/database/postgres/migrations.js'

const url = process.env.AONIDA_SCALE_DATABASE_URL
const [, , rawSize, kind] = process.argv
const size = Number(rawSize)
let databaseUrl
try { databaseUrl = new URL(url) } catch {}
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
const generatedDatabase = databaseUrl && ['postgres:', 'postgresql:'].includes(databaseUrl.protocol) &&
  localHosts.has(databaseUrl.hostname) && /^\/aonida_test_[a-f0-9]{32}$/.test(databaseUrl.pathname) &&
  !databaseUrl.search && !databaseUrl.hash
if (!generatedDatabase || !Number.isSafeInteger(size) || size < 1 || !['minimal', 'nested'].includes(kind)) {
  process.stderr.write('Expected a generated loopback test database without URL query or fragment, a positive model count and a supported fixture kind.\n')
  process.exitCode = 2
} else {
  let client
  try {
    const models = Array.from({ length: size }, (_, i) => Model({
      name: 'record' + String.fromCharCode(97 + Math.floor(i / 676), 97 + (Math.floor(i / 26) % 26), 97 + (i % 26)),
      schema: {
        title: text(),
        ...(kind === 'nested' && {
          details: group({ fields: { code: text().optional() } }),
          tier: select({ options: ['low', 'high'] }),
        }),
      },
    }))
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const statements = await diffSchema({ url, schema })
    client = new Client({ connectionString: databaseUrl.href, connectionTimeoutMillis: 10000 })
    await client.connect()
    await client.query('BEGIN')
    for (const statement of statements) await client.query(statement)
    await client.query('COMMIT')
    process.stdout.write(JSON.stringify({ status: 'applied', statements: statements.length }) + '\n')
  } catch (error) {
    process.stderr.write(JSON.stringify({ status: 'failed', code: error?.code ?? null, name: error instanceof Error ? error.name : 'unknown' }) + '\n')
    process.exitCode = 1
    try { await client?.query('ROLLBACK') } catch {}
  } finally { await client?.end() }
}
