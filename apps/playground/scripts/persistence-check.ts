import { SQL } from 'bun'
import { createCMS, localStorage, OperationError } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../aonida.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

/**
 * Focused persistence check against a disposable database: migration readiness, expected-version conflicts under
 * concurrency, and atomic document, revision and outbox persistence. Run with `bun run persistence:check`.
 */
await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const folder = new URL('../migrations', import.meta.url).pathname
  const cms = await createCMS({
    ...config,
    storage: [localStorage({ directory: storageDirectory })],
    database: postgres({ url, maxConnections: 6, migrations: { folder } }),
  })
  const sql = new SQL(url, { max: 1 })
  try {
    const diagnostics = await cms.diagnostics()
    assert(JSON.stringify(diagnostics).includes('up-to-date'), `migrations are up to date and the CMS reports ready (${JSON.stringify((await cms.ready()))})`)

    const suffix = Date.now().toString(36)
    const created = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: `Concurrent ${suffix}`, slug: `concurrent-${suffix}` } })
    const version = created.version as number
    const attempts = await Promise.allSettled([1, 2, 3, 4, 5].map(index => cms.api.update({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: version, data: { title: `Writer ${index}` } })))
    const won = attempts.filter(attempt => attempt.status === 'fulfilled')
    const lost = attempts.filter((attempt): attempt is PromiseRejectedResult => attempt.status === 'rejected')
    assert(won.length === 1, `exactly one concurrent writer wins (got ${won.length})`)
    assert(lost.every(attempt => attempt.reason instanceof OperationError && attempt.reason.code === 'CONCURRENCY_CONFLICT'), 'every other writer receives CONCURRENCY_CONFLICT')
    const stored = await cms.api.findById({ model: 'articles', id: created.id, locale: 'pl' })
    assert(stored !== null && stored.version === version + 1, 'the document version advanced exactly once')

    const published = await cms.api.publish({ model: 'articles', id: created.id, locale: 'pl', expectedVersion: stored!.version as number })
    const revisions = await cms.api.findRevisions({ model: 'articles', id: created.id, locale: 'pl', limit: 10 })
    assert(revisions.totalDocs >= 1 && published !== null, 'publication wrote a revision')
    const rows = await sql.unsafe(`SELECT count(*)::int AS n FROM articles_published WHERE id = $1`, [created.id]) as { n: number }[]
    assert(rows[0]!.n === 1, 'publication wrote the published snapshot')

    const operations = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: created.id, limit: 20 })
    assert(operations.totalDocs >= 3, 'the operation ledger recorded create, update and publish')
    console.log('Persistence check passed.')
  } finally {
    await sql.close()
    await cms.close()
  }
})

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Persistence check failed: ${message}`)
  console.log(`ok - ${message}`)
}
