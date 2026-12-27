import { expect, test } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario, scenario } from './testing/management.mjs'

test('Management checks the draft revision under lock and authenticates before If-Match', async () => {
  await scenario(async ({ request, anonymous, services: { api } }) => {
    const draft = await api.create({
      model: 'categories',
      locale: 'en',
      data: { identifier: 'hero', slug: 'hero', name: 'Initial' },
    })
    const path = 'models/categories/documents/' + draft.id
    const read = () => request(path + '?locale=en&stage=draft', 'GET', undefined, 'raw')
    const initial = await read()
    expect(initial.status).toBe(200)
    expect(initial.headers.get('cache-control')).toContain('no-store')
    const tag = initial.headers.get('etag')
    expect(tag).toMatch(/^"document-/)
    const update = (client, name, condition = tag) =>
      client(path, 'PATCH', { locale: 'en', data: { name } }, 'raw', { 'If-Match': condition })

    expect((await update(anonymous, 'Denied')).status).toBe(401)
    expect((await update(request, 'Weak', 'W/' + tag)).status).toBe(412)
    const results = await Promise.all([update(request, 'First'), update(request, 'Second')])
    expect(results.filter((result) => result.status === 200)).toHaveLength(1)
    const conflict = results.find((result) => result.status !== 200)
    // The relationship lock can reject an overlapping writer before the revision check.
    if (conflict.status === 409) expect((await conflict.json()).error.code).toBe('REFERENCE_BUSY')
    else expect(conflict.status).toBe(412)
    expect((await update(request, 'Stale')).status).toBe(412)
    const current = await read()
    expect(current.headers.get('etag')).not.toBe(tag)
    expect((await current.json()).document.version).toBe(draft.version + 1)
  })
}, 30000)

test('conditional edits require draft read access and unsupported mutations reject If-Match', async () => {
  await scenario(async ({ dashboard, request, anonymous, services: { api } }) => {
    const model = 'categories'
    const draft = await api.create({
      model,
      locale: 'en',
      data: { identifier: 'hero', slug: 'hero', name: 'Initial' },
    })
    const path = 'models/categories/documents/' + draft.id
    const input = { locale: 'en', scope: 'localized', data: { name: 'Changed' } }
    const client = await dashboard()
    const { secret } = await client.createCredential({
      name: 'Scoped writer',
      kind: 'secret',
      permissions: ['documents:read', 'documents:write'],
      models: [model],
      locales: ['en'],
      expiresInDays: 1,
      fieldGrants: [{ model, fields: [{ path: 'name', read: true, write: true }] }],
    })
    const headers = { 'x-api-key': secret }
    const condition = { 'If-Match': '"unrelated"' }
    await anonymous(path, 'PATCH', input, 403, { ...headers, ...condition })
    await request(path + '/publish', 'POST', { locale: 'en', expectedVersion: draft.version }, 400, condition)
    await anonymous(path, 'PATCH', { ...input, expectedVersion: draft.version }, 200, headers)
  })
}, 30000)

test('direct saves require parent versions independently of history', async () => {
  const models = ['tracked', 'plain'].map((name) =>
    Model({
      name,
      localization: 'none',
      ...(name === 'tracked' ? { lifecycle: { revisions: true } } : {}),
      schema: { title: text({ required: true }) },
    }),
  )
  await customScenario(models, async ({ request, services: { api } }) => {
    for (const model of ['tracked', 'plain']) {
      const doc = await api.create({ model, data: { title: 'Initial' } })
      const path = 'models/' + model + '/documents/' + doc.id
      const response = await request(path, 'GET', undefined, 'raw')
      expect(response.status).toBe(200)
      const tag = response.headers.get('etag')
      const body = { data: { title: 'New' } }
      expect(doc.version).toBe(1)
      expect(tag).toMatch(/^"document-/)
      await request(path, 'PATCH', body, 412, { 'If-Match': '*' })
      await request(path, 'PATCH', body, 409)
      await request(path, 'PATCH', { ...body, atomic: true }, 400)
      await expect(api.update({ model, id: doc.id, atomic: true, expectedVersion: 1, ...body }))
        .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await request(path, 'PATCH', body, 200, { 'If-Match': tag })
      await request(path, 'PATCH', body, 412, { 'If-Match': tag })
      await request(path, 'PATCH', { ...body, expectedVersion: 1 }, 409)
      const next = await api.update({ model, id: doc.id, atomic: true, data: { title: 'Command' } })
      expect(next.version).toBe(3)
      const writes = await Promise.allSettled(['one', 'two'].map(title =>
        api.update({ model, id: doc.id, expectedVersion: 3, data: { title } })))
      expect(writes.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      expect((await api.findById({ model, id: doc.id })).version).toBe(4)
    }
  })
}, 30000)

test('granular edits require continuous evidence and preserve unrelated changes', async () => {
  const model = 'mergeproof'
  await customScenario([Model({ name: model, localization: 'none',
    schema: { title: text({ required: false }), caption: text({ required: false }) } })], async ({ services: { api } }) => {
    const { id } = await api.create({ model, data: { title: 'Initial', caption: 'Before' } })
    const edit = (expectedVersion, data) => api.update({ model, id, expectedVersion, data, mergeDisjoint: true })
    await edit(1, { title: 'First' })
    await expect(edit(1, { title: 'Conflict' })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(await edit(1, { caption: 'Second' })).toMatchObject({ title: 'First', caption: 'Second', version: 3 })
    await api.update({ model, id, atomic: true, data: { title: 'Untracked' } })
    await expect(edit(3, { caption: 'Gap' })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    await edit(4, { title: 'Restart' })
    await expect(edit(3, { caption: 'Still stale' })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    expect(await edit(4, { caption: 'Fresh' })).toMatchObject({ title: 'Restart', version: 6 })
  })
}, 30000)

test('leases guard every writer and fence expired editors, including same-account tabs', async () => {
  const model = 'leaseproof'
  await customScenario([Model({ name: model, localization: 'none',
    schema: { title: text({ required: false }), caption: text({ required: false }) } })], async ({ services: { api }, sql, request }) => {
    const { id } = await api.create({ model, data: { title: 'Initial' } })
    const path = '/api/admin/models/' + model + '/documents/' + id
    const a = crypto.randomUUID(), b = crypto.randomUUID()
    const coordinate = (clientId, action, fences = {}, status = 200) =>
      request(path + '/coordination', 'POST', { clientId, action, fences, paths: [['title']] }, status)
    const first = (await coordinate(a, 'acquire')).leases[0]
    expect(first.mine).toBe(true)
    const fences = { [first.key]: first.fence }
    await coordinate(b, 'acquire', {}, 409)
    expect((await coordinate(b, 'sync')).leases[0].fence).toBeUndefined()
    await expect(api.update({ model, id, atomic: true, data: { title: 'Bypass' } }))
      .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    const save = (clientId, proof, expectedVersion, status, releaseOnSave = false) => request(path, 'PATCH', {
      expectedVersion, data: { title: clientId }, edit: { clientId, fences: proof, releaseOnSave },
    }, status)
    await save(b, fences, 1, 409)
    await save(a, fences, 1, 200)
    await sql`UPDATE public.field_leases SET expires_at = now() - interval '1 second'`
    await coordinate(a, 'sync', fences, 409)
    const second = (await coordinate(b, 'acquire')).leases[0]
    expect(second.fence).not.toBe(first.fence)
    await coordinate(a, 'release', fences)
    await save(a, fences, 2, 409)
    const fresh = { [second.key]: second.fence }
    await save(b, fresh, 1, 409, true)
    await save(b, fresh, 2, 200, true)
    expect((await coordinate(a, 'sync')).leases).toEqual([])
    expect((await api.findById({ model, id })).title).toBe(b)
  })
}, 30000)
