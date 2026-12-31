import { Model, text } from '../src/models/declarations.js'
import Categories from '../../../apps/playground/models/categories.js'
import { createAppServices } from '../src/application/app-services.js'
import { postgres } from '../src/database/postgres/index.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const requestId = () => `${Date.now()}:${crypto.randomUUID()}`

test('single-tag assignment reports only new rows in a deduplicated selection', async () => {
  await scenario(async ({ dashboard, sql, request }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const [tag] = (await client.tags({ action:'create', name:'Review', color:'#aabbcc' })).tags
    const documents = []
    for (let i = 0; i < 20; i++) {
      const slug = `review-${i}`
      documents.push((await client.createDocument(model, { locale, data:{ name:slug, slug, identifier:slug } })).document.id)
    }
    const persisted = async () => (await sql`SELECT document_id FROM public.aonida_tag_assignments
      WHERE model=${model} AND tag_id=${tag.id}`).map(row => row.document_id).sort()
    const command = { action:'assign', model, locale, ids:[tag.id,tag.id], documentIds:[...documents,documents[0]] }
    await client.tags({ ...command, documentIds:documents.slice(0,8) })
    expect(await persisted()).toEqual(documents.slice(0,8).sort())
    const capabilities = await client.tags({ action:'assigned', model, locale, documentIds:documents })
    expect(capabilities.tracksAssignments).toBe(true)
    expect(JSON.stringify(capabilities)).not.toContain('native-tags-test')
    const tracked = { ...command, requestId:requestId() }
    const result = await client.tags(tracked)
    expect(result).toMatchObject({ changed:12, added:12, unchanged:8 })
    expect(await client.tags({ ...tracked, documentIds:[...documents].reverse(), ids:[tag.id] })).toEqual(result)
    await request('tags','POST',{ ...tracked, documentIds:documents.slice(1) },409)
    expect(await persisted()).toEqual([...documents].sort())
    const noop = await client.tags({ ...command, requestId:requestId() })
    expect(noop).toMatchObject({ changed:0, added:0, unchanged:20 })
    expect(noop.undo).toBeUndefined()
    expect(await persisted()).toEqual([...documents].sort())
    const undo = { action:'undo', receipt:result.undo.receipt }
    expect(await client.tags(undo)).toMatchObject({ changed:12, undone:12 })
    expect(await persisted()).toEqual(documents.slice(0,8).sort())
    expect(await client.tags(undo)).toMatchObject({ changed:0, undone:12 })
    expect(await client.tags(tracked)).toMatchObject({ undone:12 })
    expect(await persisted()).toEqual(documents.slice(0,8).sort())
    expect(await sql`SELECT action FROM public.operation_logs WHERE action IN ('tags.assign','tags.undo') ORDER BY created_at`)
      .toEqual([{ action:'tags.assign' },{ action:'tags.assign' },{ action:'tags.undo' }])
  }, [], undefined, undefined, undefined, { receiptScope:'native-tags-test' })
},60000)

test('Undo preserves unrelated inserts and rejects replaced, merged, expired and missing instances atomically', async () => {
  await scenario(async ({ dashboard, services:{ api }, request, sql }) => {
    const client = await dashboard(), peer = await dashboard()
    const model = 'categories', locale = 'en'
    const create = async slug => api.create({ model, locale, data:{ name:slug, slug, identifier:slug } })
    const a = await create('first'), b = await create('last')
    const documentIds = [a.id,b.id].sort()
    const tag = async name => (await client.tags({ action:'create', name, color:'#123456' })).tags[0].id
    const target = await tag('Target'), other = await tag('Other')
    const assign = { action:'assign', model, locale, documentIds, ids:[target] }
    const track = async () => ({ action:'undo', receipt:(await client.tags({ ...assign, requestId:requestId() })).undo.receipt })
    const persisted = () => sql`SELECT document_id,tag_id,instance_id FROM public.aonida_tag_assignments ORDER BY document_id,tag_id`
    const conflict = async command => {
      const before = await persisted()
      const response = await request('tags','POST',command,409)
      for (const id of documentIds) expect(JSON.stringify(response)).not.toContain(id)
      expect(await persisted()).toEqual(before)
    }
    const first = await track()
    await peer.tags({ ...assign, ids:[other] })
    await conflict({ action:'undo', receipt:crypto.randomUUID() })
    const results = await Promise.all([peer.tags(first),client.tags(first)])
    expect(results.map(r => r.changed).sort()).toEqual([0,2])
    expect((await persisted()).map(row => row.tag_id)).toEqual([other,other])
    const replaced = await track()
    await peer.tags({ ...assign, action:'remove', documentIds:[b.id] })
    await peer.tags({ ...assign, documentIds:[b.id] })
    await conflict(replaced)
    const reset = async () => {
      await peer.tags({ ...assign, action:'remove' })
      return track()
    }
    const expired = await reset()
    await sql`UPDATE public.aonida_tag_operations SET expires_at=now()-interval '1 second' WHERE receipt=${expired.receipt}`
    await conflict(expired)
    await sql`UPDATE public.aonida_tag_operations SET purge_at=now()-interval '1 second' WHERE receipt=${expired.receipt}`
    const merged = await reset()
    expect(await sql`SELECT receipt FROM public.aonida_tag_operations WHERE receipt=${expired.receipt}`).toEqual([])
    await peer.tags({ action:'merge', ids:[other], targetId:target })
    await conflict(merged)
    const deleted = await reset()
    await peer.tags({ action:'delete', id:target })
    await conflict(deleted)
    const final = await tag('Final')
    assign.ids = [final]
    const missing = await track()
    await client.moveToTrash(model,b.id,b.version)
    await conflict(missing)
    expect(await sql`SELECT action FROM public.operation_logs WHERE action='tags.undo'`).toHaveLength(1)
  }, [], undefined, undefined, undefined, { receiptScope:'native-tags-test' })
},60000)

