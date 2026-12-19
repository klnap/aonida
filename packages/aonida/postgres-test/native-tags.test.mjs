import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test('organizational hierarchy, concurrent edits and filtered pages respect document boundaries', async () => {
  await scenario(async ({ dashboard, request, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const create = async (name, parentId = null) => (await client.tags({ action: 'create', name, color: '#AABBCC', parentId })).tags[0]
    const root = await create(' Éditorial ')
    expect(root.name).toBe('Éditorial')
    await request('tags','POST',{ action: 'create', name: 'E\u0301ditorial', color: '#aabbcc' },409)
    await request('tags','POST',{ action: 'create', name: '<img>', color: '#aabbcc' },400)
    const child = await create('Review', root.id)
    const second = await create('Other')
    await request('tags','POST',{ action: 'move', id: root.id, parentId: child.id },400)
    await request('tags','POST',{ action: 'delete', id: root.id },400)
    const docs = []
    for (const slug of ['alpha','beta','gamma']) docs.push((await client.createDocument(model, { locale, data: { name: slug, slug, identifier: slug } })).document)
    const documentIds = docs.slice(0,2).map(d => d.id)
    const first = docs[0].id
    const assign = { action:'assign', model, documentIds, locale, ids:[child.id] }
    const race = await Promise.all([client.tags(assign),client.tags(assign)])
    expect(race.map(r => r.changed).sort()).toEqual([0,2])
    await client.tags({ ...assign, documentIds:[first], ids:[second.id] })
    await request('tags','POST',{ action:'replace', model, documentId:first, locale, ids:[], expectedIds:[child.id] },409)
    const list = tags => client.listDocuments(model,{ locale,stage:'draft',page:1,limit:1,tags })
    expect((await list({ ids:[root.id] })).totalDocs).toBe(0)
    expect((await list({ ids:[root.id],includeDescendants:true })).totalDocs).toBe(2)
    expect((await list({ ids:[root.id,second.id],includeDescendants:true,match:'all' })).docs[0].id).toBe(first)
    expect((await list({ untagged:true })).docs[0].id).toBe(docs[2].id)
    const current = (await client.getDocument(model, first, locale)).document
    expect(current).toMatchObject({ version:docs[0].version,updatedAt:docs[0].updatedAt })
    expect(await sql`SELECT * FROM aonida_content.field_leases`).toEqual([])
    await client.tags({ action:'merge', ids:[child.id,child.id],targetId:second.id })
    expect((await client.tags({ action:'assigned',model,locale,documentIds })).assignments[first]).toEqual([second.id])
    await client.tags({ action:'delete', id:second.id })
    expect(await sql`SELECT * FROM aonida_content.tag_assignments`).toEqual([])
  })
},60000)
