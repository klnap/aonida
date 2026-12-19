import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

// Opt-in, isolated database with pg_stat_statements preloaded. Never reset shared counters.
test.skipIf(process.env.AONIDA_MEASURE_EDITING !== '1')('attribute editing statements to Dashboard exchanges', async () => {
  await scenario(async ({ dashboard, sql }) => {
    await sql`CREATE EXTENSION pg_stat_statements`
    const client = await dashboard()
    let http = 0
    const fetcher = client.fetcher
    client.fetcher = (...args) => { http++; return fetcher(...args) }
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
      const start = http
      const before = await activity()
      const time = performance.now()
      const result = await task()
      const ms = +(performance.now()-time).toFixed(2)
      const after = await activity()
      results[name] = { ms, http: http - start, calls: after.calls - before.calls, affected: after.writes - before.writes }
      return result
    }
    await measure('bootstrap', () => client.getBootstrap())
    await measure('editor', () => client.getDocument(model,ref,locale))
    const coordinate = (action, fences = {}) => client.coordinateDocument(model, ref, { clientId, locale, action, paths: [['name']], fences })
    const grant = await measure('acquire', () => coordinate('acquire'))
    const fences = { [grant.leases[0].key]: grant.leases[0].fence }
    await measure('renew', () => coordinate('sync', fences))
    const result = await measure('autosave', () => client.updateDocument(model, ref, { locale, scope: 'localized', expectedVersion: document.version,
      data: { name: 'Edited' }, mode: 'autosave', edit: { clientId, releaseOnSave: true, fences, paths: [['name']] } }))
    expect(result.document.name).toBe('Edited')
    expect(await sql`SELECT path FROM aonida_content.field_leases WHERE document_id = ${ref}`).toEqual([])
    await measure('strictSave', () => client.updateDocument(model, ref, { locale, scope: 'localized', expectedVersion: result.document.version, data: { name: 'Next' } }))
    const ids = [ref]
    for (let n = 1; n <= 4; n++) {
      const row = await client.createDocument(model, { locale, data: { name: 'Other ' + n, slug: 'other' + n, identifier: 'other' + n } })
      ids.push(row.document.id)
    }
    await measure('list', () => client.listDocuments(model, { locale, stage: 'draft', page: 1, limit: 10 }))

    if (client.tags) {
      const create = async (name,parentId) => (await client.tags({action:'create',name,parentId,color:'#123abc'})).tags[0].id
      const root = await create('Root')
      const child = await create('Review',root)
      const other = await create('Second')
      const cmd=(action,documentIds,ids)=>client.tags({ action,model,locale,documentIds,ids })
      await measure('catalog',()=>client.tags({action:'list'}))
      await measure('assign',()=>cmd('assign',[ref],[child]))
      await measure('assignedPage',()=>client.tags({action:'assigned',model,locale,documentIds:ids}))
      const list=tags=>client.listDocuments(model,{ locale,stage:'draft',page:1,limit:10,tags })
      await measure('direct',()=>list({ids:[child]}))
      await measure('descendants',()=>list({ids:[root],includeDescendants:true}))
      await measure('remove',()=>cmd('remove',[ref],[child]))
      await measure('bulkAssign',()=>cmd('assign',ids,[child,other]))
      await measure('bulkRemove',()=>cmd('remove',ids,[child,other]))
      await cmd('assign',ids,[child,other])
      await measure('merge',()=>client.tags({action:'merge',targetId:other,ids:[child]}))
    }
    console.info('Editing SQL', JSON.stringify(results))
  })
}, 60000)