test('capacity on the final resource rolls back all inserts, the receipt and activity', async () => {
  await scenario(async ({ dashboard, services:{ api }, request, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const documentIds = []
    for (const slug of ['capacity-first','capacity-last'])
      documentIds.push((await api.create({ model,locale,data:{ name:slug,slug,identifier:slug } })).id)
    documentIds.sort()
    const ids = []
    for (let i=0;i<51;i++) ids.push((await client.tags({ action:'create', name:`Tag ${i}`, color:'#123456' })).tags[0].id)
    const assign = { action:'assign', model, locale, documentIds, ids:ids.slice(50), requestId:requestId() }
    await client.tags({ action:'assign', model, locale, documentIds:documentIds.slice(1), ids:ids.slice(0,50) })
    await request('tags','POST',assign,400)
    expect(await sql`SELECT tag_id FROM public.aonida_tag_assignments WHERE tag_id=${ids[50]}`).toEqual([])
    expect(await sql`SELECT receipt FROM public.aonida_tag_operations`).toEqual([])
    expect(await sql`SELECT action FROM public.operation_logs WHERE action='tags.assign'`).toHaveLength(1)
  }, [], undefined, undefined, undefined, { receiptScope:'native-tags-test' })
},60000)

test('Undo receipts are actor-bound and current permission loss invalidates Undo', async () => {
  await scenario(async ({ dashboard, anonymous, services:{ api }, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const document = await api.create({ model,locale,data:{ name:'receipt-owner',slug:'receipt-owner',identifier:'receipt-owner' } })
    const { tags:[tag] } = await client.tags({ action:'create',name:'Receipt access',color:'#abcdef' })
    const input = {
      name:'Undo operator', kind:'secret', models:[model], locales:'*', expiresInDays:1,
      permissions:['tags:read','tags:assignments-read','tags:assign','tags:remove','tags:bulk',
        'documents:read','content:read','content:draft'],
      fieldGrants:[{ model,fields:[{ path:'name',read:true,write:false }] }],
    }
    const owner = await client.createCredential(input)
    const other = await client.createCredential({ ...input,name:'Other operator' })
    const call = (credential, command, status) => anonymous('tags','POST',command,status,{ 'x-api-key':credential.secret })
    const assignment = await call(owner,{ action:'assign',model,locale,documentIds:[document.id],ids:[tag.id],requestId:requestId() },200)
    const undo = { action:'undo',receipt:assignment.undo.receipt }
    const before = await sql`SELECT document_id,tag_id,instance_id FROM public.aonida_tag_assignments
      WHERE model=${model} AND document_id=${document.id} AND tag_id=${tag.id}`
    const switched = await call(other,undo,409)
    expect(JSON.stringify(switched)).not.toContain(document.id)
    expect(await sql`SELECT document_id,tag_id,instance_id FROM public.aonida_tag_assignments
      WHERE model=${model} AND document_id=${document.id} AND tag_id=${tag.id}`).toEqual(before)

    await client.updateCredential(owner.credential.id,{
      name:input.name, expiresInDays:input.expiresInDays, models:input.models, locales:input.locales,
      permissions:input.permissions.filter(permission => permission !== 'tags:remove'), fieldGrants:input.fieldGrants,
    })
    const revoked = await call(owner,undo,409)
    expect(JSON.stringify(revoked)).not.toContain(document.id)
    expect(await sql`SELECT document_id,tag_id,instance_id FROM public.aonida_tag_assignments
      WHERE model=${model} AND document_id=${document.id} AND tag_id=${tag.id}`).toEqual(before)
  }, [], undefined, undefined, undefined, { receiptScope:'native-tags-test' })
},60000)

test('tracked receipts stay isolated between Apps with identical schemas on one database', async () => {
  await scenario(async ({ url }) => {
    for (const receiptScope of ['', 'invalid scope', 'x'.repeat(129), 1, true, null])
      expect(() => postgres({ url,receiptScope })).toThrow('receiptScope')
    const makeApp = receiptScope => createAppServices({ models:[Categories], database:postgres({ url,receiptScope }) })
    const first = await makeApp('receipt-app-one')
    const second = await makeApp('receipt-app-two')
    try {
      const model = 'categories', locale = 'en'
      const document = await first.api.create({ model,locale,data:{ name:'scoped',slug:'scoped',identifier:'scoped' } })
      const tag = await first.database.transaction(async tx => {
        const created = await tx.tags.manage({ action:'create',name:'Scoped receipt',color:'#abcdef' })
        return created.tags[0]
      })
      const tracked = {
        actor:'test-user', requestId:requestId(), canRemove:true,
        selection:{ model,locale,documentIds:[document.id],tag:tag.id },
      }
      const command = { action:'assign',model,locale,documentIds:[document.id],ids:[tag.id] }
      const original = await first.database.transaction(async tx => {
        await tx.tags.lock(model,[document.id],true)
        return tx.tags.assignments(command,[document.id],tracked)
      })
      expect(original).toMatchObject({ changed:1,undo:{ receipt:expect.any(String) } })

      const replay = await second.database.transaction(async tx => {
        await tx.tags.lock(model,[document.id],true)
        const previous = await tx.tags.replay(tracked)
        expect(previous).toBeUndefined()
        return tx.tags.assignments(command,[document.id],tracked)
      })
      expect(replay).toMatchObject({ changed:0,added:0,unchanged:1 })
      expect(replay.undo).toBeUndefined()
      await expect(second.database.transaction(tx => tx.tags.operation(tracked.actor,original.undo.receipt)))
        .rejects.toMatchObject({ code:'CONCURRENCY_CONFLICT' })
      const persisted = await first.database.transaction(tx => tx.tags.assignments({ action:'assigned',model,locale,documentIds:[document.id] },[document.id]))
      expect(persisted.assignments[document.id]).toEqual([tag.id])
    } finally {
      await Promise.all([first.close(),second.close()])
    }
  })
},60000)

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
    const peer = await dashboard()
    const race = await Promise.all([client.tags({ ...assign, requestId:requestId() }),peer.tags({ ...assign, requestId:requestId() })])
    expect(race.map(r => r.changed).sort()).toEqual([0,2])
    expect(race.find(r => r.changed === 0).undo).toBeUndefined()
    expect(race.find(r => r.changed === 2).undo.receipt).toBeTruthy()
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
  }, [], undefined, undefined, undefined, { receiptScope:'native-tags-test' })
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
    const selection = { model:'settings', documentIds:[singleton.id] }
    expect((await client.tags({ action:'assigned', ...selection })).tracksAssignments).toBeUndefined()
    const untracked = await assign('settings',singleton.id)
    expect(untracked).toMatchObject({ added:1, unchanged:0 })
    expect(untracked.undo).toBeUndefined()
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

