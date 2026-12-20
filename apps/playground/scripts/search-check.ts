import { createAppServices } from 'aonida/internal'
import { localStorage } from 'aonida'
import { backfillPostgresSearch, postgres, preparePostgresSearch } from 'aonida/database/postgres'
import { config } from '../app.config.js'
import { withIsolatedFixture } from './isolated-fixture.js'

/** Provisions content search on a disposable database, backfills it and finds a document. Run with `bun run search:check`. */
await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const cms = await createAppServices({ ...config, providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: storageDirectory }) } }, database: postgres({ url, maxConnections: 3 }) })
  try {
    const suffix = Date.now().toString(36)
    await cms.api.create({ model: 'articles', locale: 'pl', data: { title: `Wyszukiwarka ${suffix}`, slug: `search-${suffix}` } })
    await preparePostgresSearch({ url, schema: cms.schema })
    let progress = await backfillPostgresSearch({ url, schema: cms.schema }, 50)
    for (let guard = 0; !progress.ready && guard < 50; guard++) progress = await backfillPostgresSearch({ url, schema: cms.schema }, 50)
    if (!progress.ready) throw new Error('Search backfill did not finish.')
    const found = await cms.search({
      query: `Wyszukiwarka ${suffix}`, stage: 'draft', locale: 'pl', pagination: { limit: 5 },
      visibility: { grants: [{ model: 'articles', fields: ['title'], matchIdentity: false, ids: 'all' }] },
    })
    if (!found.results.length) throw new Error(`Search found nothing: ${JSON.stringify(found).slice(0, 200)}`)
    console.log(`Search check passed: ${found.results.length} hit(s).`)
  } finally { await cms.close() }
})
