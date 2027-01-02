import { expect, test } from 'vite-plus/test'
import { Model, group, richText, text } from '../src/models/declarations.js'
import { scenario } from './testing/management.mjs'

const model = 'categories',
  locale = 'en'
async function create(client, slug = 'city') {
  return (
    await client.createDocument(model, { locale, data: { name: 'City', slug, identifier: slug } })
  ).document
}

test('thread mutations verify identities, protect stale edits and never edit the content itself', async () => {
  let writable = true
  await scenario(
    async ({ dashboard }) => {
      const client = await dashboard()
      const { id, version } = await create(client)
      const anchor = { scope: 'localized', locale, path: ['name'] }
      const change = (input, stage = 'draft') =>
        client.changeComment(model, id, stage, input, locale)
      const text = (value) => [{ type: 'text', text: value }]
      const createThread = (content) => change({ action: 'create', anchor, content })
      const counts = () => client.commentCounts(model, id, 'draft', undefined, locale)
      expect(await counts()).toMatchObject({ total: 0, writable: true })
      const people = await client.mentionSuggestions(
        model,
        id,
        'draft',
        anchor,
        ' OWN ',
        undefined,
        locale,
      )
      expect(people).toMatchObject([{ name: 'Owner' }])
      for (const content of [
        [],
        text('  '),
        text('x'.repeat(4001)),
        text('bad\0value'),
        [{ type: 'mention', id: 'unknown' }],
        [{ type: 'text', text: 'a', html: 'x' }],
      ])
        await expect(createThread(content)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      const { threadId, commentId } = await createThread([
        { type: 'mention', id: people[0].id, label: 'Forged' },
        ...text(' verify'),
      ])
      const thread = async () =>
        (await client.commentThread(model, id, 'draft', threadId, undefined, locale)).thread
      expect(await thread()).toMatchObject({
        anchor,
        root: { id: commentId, content: [{ type: 'mention', label: 'Owner' }, ...text(' verify')] },
        writable: true,
      })
      const list = (status) =>
        client.commentThreads(model, id, {
          stage: 'draft',
          locale,
          scope: 'fields',
          anchor,
          status,
          offset: 0,
        })
      expect((await list('open')).items).toHaveLength(1)
      const edit = { action: 'edit', threadId, commentId, version: 1, content: text('Edited') }
      await change(edit)
      await expect(change(edit)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      const reply = {
        action: 'reply',
        threadId,
        content: text('Agreed'),
        replyToCommentId: commentId,
      }
      const posted = await change(reply)
      expect(
        (
          await client.commentReplies(
            model,
            id,
            'draft',
            threadId,
            0,
            undefined,
            posted.commentId,
            locale,
          )
        ).items,
      ).toMatchObject([{ replyToCommentId: commentId, content: text('Agreed') }])
      const resolve = { action: 'resolve', threadId, version: (await thread()).version }
      await change(resolve)
      expect((await list('open')).items).toEqual([])
      expect((await list('resolved')).items).toMatchObject([
        { root: { version: 2, content: text('Edited') } },
      ])
      await expect(change(reply)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      await expect(change({ ...resolve, action: 'reopen' })).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      await change({ ...resolve, action: 'reopen', version: (await thread()).version })
      await change({ action: 'delete', threadId, commentId: posted.commentId, version: 1 })
      expect((await thread()).replies).toBe(0)
      writable = false
      expect(await counts()).toMatchObject({ total: 1, writable: false })
      for (const stage of ['draft', 'published'])
        await expect(change(reply, stage)).rejects.toMatchObject({ code: 'COMMENT_ACCESS_DENIED' })
      expect((await client.getDocument(model, id, locale)).document).toMatchObject({
        version,
        name: 'City',
      })
    },
    [],
    undefined,
    (_request, actor) => {
      const identity = { id: actor.id, name: actor.name }
      return {
        actor: identity,
        allows: (_subject, action) => action === 'read' || writable,
        mentionable: async () => [identity],
      }
    },
  )
}, 60000)

test(
  'presence follows the authenticated session and field, while competing autosaves require reconciliation',
  () =>
    scenario(async ({ dashboard }) => {
      const a = await dashboard(),
        b = await dashboard()
      const { id, version } = await create(a)
      const clientId = crypto.randomUUID()
      const beat = { clientId, locale, fieldPath: ['name'] }
      const presence = () => b.editorPresence(model, id, locale)
      await a.heartbeatEditorPresence(model, id, beat)
      await b.leaveEditorPresence(model, id, clientId, locale)
      expect(await presence()).toMatchObject([{ locale, fieldPath: ['name'], activity: 'editing' }])
      await expect(
        a.heartbeatEditorPresence(model, id, { ...beat, clientId: 'invalid' }),
      ).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      await expect(
        a.heartbeatEditorPresence(model, id, { ...beat, locale: 'xx' }),
      ).rejects.toMatchObject({ code: 'INVALID_LOCALIZATION' })
      await a.leaveEditorPresence(model, id, clientId, locale)
      expect(await presence()).toEqual([])
      const save = (client, expectedVersion, data) =>
        client.updateDocument(model, id, {
          locale,
          mode: 'autosave',
          scope: 'localized',
          expectedVersion,
          data,
        })
      const remote = await save(b, version, { slug: 'remote' })
      const pending = { name: 'Local' }
      await expect(save(a, version, pending)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
        status: 409,
      })
      const latest = (await a.getDocument(model, id, locale)).document
      expect(latest).toMatchObject({
        name: 'City',
        slug: 'remote',
        version: remote.document.version,
      })
      const saved = (await save(a, latest.version, pending)).document
      expect(saved).toMatchObject({ name: 'Local', slug: 'remote' })
      const pl = (
        await a.createLocale(model, id, {
          locale: 'pl',
          expectedVersion: saved.version,
          data: { name: 'Miasto', slug: 'miasto' },
        })
      ).document
      expect((await b.getDocument(model, id, locale)).document.name).toBe('Local')
      await expect(a.publishAll(model, id, saved.version, true)).rejects.toMatchObject({
        code: 'CONCURRENCY_CONFLICT',
      })
      const published = await a.publishAll(model, id, pl.version, true)
      expect(published.publishedLocales.sort()).toEqual(['en', 'pl'])
      expect((await b.getDocument(model, id, 'pl', undefined, 'published')).document.name).toBe(
        'Miasto',
      )
    }),
  60000,
)

test(
  'calendar uses half-open UTC ranges, reviewed release titles and separate publication boundaries',
  () =>
    scenario(async ({ dashboard }) => {
      const c = await dashboard()
      const { id, version } = await create(c)
      const other = await create(c, 'evening')
      const day = (n) => new Date(Date.now() + n * 86400000).toISOString()
      const from = day(1),
        at = day(2),
        end = day(3),
        to = day(4)
      const impact = await c.previewImpact({
        model,
        id,
        locale,
        operation: 'publish',
        includeShared: true,
      })
      const schedule = await c.createPublicationSchedule(model, id, {
        action: 'publish',
        locales: [locale],
        startsAt: from,
        endsAt: end,
        timeZone: 'UTC',
        expectedVersion: version,
        includeShared: true,
        impactTokens: [{ locale, token: impact.token }],
      })
      const release = await c.createContentRelease({
        name: 'Evening edition',
        entries: [
          {
            model,
            documentId: other.id,
            operation: 'publish',
            locales: [locale],
            includeShared: true,
            expectedVersion: other.version,
          },
        ],
      })
      await c.scheduleContentRelease(release.id, release.version, at, 'UTC')
      const list = async (input) => (await c.listEditorialCalendar({ from, to, ...input })).events
      expect(await list({ model, locale })).toMatchObject([
        { scheduleId: schedule.id, type: 'publish', boundary: 'start', at: from, title: 'City' },
        { releaseId: release.id, type: 'release', title: 'Evening edition', at },
        { scheduleId: schedule.id, type: 'unpublish', boundary: 'end', at: end },
      ])
      const tag = (await c.tags({ action: 'create', name: 'Christmas 2027', color: '#AABBCC' })).tags[0]
      await c.tags({ action: 'assign', model, documentIds: [id], locale, ids: [tag.id] })
      expect(await list({ mine: true, model, locale, tags: { ids: [tag.id] } })).toMatchObject([
        { scheduleId: schedule.id }, { scheduleId: schedule.id },
      ])
      expect(await list({ tags: { untagged: true } })).toMatchObject([{ releaseId: release.id }])
      expect(await list({ to: at })).toMatchObject([{ type: 'publish' }])
      expect(await list({ type: 'unpublish', from: at })).toMatchObject([{ at: end }])
      for (const query of [{ locale: 'pl' }, { model: 'unrelated' }, { status: 'failed' }])
        expect(await list(query)).toEqual([])
      for (const query of [
        { from: to },
        { from: '2026-01-01' },
        { to: day(65) },
        { type: 'unknown' },
        { status: 'other' },
        { locale: 'en/gb' },
      ])
        await expect(list(query)).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
      const updated = await c.updatePublicationSchedule(schedule.id, { startsAt: day(1.5), expectedVersion: schedule.version })
      await expect(c.cancelPublicationSchedule(schedule.id, schedule.version)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await list({ type: 'publish' })).toMatchObject([{ at: updated.startsAt }])
      await c.cancelPublicationSchedule(schedule.id, updated.version)
      expect(await list({ status: 'scheduled' })).toMatchObject([{ releaseId: release.id }])
    }),
  60000,
)

test('Dashboard editors share fenced leases across sessions and release after a save', async () => {
  const { FieldEditing } = await import('../src/dashboard/models/components/field-editing.js')
  await scenario(async ({ dashboard, replicaDashboard, services, sql }) => {
    const a = await dashboard(), b = await replicaDashboard()
    const { id, version } = await create(a)
    const first = new FieldEditing(a, model, id, locale)
    const second = new FieldEditing(b, model, id, locale)
    try {
      const edit = await first.proof([['name']])
      const stored = () => sql`SELECT r.version::int AS version, r.snapshot->>'name' AS name,
        l.client_id::text AS client, l.fence::text AS proof
        FROM categories_revisions r JOIN public.field_leases l ON l.document_id=r.document_id
        WHERE r.document_id=${id} AND r.locale=${locale} AND r.status='draft' AND l.model=${model}`
      const save = () => a.updateDocument(model, id, { locale, expectedVersion: version,
        scope: 'localized', data: { name: 'Updated' }, edit })
      const before = await stored()
      expect(before).toEqual([{ version, name: 'City', client: edit.clientId, proof: Object.values(edit.fences)[0] }])
      await expect(services.api.update({ model, id, locale, expectedVersion: version, data: { name: 'Service write' } }))
        .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      await expect(b.updateDocument(model, id, { locale, expectedVersion: version,
        scope: 'localized', data: { name: 'Collection edit' } })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await stored()).toEqual(before)
      const [write, acquisition] = await Promise.allSettled([save(), second.proof([['name']])])
      expect(acquisition).toMatchObject({ status: 'rejected',
        reason: { code: expect.stringMatching(/^(CONCURRENCY_CONFLICT|REFERENCE_BUSY)$/) } })
      if (write.status === 'rejected') {
        expect(write.reason).toMatchObject({ code: 'REFERENCE_BUSY' })
        expect(await stored()).toEqual(before)
        await save()
      }
      const committed = await stored()
      expect(committed).toEqual([{ ...before[0], version: version + 1, name: 'Updated' }])
      // Force failure after the guard has attempted to release the selected proof.
      await sql`ALTER TABLE categories_revisions ADD CONSTRAINT fixture_reject_save
        CHECK ((snapshot->>'name') IS DISTINCT FROM 'Reject fixture write')`
      await expect(a.updateDocument(model, id, { locale, expectedVersion: version + 1,
        scope: 'localized', data: { name: 'Reject fixture write' }, edit: { ...edit, releaseOnSave: true } }))
        .rejects.toMatchObject({ status: 500 })
      expect(await stored()).toEqual(committed)
      await expect(a.updateDocument(model, id, { locale, expectedVersion: version, scope: 'localized',
        data: { name: 'Stale' }, edit: { ...edit, releaseOnSave: true } }))
        .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await stored()).toEqual(committed)
      await first.close()
      const next = new FieldEditing(b, model, id, locale)
      try { expect((await next.proof([['name']])).fences).not.toEqual(edit.fences) }
      finally { await next.close() }
    } finally { await first.close(); await second.close() }
  })
}, 30000)

test('a new session can acquire an expired session’s field with a fresh fence', async () => {
  const { FieldEditing } = await import('../src/dashboard/models/components/field-editing.js')
  await scenario(async ({ dashboard, replicaDashboard, sql }) => {
    const a = await dashboard(), b = await replicaDashboard()
    const { id } = await create(a)
    const first = new FieldEditing(a, model, id, locale)
    const second = new FieldEditing(b, model, id, locale)
    try {
      const prior = await first.proof([['name']])
      await sql`UPDATE public.session SET "expiresAt"=clock_timestamp()
        WHERE id IN (SELECT session_id FROM public.field_leases WHERE model=${model} AND document_id=${id})`
      const next = await second.proof([['name']])
      expect(Object.values(next.fences)).toHaveLength(1)
      expect(Object.values(next.fences)).not.toEqual(Object.values(prior.fences))
    } finally { await Promise.allSettled([first.close(), second.close()]) }
  })
}, 60000)

test('a localized lease survives intermediate saves until its editor finishes', async () => {
  const { FieldEditing } = await import('../src/dashboard/models/components/field-editing.js')
  await scenario(async ({ dashboard, sql }) => {
    const a = await dashboard(), b = await dashboard()
    const created = await create(a)
    const localized = await a.createLocale(model, created.id, {
      locale: 'pl', expectedVersion: created.version, data: { name: 'Miasto', slug: 'miasto' },
    })
    const { id, version } = localized.document
    const first = new FieldEditing(a, model, id, 'pl')
    const second = new FieldEditing(b, model, id, 'pl')
    try {
      const edit = await first.proof([['name']])
      const stored = () => sql`SELECT path, client_id::text AS client, fence::text AS proof
        FROM public.field_leases WHERE model=${model} AND document_id=${id} ORDER BY path`
      const key = JSON.stringify(['pl', 'name'])
      expect(Object.keys(edit.fences)).toEqual([key])
      const proof = edit.fences[key]
      expect(proof).toBeTruthy()
      expect(await stored()).toEqual([{ path: key, client: edit.clientId, proof }])

      await expect(second.proof([['name']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      const firstSave = await a.updateDocument(model, id, { locale: 'pl', expectedVersion: version,
        scope: 'localized', data: { name: 'Pierwszy zapis' }, edit })
      expect(firstSave.document.name).toBe('Pierwszy zapis')
      expect(await stored()).toEqual([{ path: key, client: edit.clientId, proof }])
      await expect(second.proof([['name']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })

      const secondSave = await a.updateDocument(model, id, { locale: 'pl', expectedVersion: firstSave.document.version,
        scope: 'localized', data: { name: 'Drugi zapis' }, edit })
      expect(secondSave.document.name).toBe('Drugi zapis')
      expect(await stored()).toEqual([{ path: key, client: edit.clientId, proof }])
      await expect(second.proof([['name']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })

      await first.close()
      expect(await stored()).toEqual([])
      const fresh = new FieldEditing(b, model, id, 'pl')
      try {
        const acquired = await fresh.proof([['name']])
        expect(Object.keys(acquired.fences)).toEqual([key])
        expect(acquired.fences[key]).toBeTruthy()
        expect(acquired.fences[key]).not.toBe(proof)
        expect(await stored()).toEqual([{ path: key, client: acquired.clientId, proof: acquired.fences[key] }])
      } finally { await fresh.close() }
    } finally { await first.close(); await second.close() }
  })
}, 30000)

test('localized leases allow disjoint saves and contend on shared or whole-value fields', async () => {
  const { FieldEditing } = await import('../src/dashboard/models/components/field-editing.js')
  const article = Model({
    name: 'leasearticle', localization: 'field', lifecycle: { drafts: true, revisions: true },
    schema: {
      title: text({ localized: true, required: false }),
      description: text({ localized: true, required: false }),
      cover: text({ required: false }),
      details: group({ required: false, fields: {
        left: text({ required: false }), right: text({ required: false }),
      } }),
      body: richText({ required: false }),
    },
  })
  await scenario(async ({ dashboard, sql }) => {
    const first = await dashboard(), second = await dashboard()
    const created = (await first.createDocument('leasearticle', {
      locale: 'en', data: { title: 'Town', description: 'English', cover: 'cover-a' },
    })).document
    const translated = (await first.createLocale('leasearticle', created.id, {
      locale: 'pl', expectedVersion: created.version, data: { title: 'Miasto', description: 'Polski' },
    })).document
    const id = created.id
    const owner = new FieldEditing(first, 'leasearticle', id, 'pl')
    const english = new FieldEditing(second, 'leasearticle', id, 'en')
    const polish = new FieldEditing(second, 'leasearticle', id, 'pl')
    const shared = new FieldEditing(first, 'leasearticle', id, 'pl')
    const otherShared = new FieldEditing(second, 'leasearticle', id, 'en')
    const left = new FieldEditing(first, 'leasearticle', id, 'pl')
    const right = new FieldEditing(second, 'leasearticle', id, 'pl')
    const richTextOwner = new FieldEditing(first, 'leasearticle', id, 'pl')
    const richTextOther = new FieldEditing(second, 'leasearticle', id, 'en')
    const leases = () => sql`SELECT path, client_id::text AS client, fence::text AS fence
      FROM public.field_leases WHERE model='leasearticle' AND document_id=${id} ORDER BY path`
    try {
      const ownerProof = await owner.proof([['title']])
      const englishProof = await english.proof([['title']])
      const polishProof = await polish.proof([['description']])
      const titlePl = JSON.stringify(['pl', 'title'])
      const titleEn = JSON.stringify(['en', 'title'])
      const descriptionPl = JSON.stringify(['pl', 'description'])
      expect(await leases()).toEqual([
        { path: titleEn, client: englishProof.clientId, fence: englishProof.fences[titleEn] },
        { path: descriptionPl, client: polishProof.clientId, fence: polishProof.fences[descriptionPl] },
        { path: titlePl, client: ownerProof.clientId, fence: ownerProof.fences[titlePl] },
      ])

      const englishSaved = await second.updateDocument('leasearticle', id, {
        locale: 'en', scope: 'localized', expectedVersion: translated.version,
        data: { title: 'City' }, edit: englishProof,
      })
      const polishDescriptionSaved = await second.updateDocument('leasearticle', id, {
        locale: 'pl', scope: 'localized', expectedVersion: englishSaved.document.version,
        data: { description: 'Opis' }, edit: polishProof,
      })
      const polishTitleSaved = await first.updateDocument('leasearticle', id, {
        locale: 'pl', scope: 'localized', expectedVersion: translated.version,
        data: { title: 'Warszawa' }, edit: ownerProof,
      })
      const rows = await sql`SELECT locale, snapshot->>'title' AS title, snapshot->>'description' AS description
        FROM leasearticle_revisions WHERE document_id=${id} AND status='draft' ORDER BY locale`
      expect(rows).toEqual([
        { locale: 'en', title: 'City', description: 'English' },
        { locale: 'pl', title: 'Warszawa', description: 'Opis' },
      ])
      expect(polishTitleSaved.document.version).toBe(polishDescriptionSaved.document.version + 1)

      const sharedProof = await shared.proof([['cover']])
      await expect(otherShared.proof([['cover']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      const coverKey = JSON.stringify([null, 'cover'])
      expect(await leases()).toContainEqual({ path: coverKey, client: sharedProof.clientId, fence: sharedProof.fences[coverKey] })

      const leftProof = await left.proof([['details', 'left']])
      const rightProof = await right.proof([['details', 'right']])
      expect(leftProof.fences).toHaveProperty(JSON.stringify([null, 'details.left']))
      expect(rightProof.fences).toHaveProperty(JSON.stringify([null, 'details.right']))
      const richTextProof = await richTextOwner.proof([['body']])
      await expect(richTextOther.proof([['body']])).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await leases()).toContainEqual({
        path: JSON.stringify([null, 'body']), client: richTextProof.clientId,
        fence: richTextProof.fences[JSON.stringify([null, 'body'])],
      })
    } finally {
      await Promise.all([owner.close(), english.close(), polish.close(), shared.close(), otherShared.close(),
        left.close(), right.close(), richTextOwner.close(), richTextOther.close()])
    }
  }, [], undefined, undefined, undefined, { models: [article] })
}, 60000)

test('coordination labels visible lease holders and omits fields outside current grants', async () => {
  await scenario(async ({ dashboard, request, anonymous, deliveries, login, password }) => {
    const owner = await dashboard()
    const { id } = await create(owner)
    const clientId = crypto.randomUUID()
    const acquired = await owner.coordinateDocument(model, id, {
      clientId, locale, action: 'acquire', paths: [['name'], ['slug']],
    })
    const ownerLeases = await owner.coordinateDocument(model, id, {
      clientId: crypto.randomUUID(), locale, action: 'sync',
    })
    expect(ownerLeases.leases.find(item => item.path[0] === 'name')).toMatchObject({
      mine: false, holder: { sameAccount: true },
    })
    expect(ownerLeases.leases.find(item => item.path[0] === 'name').holder).not.toHaveProperty('name')

    const role = await request('access/roles', 'POST', { name: 'Name editor', permissions: [
      'schema:read', 'documents:read', 'documents:write', `model.${model}:read`, `model.${model}:update`,
      `field.${model}.name:read`, `field.${model}.name:write`,
    ] }, 201)
    const email = 'field-editor@example.test'
    await request('access/invitations', 'POST', { email, roleIds: [role.role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', {
      token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff',
    }, 201)
    const editor = await login(email, true)
    const visible = await editor.coordinateDocument(model, id, {
      clientId: crypto.randomUUID(), locale, action: 'sync',
    })
    expect(visible.leases.map(item => item.path)).toEqual([['name']])
    expect(visible.leases[0]).toMatchObject({ mine: false, holder: { sameAccount: false, id: visible.participants[0].id, name: 'Owner' } })
    expect(visible.leases[0]).not.toHaveProperty('fence')
    expect(visible.participants).toEqual([{ id: expect.any(String), name: 'Owner' }])
    expect(visible.leases.some(item => item.key === acquired.leases.find(lease => lease.path[0] === 'slug').key)).toBe(false)
  })
}, 30000)

test('releasing one field with a complete proof leaves the sibling renewable', async () => {
  await scenario(async ({ dashboard, sql }) => {
    const first = await dashboard()
    const second = await dashboard()
    const { id } = await create(first)
    const clientId = crypto.randomUUID()
    const other = crypto.randomUUID()
    const acquired = await first.coordinateDocument(model, id, {
      clientId, locale, action: 'acquire', paths: [['name'], ['slug']],
    })
    const fences = Object.fromEntries(acquired.leases.map(lease => [lease.key, lease.fence]))
    const slug = acquired.leases.find(lease => lease.path[0] === 'slug')
    expect(Object.keys(fences)).toHaveLength(2)
    const release = () => first.coordinateDocument(model, id, {
      clientId, locale, action: 'release', paths: [['name']], fences,
    })
    await release()
    const stored = () => sql`SELECT path, client_id::text AS client, fence::text AS proof
      FROM public.field_leases WHERE model=${model} AND document_id=${id} ORDER BY path`
    expect(await stored()).toEqual([{ path: slug.key, client: clientId, proof: slug.fence }])
    const next = await second.coordinateDocument(model, id, {
      clientId: other, locale, action: 'acquire', paths: [['name']],
    })
    const name = next.leases.find(lease => lease.mine)
    expect(name.fence).not.toBe(fences[name.key])
    await release()
    await first.coordinateDocument(model, id, {
      clientId, locale, action: 'sync', fences: { [slug.key]: slug.fence },
    })
    expect(await stored()).toEqual([
      { path: name.key, client: other, proof: name.fence },
      { path: slug.key, client: clientId, proof: slug.fence },
    ])
  })
}, 30000)

for (const replica of [false, true]) test(`an expired tab cannot renew, save or release its replacement lease on ${replica ? 'another host' : 'the same host'}`, async () => {
  await scenario(async ({ dashboard, replicaDashboard, sql }) => {
    const client = await dashboard()
    const { id, version } = await create(client)
    const other = replica ? await replicaDashboard() : client
    const acquire = async editor => {
      const clientId = crypto.randomUUID()
      const { leases } = await editor.coordinateDocument(model, id, {
        clientId, locale, action: 'acquire', paths: [['name']],
      })
      expect(leases).toHaveLength(1)
      const [lease] = leases
      expect(lease.fence).toBeTruthy()
      return { clientId, fences: { [lease.key]: lease.fence } }
    }
    const stale = await acquire(client)
    await sql`UPDATE public.field_leases SET expires_at = clock_timestamp() - interval '1 second'
      WHERE model=${model} AND document_id=${id} AND client_id=${stale.clientId}`
    const current = await acquire(other)
    expect(current.fences).not.toEqual(stale.fences)
    const stored = () => sql`SELECT client_id::text AS client, fence::text AS proof, expires_at
      FROM public.field_leases WHERE model=${model} AND document_id=${id}`
    const replacement = await stored()
    expect(replacement).toMatchObject([{ client: current.clientId, proof: Object.values(current.fences)[0] }])
    await expect(client.coordinateDocument(model, id, { ...stale, locale, action: 'sync' }))
      .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    await expect(client.updateDocument(model, id, { locale, expectedVersion: version,
      scope: 'localized', data: { name: 'Late save' }, edit: { ...stale, releaseOnSave: true } }))
      .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    await client.coordinateDocument(model, id, { ...stale, locale, action: 'release', paths: [['name']] })
    expect(await stored()).toEqual(replacement)
    const saved = await other.updateDocument(model, id, { locale, expectedVersion: version,
      scope: 'localized', data: { name: 'Current tab' }, edit: { ...current, releaseOnSave: true } })
    expect(saved.document.name).toBe('Current tab')
    expect(await stored()).toEqual([])
  })
}, 30000)

test('revoking a session fences its late writes and releases on another host', async () => {
  await scenario(async ({ dashboard, replicaDashboard, password, sql }) => {
    const original = await dashboard(), replacement = await replicaDashboard()
    const { id, version } = await create(original)
    const paths = [['name']]
    const acquire = async client => {
      const clientId = crypto.randomUUID()
      const { leases } = await client.coordinateDocument(model, id, { clientId, locale, action: 'acquire', paths })
      expect(leases).toHaveLength(1)
      const [lease] = leases
      expect(lease.fence).toBeTruthy()
      return { clientId, fences: { [lease.key]: lease.fence } }
    }
    const stale = await acquire(original)
    const session = (await original.listSessions()).find(item => item.current)
    await replacement.revokeSession(session.token, password)
    await expect(original.coordinateDocument(model, id, { ...stale, locale, action: 'sync' }))
      .rejects.toMatchObject({ status: 401 })
    // Revocation denies the old session immediately. Its lease still has the original server deadline.
    await expect(acquire(replacement)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
    await sql`UPDATE public.field_leases SET expires_at = clock_timestamp() - interval '1 second'
      WHERE model=${model} AND document_id=${id} AND client_id=${stale.clientId}`
    const next = await acquire(replacement)
    expect(next.fences).not.toEqual(stale.fences)
    const stored = () => sql`SELECT client_id::text AS client, fence::text AS proof, expires_at
      FROM public.field_leases WHERE model=${model} AND document_id=${id}`
    const held = await stored()
    expect(held).toMatchObject([{ client: next.clientId, proof: Object.values(next.fences)[0] }])
    await expect(original.coordinateDocument(model, id, { ...stale, locale, action: 'sync' }))
      .rejects.toMatchObject({ status: 401 })
    await expect(original.updateDocument(model, id, { locale, expectedVersion: version,
      scope: 'localized', data: { name: 'Revoked' }, edit: stale })).rejects.toMatchObject({ status: 401 })
    await expect(original.coordinateDocument(model, id, { ...stale, locale, action: 'release', paths }))
      .rejects.toMatchObject({ status: 401 })
    expect(await stored()).toEqual(held)
    const saved = await replacement.updateDocument(model, id, { locale, expectedVersion: version,
      scope: 'localized', data: { name: 'New owner' }, edit: { ...next, releaseOnSave: true } })
    expect(saved.document.name).toBe('New owner')
    expect(await stored()).toEqual([])
  })
}, 30000)
