import { Model, text } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

test('organizational hierarchy, concurrent edits and filtered pages respect document boundaries', async () => {
  await scenario(async ({ dashboard, request, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const create = async (name, parentId = null) => (await client.tags({ action: 'create', name, color: '#AABBCC', parentId })).tags[0]
    const root = await create(' Éditorial ')
    expect(root.name).toBe('Éditorial')
    expect(root.color).toBe('#aabbcc')
    for (const color of ['#abc', '#12345678', 'var(--tag)', 'url(x)', 'linear-gradient(red,blue)', 'rgb(0,0,0)', '#xyzxyz']) {
      await request('tags','POST',{ action:'update', id:root.id, name:root.name, color },400)
    }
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
    const list = tags => client.listDocuments(model,{ locale,stage:'draft',pagination:{page:1,limit:1,total:true},tags })
    expect((await list({ ids:[root.id] })).pagination.total.items).toBe(0)
    expect((await list({ ids:[root.id],includeDescendants:true })).pagination.total.items).toBe(2)
    expect((await list({ ids:[root.id,second.id],includeDescendants:true,match:'all' })).results[0].id).toBe(first)
    expect((await list({ untagged:true })).results[0].id).toBe(docs[2].id)
    const current = (await client.getDocument(model, first, locale)).document
    expect(current).toMatchObject({ version:docs[0].version,updatedAt:docs[0].updatedAt })
    expect(await sql`SELECT * FROM public.field_leases`).toEqual([])
    const shared = await client.tags({ action:'assigned',model,locale:'pl',documentIds })
    expect(shared.assignments[first].sort()).toEqual([child.id,second.id].sort())
    await client.tags({ action:'merge', ids:[child.id,child.id],targetId:second.id })
    expect((await client.tags({ action:'assigned',model,locale,documentIds })).assignments[first]).toEqual([second.id])
    await client.tags({ action:'delete', id:second.id })
    expect(await sql`SELECT * FROM public.aonida_tag_assignments`).toEqual([])
  })
},60000)

test('bulk assignment reports only new pairs for a mixed selection', async () => {
  await scenario(async ({ dashboard, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const { tags:[tag] } = await client.tags({ action:'create',name:'Batch',color:'#abcdef' })
    const documents = []
    for (let index = 0; index < 20; index++) {
      const name = `batch-${index}`
      documents.push((await client.createDocument(model,{ locale,data:{ name,slug:name,identifier:name } })).document)
    }
    const documentIds = documents.map(document => document.id)
    const beforeIds = documentIds.slice(0,8).sort()
    await client.tags({ action:'assign',model,locale,documentIds:beforeIds,ids:[tag.id] })
    const persisted = async () => sql`SELECT model,document_id,tag_id FROM public.aonida_tag_assignments
      WHERE model=${model} ORDER BY document_id,tag_id`
    expect(await persisted()).toEqual(beforeIds.map(document_id => ({ model,document_id,tag_id:tag.id })))

    const result = await client.tags({ action:'assign',model,locale,documentIds,ids:[tag.id] })
    const expected = documentIds.sort().map(document_id => ({ model,document_id,tag_id:tag.id }))
    expect(result.changed).toBe(12)
    expect(Object.values(result.assignments).flat()).toHaveLength(20)
    expect(await persisted()).toEqual(expected)

    expect((await client.tags({ action:'assign',model,locale,documentIds,ids:[tag.id] })).changed).toBe(0)
    expect(await persisted()).toEqual(expected)
  })
},60000)

test('tags follow resource identity through publication, Trash and purge without modifying revisions or media', async () => {
  const models = [
    Model({ singleton: true, name:'settings', localization:'none', schema:{ title:text({ required: false }) }, lifecycle:{ actions:{ update:false } } }),
    Model({ name:'notes', localization:'none', schema:{ title:text({ required: false }) }, lifecycle:{ drafts:true, revisions:true } }),
    Model({ name:'asset', localization:'none', schema:{ title:text({ required: false }) }, upload:{ mimeTypes:['image/png'] } }),
  ]
  await scenario(async ({ dashboard, services:{ api, media }, sql, request }) => {
    const client = await dashboard()
    const { tags:[tag] } = await client.tags({ action:'create',name:'Shared',color:'#abcdef' })
    const assign = (model,id) => client.tags({ action:'assign',model,documentIds:[id],ids:[tag.id] })
    const singleton = await api.update({ model:'settings',data:{ title:'Settings' } })
    await assign('settings',singleton.id)
    expect(await api.get({ model:'settings' })).toMatchObject({ version:singleton.version })
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
    const { document } = await media.upload({ model:'asset',body:new Blob([bytes]).stream(),filename:'source.png',data:{ title:'Image' } })
    const original = await media.stat({ model:'asset',id:document.id })
    await assign('asset',document.id)
    expect(await media.stat({ model:'asset',id:document.id })).toEqual(original)
    expect((await client.mediaCatalog({ model:['asset'],pagination:{total:true},tags:{ ids:[tag.id] } })).pagination.total.items).toBe(1)
    const model = 'notes'
    const note = await api.create({ model,data:{ title:'Original' } })
    const ref = { model,id:note.id }
    const before = await api.findRevisions(ref)
    await assign(model,note.id)
    await client.tags({ action:'update', id:tag.id, name:tag.name, color:'#FF00FF' })
    expect(await api.findRevisions(ref)).toEqual(before)
    const published = await api.publish({ ...ref,expectedVersion:note.version })
    const edited = await api.update({ ...ref,expectedVersion:published.version,mode:'autosave',data:{ title:'Working' } })
    await api.discardDraft({ ...ref,expectedVersion:edited.version })
    const restored = await api.restoreRevision({ ...ref,revisionId:before.results[0].id,expectedVersion:(await api.findById(ref)).version })
    await api.unpublish({ ...ref,expectedVersion:restored.version })
    const { trashReceipt } = await client.moveToTrash(model,note.id,(await api.findById(ref)).version)
    await request('tags','POST',{ action:'assigned',model,documentIds:[note.id] },403)
    expect(await sql`SELECT tag_id FROM public.aonida_tag_assignments`).toHaveLength(3)
    await api.restoreTrash({ ...ref,expectedVersion:trashReceipt.version,trashedAt:trashReceipt.trashedAt })
    expect((await client.tags({ action:'assigned',model,documentIds:[note.id] })).assignments[note.id]).toEqual([tag.id])
    const current = await api.findById(ref)
    const { trashReceipt:again } = await client.moveToTrash(model,note.id,current.version)
    const impactToken = (await client.previewImpact({ ...ref,operation:'purge' })).token
    await api.purgeTrash({ ...ref,expectedVersion:again.version,trashedAt:again.trashedAt,impactToken })
    expect(await sql`SELECT * FROM public.aonida_tag_assignments WHERE model='notes'`).toEqual([])
    await media.reconcile({})
    await media.delete({ model:'asset',id:document.id })
    expect(await sql`SELECT model FROM public.aonida_tag_assignments`).toEqual([{model:'settings'}])
  },[],undefined,undefined,{ storage:{ default:fakeStorage().adapter } },{ models })
},60000)

test('competing moves, duplicates and promotions retain a valid hierarchy', async () => {
  await scenario(async ({ dashboard,request }) => {
    const client = await dashboard()
    const create = async (name,parentId) => (await client.tags({ action:'create',name,parentId,color:'#123abc' })).tags[0]
    const results = await Promise.allSettled([create('Parent'),create('Parent')])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const a = await create('A'), b = await create('B')
    const moves = await Promise.allSettled([client.tags({ action:'move',id:a.id,parentId:b.id }),client.tags({ action:'move',id:b.id,parentId:a.id })])
    expect(moves.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const c = await create('C')
    const nested = await create('Parent',c.id)
    await request('tags','POST',{ action:'delete',id:c.id,mode:'promote' },409)
    expect((await client.tags({ action:'read',id:nested.id })).tags[0].parentId).toBe(c.id)
    await client.tags({ action:'delete',id:c.id,mode:'branch' })
    expect((await client.tags({ action:'list', pagination: { total: true } })).pagination.total.items).toBe(3)
    const outer = await create('Same')
    const inner = await create('Same',outer.id)
    await client.tags({ action:'delete',id:outer.id,mode:'promote' })
    expect((await client.tags({ action:'read',id:inner.id })).tags[0].parentId).toBeNull()
  })
},60000)

test('scoped credentials cannot read or mutate other models or change global tags', async () => {
  await scenario(async ({ anonymous,dashboard,services:{ api } }) => {
    const client = await dashboard()
    const model = 'categories'
    const { id } = await api.create({ model,locale:'en',data:{ identifier:'security',slug:'security',name:'Initial' } })
    const { tags:[tag] } = await client.tags({ action:'create',name:'Key',color:'#abcdef' })
    const { secret } = await client.createCredential({ name:'Organizer',kind:'secret',models:[model],locales:'*',expiresInDays:1,
      permissions:['tags:read','tags:assignments-read','tags:assign','tags:delete','documents:read','content:read','content:draft'],
      fieldGrants:[{ model,fields:[{ path:'name',read:true,write:false }] }] })
    const invoke = (command,status) => anonymous('tags','POST',command,status,{ 'x-api-key':secret })
    const assign = { action:'assign',model,locale:'en',documentIds:[id],ids:[tag.id] }
    await invoke({ ...assign,model:'other' },403)
    await invoke({ action:'delete',id:tag.id },403)
    await invoke({ action:'update',id:tag.id,name:tag.name,color:'#123456' },403)
    expect((await invoke(assign,200)).changed).toBe(1)
    await invoke({ ...assign,action:'remove' },403)
  })
},60000)

test('overlapping replacement, transfer and deletion serialize without orphaning or losing independent assignments', async () => {
  await scenario(async ({ dashboard,services:{ api },sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const { id } = await api.create({ model,locale,data:{ name:'Concurrent',slug:'concurrent',identifier:'concurrent' } })
    const create = async name => (await client.tags({ action:'create',name,color:'#114455' })).tags[0].id
    const a = await create('A'), b = await create('B'), c = await create('C')
    const scope = { model,locale,documentIds:[id] }
    const assign = key => client.tags({ action:'assign',...scope,ids:[key] })
    const read = async () => (await client.tags({ action:'assigned',...scope })).assignments[id]
    const [replacement] = await Promise.allSettled([
      client.tags({ action:'replace',model,locale,documentId:id,expectedIds:[],ids:[a] }),assign(b),
    ])
    if (replacement.status === 'rejected') expect(replacement.reason.code).toBe('CONCURRENCY_CONFLICT')
    expect(await read()).toContain(b)
    const [addition,transfer] = await Promise.allSettled([assign(a),client.tags({ action:'merge',ids:[a],targetId:c })])
    expect(transfer.status).toBe('fulfilled')
    const after = await read()
    expect(after).not.toContain(a)
    if (addition.status === 'fulfilled' || replacement.status === 'fulfilled') expect(after).toContain(c)
    const [,deleted] = await Promise.allSettled([assign(c),client.tags({ action:'delete',id:c })])
    expect(deleted.status).toBe('fulfilled')
    expect(await read()).toEqual([b])
    const competitor = await create('D')
    const merges = await Promise.allSettled([
      client.tags({ action:'merge',ids:[b],targetId:competitor }),
      client.tags({ action:'merge',ids:[competitor],targetId:b }),
    ])
    expect(merges.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await sql`SELECT tag_id FROM public.aonida_tag_assignments JOIN public.aonida_tags ON id=tag_id`).toHaveLength(1)
  })
},60000)