test('a stale move precondition preserves the intervening parent change', async () => {
  await scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const create = async name => (await client.tags({ action:'create',name,color:'#123abc' })).tags[0]
    const original = await create('Original')
    const first = await create('First')
    const second = await create('Second')
    const attempts = await Promise.allSettled([
      client.tags({ action:'move',id:original.id,parentId:first.id,expectedParentId:null }),
      client.tags({ action:'move',id:original.id,parentId:second.id,expectedParentId:null }),
    ])
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = attempts.find(result => result.status === 'rejected')
    expect(rejected?.reason).toMatchObject({ code:'CONCURRENCY_CONFLICT' })
    const parentId = (await client.tags({ action:'read',id:original.id })).tags[0].parentId
    expect([first.id,second.id]).toContain(parentId)
  })
},60000)

test('branch moves reject cycles, excess depth, normalized sibling duplicates and deleted parents', async () => {
  await scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const create = async (name, parentId = null) => (await client.tags({ action:'create',name,parentId,color:'#123abc' })).tags[0]
    const source = await create('Source')
    const child = await create('Child',source.id)
    await expect(client.tags({ action:'move',id:source.id,parentId:source.id,expectedParentId:null }))
      .rejects.toMatchObject({ code:'INVALID_OPERATION' })
    await expect(client.tags({ action:'move',id:source.id,parentId:child.id,expectedParentId:null }))
      .rejects.toMatchObject({ code:'INVALID_OPERATION' })

    const duplicateBranch = await create('Destination')
    await create('Éditorial',source.id)
    await create('E\u0301ditorial',duplicateBranch.id)
    const duplicate = (await client.tags({ action:'list',pagination:{ total:true } })).results
      .find(tag => tag.name === 'Éditorial' && tag.parentId === source.id)
    await expect(client.tags({ action:'move',id:duplicate.id,parentId:duplicateBranch.id,expectedParentId:source.id }))
      .rejects.toMatchObject({ code:'UNIQUE_CONFLICT' })
    expect((await client.tags({ action:'read',id:duplicate.id })).tags[0].parentId).toBe(source.id)

    let deepest = await create('Level 1')
    for (let level = 2; level <= 16; level++) deepest = await create(`Level ${level}`,deepest.id)
    const candidate = await create('Candidate')
    await expect(client.tags({ action:'move',id:candidate.id,parentId:deepest.id,expectedParentId:null }))
      .rejects.toMatchObject({ code:'INVALID_OPERATION' })
    expect((await client.tags({ action:'read',id:candidate.id })).tags[0].parentId).toBeNull()

    const deleted = await create('Deleted destination')
    await client.tags({ action:'delete',id:deleted.id,mode:'branch' })
    await expect(client.tags({ action:'move',id:candidate.id,parentId:deleted.id,expectedParentId:null }))
      .rejects.toMatchObject({ code:'INVALID_OPERATION' })
    expect((await client.tags({ action:'read',id:candidate.id })).tags[0].parentId).toBeNull()
  })
},60000)

