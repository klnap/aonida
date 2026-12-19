import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

// Opt-in, isolated database with pg_stat_statements preloaded. Never reset shared counters.
test.skipIf(process.env.AONIDA_MEASURE_EDITING !== '1')('attribute editing statements to Dashboard exchanges', async () => {
  await scenario(async ({ dashboard, sql }) => {
    await sql`CREATE EXTENSION pg_stat_statements`
    const client = await dashboard()
    const model = 'categories', locale = 'en', clientId = crypto.randomUUID()
    const { document } = await client.createDocument(model, { locale, data: { name: 'Initial', slug: 'initial', identifier: 'initial' } })
    const ref = document.id
    async function activity() {
      const [row] = await sql`SELECT coalesce(sum(calls),0)::int AS calls,
        coalesce(sum(rows) FILTER (WHERE query ~* '^(UPDATE|INSERT|DELETE|WITH advanced)'),0)::int AS writes
        FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname=current_database())
        AND toplevel AND query NOT LIKE '%pg_stat_statements%'`
      return row
    }
    const results = {}
    async function measure(name, task) {
      const before = await activity()
      const result = await task()
      const after = await activity()
      results[name] = { calls: after.calls - before.calls, affected: after.writes - before.writes }
      return result
    }
    await measure('bootstrap', () => client.getBootstrap())
    const coordinate = (action, fences = {}) => client.coordinateDocument(model, ref, { clientId, locale, action, paths: [['name']], fences })
    const grant = await measure('acquire', () => coordinate('acquire'))
    const fences = { [grant.leases[0].key]: grant.leases[0].fence }
    await measure('renew', () => coordinate('sync', fences))
    const result = await measure('autosave', () => client.updateDocument(model, ref, { locale, scope: 'localized', expectedVersion: document.version,
      data: { name: 'Edited' }, mode: 'autosave', edit: { clientId, releaseOnSave: true, fences, paths: [['name']] } }))
    expect(result.document.name).toBe('Edited')
    expect(await sql`SELECT path FROM aonida_content.field_leases WHERE document_id = ${ref}`).toEqual([])
    await measure('strictSave', () => client.updateDocument(model, ref, { locale, scope: 'localized', expectedVersion: result.document.version, data: { name: 'Next' } }))
    console.info('Editing SQL', JSON.stringify(results))
  })
}, 60000)
