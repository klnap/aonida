import { appendFileSync } from 'node:fs'
import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { Model, text, reference } from '../src/models/declarations.js'
import { customScenario, scenario } from './testing/management.mjs'

const model = 'product'
const lifecycle = { drafts: true, revisions: true }
const products = Model({ name: model, lifecycle, localization: 'none',
  schema: { title: text({ required: false }), category: reference('category', { required: false }) } })
const categories = Model({ name: 'category', lifecycle, localization: 'none', schema: { title: text({ required: false }) } })
const member = (row, operation = 'publish', name = model) => ({
  model: name, operation, documentId: row.id, expectedVersion: row.version, locales: [], includeShared: true,
})
const measured = async (label, read) => {
  const spy = vi.spyOn(Client.prototype, 'query')
  try {
    const result = await read()
    if (process.env.AONIDA_QUERY_REPORT) appendFileSync(process.env.AONIDA_QUERY_REPORT,
      JSON.stringify({ label, statements: spy.mock.calls.length }) + '\n')
    return result
  } finally { spy.mockRestore() }
}

test('authorized projection matches actual publication, selection, ordering and withdrawal', () =>
  customScenario([products, categories], async ({ services: { api, contentReleases }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const create = title => api.create({ model, data: { title } })
    const publish = row => api.publish({ model, id: row.id, expectedVersion: row.version, includeShared: true })
    const before = await publish(await create('Original'))
    const withdrawn = await publish(await create('Withdrawn'))
    await publish(await create('Unchanged'))
    await create('Unrelated draft')
    const base = await api.create({ model: 'category', data: { title: 'Old' } })
    const live = await api.publish({ model: 'category', id: base.id, expectedVersion: base.version, includeShared: true })
    const category = await api.update({ model: 'category', id: base.id, expectedVersion: live.version, data: { title: 'Seasonal' } })
    const changed = await api.update({ model, id: before.id, expectedVersion: before.version, data: { title: 'Christmas', category: category.id } })
    const item = await create('Advent')
    const selected = (await api.findRevisions({ model, id: item.id })).results[0]
    const latest = await api.update({ model, id: item.id, expectedVersion: item.version, data: { title: 'Unselected' } })
    const release = await contentReleases.create({ name: 'Campaign', entries: [
      member(category, 'publish', 'category'), member(changed), member(withdrawn, 'unpublish'), { ...member(latest), revisionIds: [selected.id] },
    ] }, owner.id)
    const perspective = { release: release.id, version: release.version }
    const query = { model, sort: 'title', pagination: { mode: 'page', limit: 2, total: true } }
    await expect(api.find({ ...query, perspective })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.find({ ...query, context, perspective, search: 'Advent' })).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    const preview = await measured('page', () => api.find({ ...query, context, perspective }))
    expect(preview.results.map(row => row.title)).toEqual(['Advent', 'Christmas'])
    expect(preview.pagination.total.items).toBe(3)
    expect(await measured('count', () => api.count({ model, context, perspective, where: { title: { eq: 'Christmas' } } }))).toBe(1)
    expect(await measured('withdrawn', () => api.findById({ model, id: withdrawn.id, context, perspective }))).toBeNull()
    const detail = await measured('nested', () => api.findById({ model, id: changed.id, context, perspective: { ...perspective, depth: 2 } }))
    expect(detail.category.title).toBe('Seasonal')
    const ordinary = await measured('ordinary', () => api.find({ ...query, stage: 'published' }))
    expect(ordinary.results.map(row => row.title)).toEqual(['Original', 'Unchanged'])
    await contentReleases.publish(release.id, release.version, owner.id)
    const after = await api.find({ ...query, stage: 'published' })
    expect(after.results.map(({ id, title, category }) => ({ id, title, category }))).toEqual(preview.results.map(({ id, title, category }) => ({ id, title, category })))
    expect(after.pagination.total.items).toBe(preview.pagination.total.items)
    await expect(api.find({ ...query, context, perspective })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  }), 60000)

test('ordered layers pin retained documents and let an upper withdrawal mask a lower publication', () =>
  customScenario([products, categories], async ({ services: { api, contentReleases }, owner, sql }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const original = await api.create({ model, data: { title: 'Public' } })
    const published = await api.publish({ model, id: original.id, expectedVersion: original.version, includeShared: true })
    const early = await api.update({ model, id: published.id, expectedVersion: published.version, data: { title: 'Early' } })
    const earlyRevision = (await api.findRevisions({ model, id: early.id })).results[0]
    const latest = await api.update({ model, id: early.id, expectedVersion: early.version, data: { title: 'Later' } })
    const laterRevision = (await api.findRevisions({ model, id: latest.id })).results[0]
    await api.create({ model, data: { title: 'Ordinary draft' } })
    const make = async (name, entry) => {
      const row = await contentReleases.create({ name, entries: [entry] }, owner.id)
      return { release: row.id, version: row.version }
    }
    const first = await make('First', { ...member(latest), revisionIds: [earlyRevision.id] })
    const second = await make('Second', { ...member(latest), revisionIds: [laterRevision.id] })
    const withdrawn = await make('Withdrawal', member(latest, 'unpublish'))
    const working = await make('Working', member(latest))
    const get = layers => api.find({ model, context, perspective: { layers }, pagination: { mode: 'page', limit: 1, total: true } })
    expect((await get([second, first])).results).toMatchObject([{ title: 'Later' }])
    expect((await get([first, second])).results).toMatchObject([{ title: 'Early' }])
    expect(await get([withdrawn, first])).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
    expect((await get([first, withdrawn])).results).toMatchObject([{ title: 'Early' }])
    await expect(get([first, { ...first, release: first.release.toUpperCase() }])).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
    await expect(get([first, { ...second, version: second.version + 1 }])).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(get([first, working])).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.find({ model, perspective: { layers: [first] } })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect((await api.find({ model, stage: 'published' })).results).toMatchObject([{ title: 'Public' }])
    await sql`UPDATE public.cms_content_release SET status='cancelled' WHERE id=${second.release}`
    await expect(get([first, second])).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  }), 60000)

test('localized preview keeps shared data, rejects stale, cancelled, revoked and missing revisions', () => {
  const story = Model({ name: 'article', localization: 'field', lifecycle, schema: { title: text({ required: false, localized: true }), sku: text({ required: false }) } })
  return customScenario([story], async ({ services: { api, contentReleases }, owner, dashboard, sql }) => {
    const model = 'article'
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const original = await api.create({ model, locale: 'en', data: { title: 'Original', sku: 'A' } })
    const id = original.id
    const base = await api.publish({ model, id, locale: 'en', expectedVersion: original.version, includeShared: true })
    const edited = await api.update({ model, id, locale: 'en', expectedVersion: base.version, data: { title: 'Future', sku: 'B' } })
    const release = await contentReleases.create({ name: 'Winter', entries: [{ ...member(edited, 'publish', model), locales: ['en'] }] }, owner.id)
    const perspective = { release: release.id, version: release.version }
    const query = { model, id, locale: 'en', context, perspective }
    const client = await dashboard()
    const projection = await client.releasePreview(model, id, release.id, release.version, 'en')
    expect(projection.before).toMatchObject({ title: 'Original', sku: 'A' })
    expect(projection.after).toMatchObject({ title: 'Future', sku: 'B' })
    expect(await api.findById(query)).toMatchObject({ title: 'Future', sku: 'B' })
    expect(await api.findById({ model, id, locale: 'en', stage: 'published' })).toMatchObject({ title: 'Original', sku: 'A' })
    await expect(api.findById({ ...query, context: { ...context, authorization: { ...context.authorization, superAdmin: false } } })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.findById({ ...query, perspective: { ...perspective, version: 99 } })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await sql`UPDATE public.cms_content_release SET status='cancelled' WHERE id=${release.id}`
    await expect(api.findById(query)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(client.releasePreview(model, id, release.id, release.version, 'en')).rejects.toMatchObject({ status: 403 })
    await sql`UPDATE public.cms_content_release SET status='draft', entries=jsonb_set(entries,'{0,revisionIds}','["rev_00000000000000000000000000"]') WHERE id=${release.id}`
    await expect(api.findById(query)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await sql`UPDATE public.cms_content_release SET entries=entries #- '{0,revisionIds}' WHERE id=${release.id}`
    await api.update({ model, id, locale: 'en', expectedVersion: edited.version, data: { title: 'Unreviewed' } })
    await expect(api.findById(query)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })
}, 60000)

test('historical locale uses the reviewed shared fields and optional fallback participates in SQL selection', () => {
  const model = 'story'
  const story = Model({ name: model, localization: 'field', lifecycle, schema: { title: text({ required: false, localized: true }), sku: text({ required: false }) } })
  return customScenario([story], async ({ services: { project, api, contentReleases }, owner, sql }) => {
    await project.registerLocale({ code: 'en-GB', fallback: 'en' })
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const original = await api.create({ model, locale: 'en', data: { title: 'Selected', sku: 'A' } })
    const id = original.id
    const selected = (await api.findRevisions({ model, id, locale: 'en' })).results[0]
    const edited = await api.update({ model, id, locale: 'en', expectedVersion: original.version, data: { title: 'Unselected', sku: 'B' } })
    const empty = await contentReleases.create({ name: 'Empty', entries: [] }, owner.id)
    expect(empty).toMatchObject({ status: 'draft', entries: [] })
    await expect(contentReleases.publish(empty.id, empty.version, owner.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    const release = await contentReleases.create({ name: 'New collection', entries: [
      { ...member(edited, 'publish', model), includeShared: false, locales: ['EN'], revisionIds: [selected.id] },
    ] }, owner.id)
    expect(release.entries[0]).toMatchObject({ locales: ['en'], revisionIds: [selected.id] })
    await expect(contentReleases.create({ name: 'Conflicting aliases', entries: [
      { ...member(edited, 'publish', model), locales: ['EN'] },
      { ...member(edited, 'unpublish', model), includeShared: false, locales: ['en'] },
    ] }, owner.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    const perspective = { release: release.id }
    // Older releases persisted the submitted spelling. Review and SQL preview must agree without rewriting it.
    await sql`UPDATE cms_content_release SET entries = jsonb_set(entries, '{0,locales,0}', '"EN"'::jsonb) WHERE id = ${release.id}`
    const effects = async () => ({
      release: await contentReleases.get(release.id),
      published: await api.findById({ model, id, locale: 'en', stage: 'published' }),
      revisions: await api.findRevisions({ model, id, locale: 'en' }),
      counts: await sql`SELECT (SELECT count(*) FROM cms_job_execution) AS jobs,
        (SELECT count(*) FROM content_outbox_event) AS events,
        (SELECT count(*) FROM content_outbox_delivery) AS deliveries`,
    })
    const before = await effects()
    expect(await contentReleases.review(release.id, release.version, owner.id)).toMatchObject({ ready: true, issues: [], findings: [] })
    expect(await effects()).toEqual(before)
    await expect(project.setModelLocalePolicy(model, { mode: 'selected', locales: ['pl'] }, { mode: 'all' }))
      .rejects.toMatchObject({ code: 'LOCALE_IN_USE' })
    await project.registerLocale({ code: 'fr' })
    const obsolete = await contentReleases.create({ name: 'Removed locale', entries: [
      { ...member(edited, 'unpublish', model), includeShared: false, locales: ['fr'] },
    ] }, owner.id)
    await project.deleteLocale('fr')
    expect(await contentReleases.review(obsolete.id, obsolete.version, owner.id)).toMatchObject({
      ready: false, findings: [expect.objectContaining({ code: 'INVALID_LOCALIZATION', locale: 'fr', severity: 'blocking' })],
    })
    await expect(contentReleases.schedule(obsolete.id, obsolete.version, new Date(Date.now() + 60000), 'UTC', owner.id)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
    expect(await api.findById({ model, id, locale: 'en-GB', perspective, context })).toBeNull()
    const preview = await api.find({ model, locale: 'en-GB', context, perspective: { ...perspective, fallback: true },
      where: { title: { eq: 'Selected' } }, pagination: { mode: 'page', total: true, limit: 1 } })
    expect(preview.pagination.total.items).toBe(1)
    expect(preview.results[0]).toMatchObject({ title: 'Selected', sku: 'B', locale: 'en' })
    await contentReleases.publish(release.id, release.version, owner.id)
    expect(await api.findById({ model, id, stage: 'published', locale: 'en' })).toMatchObject({ title: 'Selected', sku: 'B' })
  })
}, 30000)

test('concurrent release cancellation cannot mix snapshots or carry into a new request', () =>
  customScenario([products, categories], async ({ services: { api, contentReleases, readDocuments }, owner, sql }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const first = await api.create({ model, data: { title: 'Alpha' } })
    const second = await api.create({ model, data: { title: 'Beta' } })
    const release = await contentReleases.create({ name: 'Future', entries: [member(first), member(second)] }, owner.id)
    const query = { model, context, perspective: { release: release.id }, sort: 'title' }
    await readDocuments(async reader => {
      expect((await reader.find({ ...query, pagination: { page: 1, limit: 1 } })).results[0].id).toBe(first.id)
      await sql`UPDATE public.cms_content_release SET status='cancelled', version=version+1 WHERE id=${release.id}`
      expect((await reader.find({ ...query, pagination: { page: 2, limit: 1 } })).results[0].id).toBe(second.id)
    })
    await expect(api.find(query)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(await api.count({ model, stage: 'published' })).toBe(0)
  }), 30000)

test('stack precedence is independent for a pinned shared source and each translation', () => {
  const model = 'story'
  const story = Model({ name: model, localization: 'field', lifecycle, schema: {
    title: text({ required: false, localized: true }), sku: text({ required: false }),
  } })
  return customScenario([story], async ({ services: { api, contentReleases }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const original = await api.create({ model, locale: 'en', data: { title: 'Live', sku: 'Public' } })
    const key = { model, id: original.id }
    const live = await api.publish({ ...key, locale: 'en', expectedVersion: original.version, includeShared: true })
    const update = (row, locale, data) => api.update({ ...key, locale, expectedVersion: row.version, data })
    const pin = async locale => (await api.findRevisions({ ...key, locale })).results[0].id
    const en = await update(live, 'en', { title: 'English A' })
    const enA = await pin('en')
    const pl = await api.createLocale({ ...key, locale: 'pl', expectedVersion: en.version, data: { title: 'Polish A' } })
    const a = await update(pl, 'pl', { title: 'Polish A', sku: 'Shared A' })
    const plA = await pin('pl')
    const b = await update(a, 'pl', { title: 'Polish B' })
    const plB = await pin('pl')
    const draft = await update(b, 'pl', { title: 'Secret', sku: 'Hidden' })
    const layer = async (name, locales, revisionIds, includeShared) => {
      const row = await contentReleases.create({ name, entries: [{
        ...member(draft, 'publish', model), locales, revisionIds, includeShared,
      }] }, owner.id)
      return { release: row.id, version: row.version }
    }
    const first = await layer('A', ['pl', 'en'], [plA, enA], true)
    const second = await layer('B', ['pl'], [plB], false)
    const read = (layers, locale) => api.findById({ ...key, locale, context, perspective: { layers } })
    expect(await read([second, first], 'pl')).toMatchObject({ title: 'Polish B', sku: 'Shared A' })
    expect(await read([first, second], 'pl')).toMatchObject({ title: 'Polish A', sku: 'Shared A' })
    expect(await read([second, first], 'en')).toMatchObject({ title: 'English A', sku: 'Shared A' })
    expect(await read([second], 'en')).toMatchObject({ title: 'Live', sku: 'Public' })
  })
}, 60000)

test('campaign site rechecks the signed-in session and never returns a preview to live visitors', () =>
  customScenario([Model({ name: model, lifecycle, localization: 'field', schema: {
    title: text({ required: false, localized: true }), category: reference('category', { required: false }),
  } }), categories], async ({ services, authentication, dashboardFetch, owner, password }) => {
    const { releaseSite } = await import('../../../apps/playground/examples/release-site.js')
    const { api, contentReleases } = services
    const origin = 'http://127.0.0.1:4178'
    let now = Date.now()
    const site = releaseSite(services, authentication, origin, () => now)
    const login = async () => {
      const result = await authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@example.test', password }),
      }), '127.0.0.1')
      expect(result.status).toBe(200)
      return result.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    }
    const cookie = await login()
    const read = async (path, status, method = 'GET', session = cookie, source = origin) => {
      const response = await site(new Request(origin + '/campaign' + path, { method, headers: { cookie: session, origin: source } }))
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(response.status).toBe(status)
      return response.text()
    }
    const base = await api.create({ model: 'category', data: { title: 'Linked collection' } })
    await api.publish({ model: 'category', id: base.id, expectedVersion: base.version, includeShared: true })
    const item = await api.create({ model, locale: 'pl', data: { title: 'Private <item>', category: base.id } })
    const pin = (await api.findRevisions({ model, id: item.id, locale: 'pl' })).results[0]
    const release = await contentReleases.create({ name: 'Site', entries: [{ ...member(item), locales: ['pl'], revisionIds: [pin.id] }] }, owner.id)
    const enter = '/preview?locale=pl&layer=' + release.id + '@' + release.version
    const campaign = await contentReleases.create({ name: 'Site checkpoints', entries: [] }, owner.id)
    const shared = await contentReleases.campaign(campaign.id, { action: 'add', expectedVersion: campaign.version,
      model, documentId: item.id, scope: 'shared', from: { kind: 'draft' } }, owner.id)
    const polish = await contentReleases.campaign(campaign.id, { action: 'add', expectedVersion: shared.releaseVersion,
      model, documentId: item.id, scope: 'locale', locale: 'pl', from: { kind: 'draft' } }, owner.id)
    const checkpoint = { id: campaign.id, version: polish.releaseVersion }
    const checkpointEnter = '/preview?locale=pl&layer=' + checkpoint.id + '@' + checkpoint.version
    await read(checkpointEnter, 303, 'POST')
    expect(await read('/preview?locale=pl', 200)).toContain('releaseId=' + checkpoint.id + '&amp;version=' + checkpoint.version)
    await read('/preview?exit', 303, 'POST')
    if (process.env.AONIDA_RELEASE_BROWSER === '1') {
      const { visitCampaign } = await import('../../../apps/playground/scripts/release-browser.mjs')
      await visitCampaign({ services, authentication, dashboardFetch, cookie, enter, release, item })
      await visitCampaign({ services, authentication, dashboardFetch, cookie, enter: checkpointEnter, release: checkpoint, item })
    }
    await read(enter, 403, 'POST', cookie, 'https://other.example')
    await read(enter, 303, 'POST')
    expect(await read('/preview?locale=pl', 200)).toContain('Private &lt;item&gt;')
    await read('/preview', 403, 'GET', await login())
    await read('/preview', 403, 'GET', '')
    expect(await read('', 200, 'GET', '')).not.toContain('Private')
    await read('/preview?exit', 303, 'POST')
    await read('/preview', 403)
    await read(enter, 303, 'POST')
    now += 300_000
    await read('/preview', 403)
  }), 60000)

test('stack pages, relationships and totals match two reviewed publications and reject reordered cursors', () =>
  scenario(async ({ services: { api, contentReleases, readDocuments }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const publish = row => api.publish({ model, id: row.id, expectedVersion: row.version, includeShared: true })
    const create = title => api.create({ model, data: { title } })
    const old = await publish(await create('Remove'))
    await publish(await create('Middle'))
    await create('Hidden')
    const category = await api.create({ model: 'category', data: { title: 'Season' } })
    const added = await api.create({ model, data: { title: 'First', category: category.id } })
    const pinned = async (row, name) => ({
      ...member(row, 'publish', name),
      revisionIds: [(await api.findRevisions({ model: name, id: row.id })).results[0].id],
    })
    const a = await contentReleases.create({ name: 'Targets', entries: [await pinned(category, 'category')] }, owner.id)
    const b = await contentReleases.create({ name: 'Cards', entries: [await pinned(added, model), member(old, 'unpublish')] }, owner.id)
    const layers = [b, a].map(({ id, version }) => ({ release: id, version }))
    const page = (api, scope, after) => api.find({ model, sort: 'title', ...scope,
      pagination: { mode: 'cursor', limit: 1, total: true, ...(after && { after }) } })
    const shape = async (api, scope) => {
      const first = await page(api, scope)
      const next = first.pagination.nav.cursors.next
      expect(next).toBeTruthy()
      const second = await page(api, scope, next)
      const card = first.results[0]
      const target = typeof card.category === 'string'
        ? await api.findById({ model: 'category', id: card.category, ...scope }) : card.category
      return { pages: [first, second].map(result => result.results.map(({ id, title }) => ({ id, title }))),
        count: await api.count({ model, ...scope }), total: first.pagination.total.items, target: target.title }
    }
    const scope = { context, perspective: { layers, depth: 2 } }
    const preview = await measured('stack', () => readDocuments(reader => shape(reader, scope)))
    expect(preview).toMatchObject({ pages: [[{ title: 'First' }], [{ title: 'Middle' }]], count: 2, total: 2, target: 'Season' })
    const after = (await page(api, scope)).pagination.nav.cursors.next
    await expect(page(api, { context, perspective: { layers: [layers[1], layers[0]], depth: 2 } }, after)).rejects.toThrow()
    for (const release of [a, b]) {
      expect(await contentReleases.review(release.id, release.version, owner.id)).toMatchObject({ ready: true })
      await contentReleases.publish(release.id, release.version, owner.id)
    }
    expect(await shape(api, { stage: 'published' })).toEqual(preview)
  }, [], undefined, undefined, undefined, { models: [products, categories], contentAPI: { cursorSecret: crypto.randomUUID() } }), 60000)

test('independent campaign checkpoints override live fields without borrowing the ordinary draft', () =>
  customScenario([Model({ name: model, lifecycle, localization: 'none', content: { public: true },
    schema: { title: text({ required: false, content: { public: true, sort: true } }) } })],
  async ({ services: { api, content, contentReleases }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const row = await api.create({ model, data: { title: 'Published' } })
    const live = await api.publish({ model, id: row.id, expectedVersion: row.version, includeShared: true })
    const members = new Map()
    const campaign = async (name, documentId) => {
      const release = await contentReleases.create({ name, entries: [] }, owner.id)
      const added = await contentReleases.campaign(release.id, { action: 'add', expectedVersion: release.version,
        model, scope: 'document', ...(documentId ? { documentId } : { from: { kind: 'new' } }) }, owner.id)
      const result = await contentReleases.campaign(release.id, { action: 'patch', memberId: added.member.id,
        expectedMemberVersion: added.member.version, patch: { title: name } }, owner.id)
      members.set(release.id, added.member.id)
      return { release: release.id, version: result.releaseVersion }
    }
    const a = await campaign('A', row.id)
    const b = await campaign('B', row.id)
    const addition = await campaign('Addition')
    await api.update({ model, id: row.id, expectedVersion: live.version, data: { title: 'Ordinary' } })
    const titles = async layers => (await api.find({ model, context, sort: 'title', perspective: { layers } })).results.map(item => item.title)
    expect(await titles([a, b, addition])).toEqual(['A', 'Addition'])
    expect(await titles([b, a])).toEqual(['B'])
    expect((await api.findById({ model, id: row.id, stage: 'published' })).title).toBe('Published')
    const anonymous = () => content.query({ model, select: { id: true, title: true }, sort: 'title' })
    expect((await anonymous()).results).toEqual([{ id: row.id, title: 'Published' }])
    const selected = await api.find({ model, context, sort: 'title', perspective: { layers: [a, addition] } })
    const expected = selected.results.map(({ id, title }) => ({ id, title }))
    expect(expected.map(item => item.title)).toEqual(['A', 'Addition'])
    for (const layer of [a, addition]) await contentReleases.publish(layer.release, layer.version, owner.id)
    expect((await anonymous()).results).toEqual(expected)
    expect(await api.count({ model, stage: 'published' })).toBe(expected.length)
    expect((await api.findById({ model, id: row.id, stage: 'draft' })).title).toBe('Ordinary')
    const retained = await contentReleases.campaign(b.release, { action: 'read', memberId: members.get(b.release) }, owner.id)
    expect(retained.member.snapshot.values.title).toBe('B')
  }), 60000)

test('checkpoint layers resolve translations independently and reject changed publication bases', () => {
  const story = Model({ name: model, lifecycle, localization: 'field', schema: {
    title: text({ required: false, localized: true }), sku: text({ required: false }),
  } })
  return customScenario([story], async ({ services: { api, contentReleases }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const original = await api.create({ model, locale: 'pl', data: { title: 'Live', sku: 'Public' } })
    const key = { model, id: original.id, locale: 'pl' }
    const live = await api.publish({ ...key, expectedVersion: original.version, includeShared: true })
    const layer = async (name, scope, patch) => {
      const row = await contentReleases.create({ name, entries: [] }, owner.id)
      const add = await contentReleases.campaign(row.id, { action: 'add', expectedVersion: row.version, model,
        documentId: original.id, scope, ...(scope === 'locale' && { locale: 'pl' }) }, owner.id)
      const result = await contentReleases.campaign(row.id, { action: 'patch', memberId: add.member.id,
        expectedMemberVersion: add.member.version, patch }, owner.id)
      return { release: row.id, version: result.releaseVersion }
    }
    const shared = await layer('Shared', 'shared', { sku: 'SKU' })
    const translation = await layer('Translation', 'locale', { title: 'Polski' })
    const draft = await api.update({ ...key, expectedVersion: live.version, data: { title: 'Draft', sku: 'Hidden' } })
    const read = layers => api.findById({ ...key, context, perspective: { layers } })
    expect(await read([shared, translation])).toMatchObject({ title: 'Polski', sku: 'SKU' })
    expect(await read([translation])).toMatchObject({ title: 'Polski', sku: 'Public' })
    await api.publish({ ...key, expectedVersion: draft.version, includeShared: true })
    await expect(read([translation, shared])).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })
}, 60000)

test('four layers accept 500 language pairs and reject the next pair before projection', () =>
  customScenario([Model({ name: model, lifecycle, localization: 'field', schema: {
    title: text({ required: false, localized: true }),
  } })], async ({ services: { api, contentReleases }, owner }) => {
    const context = { actor: { type: 'user', id: owner.id }, authorization: { superAdmin: true, roles: [], permissions: [] } }
    const entries = []
    for (let index = 0; index < 100; index++) {
      const row = await api.create({ model, locale: 'en', data: { title: 'Card ' + index } })
      const key = { model, id: row.id }
      const both = await api.createLocale({ ...key, locale: 'pl', expectedVersion: row.version, data: { title: 'Karta ' + index } })
      const locales = ['en', 'pl']
      const revisionIds = await Promise.all(locales.map(async locale => (await api.findRevisions({ ...key, locale })).results[0].id))
      entries.push({ ...member(both), locales, revisionIds })
    }
    const layer = async (name, pairs) => {
      const row = await contentReleases.create({ name, entries: entries.map((entry, index) => index < pairs ? entry
        : { ...entry, locales: ['en'], revisionIds: [entry.revisionIds[0]] }) }, owner.id)
      return { release: row.id, version: row.version }
    }
    const lower = [await layer('A', 100), await layer('B', 0), await layer('C', 0)]
    const read = top => api.count({ model, locale: 'pl', context, perspective: { layers: [top, ...lower] } })
    const last = await layer('D', 0)
    expect(await measured('four-layers-500-pairs', () => read(last))).toBe(100)
    await expect(read(await layer('Overflow', 1))).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  }), 120000)