test('moving a tag branch preserves descendant identities and resource assignments', async () => {
  await scenario(async ({ dashboard, sql }) => {
    const client = await dashboard()
    const model = 'categories', locale = 'en'
    const create = async (name, parentId = null) => (await client.tags({ action:'create',name,parentId,color:'#123abc' })).tags[0]
    const source = await create('Source')
    const destination = await create('Destination')
    const parent = await create('Parent', source.id)
    const leaf = await create('Leaf', parent.id)
    const sibling = await create('Sibling', parent.id)
    const { document } = await client.createDocument(model, { locale, data:{ identifier:'branch-move',slug:'branch-move',name:'Branch move' } })
    await client.tags({ action:'assign',model,locale,documentIds:[document.id],ids:[leaf.id] })
    const descendants = async id => client.listDocuments(model,{ locale,stage:'draft',tags:{ ids:[id],includeDescendants:true },pagination:{ page:1,limit:10,total:true } })
    expect((await descendants(source.id)).pagination.total.items).toBe(1)
    expect((await descendants(destination.id)).pagination.total.items).toBe(0)
    const direct = () => client.listDocuments(model,{ locale,stage:'draft',tags:{ ids:[leaf.id] },pagination:{ page:1,limit:10,total:true } })
    expect((await direct()).pagination.total.items).toBe(1)
    const assignments = await sql`SELECT model,document_id,tag_id FROM public.aonida_tag_assignments ORDER BY model,document_id,tag_id`

    await client.tags({ action:'move',id:parent.id,parentId:destination.id,expectedParentId:source.id })
    expect((await descendants(source.id)).pagination.total.items).toBe(0)
    expect((await descendants(destination.id)).pagination.total.items).toBe(1)
    expect((await direct()).pagination.total.items).toBe(1)
    expect((await sql`SELECT model,document_id,tag_id FROM public.aonida_tag_assignments ORDER BY model,document_id,tag_id`)).toEqual(assignments)
    expect((await client.tags({ action:'read',id:leaf.id })).tags[0].parentId).toBe(parent.id)
    expect((await client.tags({ action:'read',id:sibling.id })).tags[0].parentId).toBe(parent.id)

    await client.tags({ action:'move',id:parent.id,parentId:null,expectedParentId:destination.id })
    expect((await descendants(destination.id)).pagination.total.items).toBe(0)
    expect((await descendants(parent.id)).pagination.total.items).toBe(1)
    expect((await direct()).pagination.total.items).toBe(1)
    expect((await client.tags({ action:'read',id:parent.id })).tags[0].parentId).toBeNull()
    expect((await client.tags({ action:'read',id:sibling.id })).tags[0].parentId).toBe(parent.id)
    expect((await sql`SELECT model,document_id,tag_id FROM public.aonida_tag_assignments ORDER BY model,document_id,tag_id`)).toEqual(assignments)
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
