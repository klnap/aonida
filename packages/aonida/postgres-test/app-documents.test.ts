import { auth, api, modules, media, jobs } from '../src/application/facades.js'
import { applicationPool } from '../src/database/postgres/owned-pool.js'
import { expect, test } from 'vite-plus/test'
import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'
import { preparePostgresSearch, backfillPostgresSearch } from '../src/database/postgres/search-provisioning.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { createApp, createAppHost, Operation, Event } from '../src/application/instance.js'
import { Model, text } from '../src/models/declarations.js'
import { fakeStorage } from '../src/testing/fakes.js'
import { login } from './testing/workflows.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { diffSchema } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('App document calls share a verified session and roll back with their operation', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const secret = crypto.randomUUID()
    const models = [
      Model({ name: 'productVariant', localization: 'none', schema: { title: text({ required: false }) } }),
      Model({ name: 'bulletin', localization: 'field', lifecycle: { drafts: true, revisions: true }, schema: { title: text({ required: false, localized: true }) } }),
      Model({ name: 'notice', localization: 'none', lifecycle: { drafts: true, revisions: true }, schema: { title: text({ required: false }) } }),
      Model({ name: 'asset', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    ]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const baseURL = 'http://127.0.0.1:4178'
    const updated = Event({ name: 'catalog.updated', durable: true, schema: z.object({ id: z.string() }) })
    const delivered: string[] = []
    const attempts: string[] = []
    const external: string[] = []
    const checkCatalog = Operation.mutation({
      name: 'catalog.checkAccess', input: z.object({}), access: { permission: 'catalog:checkAccess' },
      run: () => true,
    })
    const reactions: string[] = []
    const ran: string[] = []
    const audit = Job({
      name: 'catalog.audit', input: z.object({ id: z.string() }),
      async authorize({ actor }): Promise<boolean> {
        return host.services.accessManagement.canUser(actor.id, 'catalog:checkAccess')
      },
      async run({ input }) {
        expect(() => modules.has('catalog')).toThrow(/must declare/)
        expect(auth.actor?.type).toBe('worker')
        expect(auth.user).toBeUndefined()
        ran.push(input.id)
      },
    })
    let mapped: Request | undefined
    const host = await createAppHost({
      modules: [{ name: 'catalog', operations: [checkCatalog], jobs: [audit],
        permissions: { 'checkAccess': 'Check catalog' },
        events: [updated], subscriptions: [app => app.events.on(updated, async ({ payload, eventId, actor }) => {
        expect(actor).toBeUndefined()
        await expect(app.api.execute(checkCatalog, {})).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const reaction = await jobs.enqueue(audit.name, payload, { idempotencyKey: 'catalog.audit:' + eventId })
        reactions.push(reaction.id)
        expect(eventId).toBeTruthy()
        attempts.push(eventId!)
        if (attempts.length === 1) throw new Error('transient handler failure')
        delivered.push(payload.id)
      }, { id: 'catalog.audit' })] }],
      delivery: { outbox: { source: 'https://example.test/', targets: ['website'], dispatcher: {
        async dispatch({ events }) {
          external.push(...events.map(event => event.id))
          return { status: 'accepted', results: [{ target: 'website', status: 'accepted' }] }
        },
      } } },
      providers: { storage: { default: fakeStorage().adapter } },
      contentAPI: { cursorSecret: crypto.randomUUID() }, models, database: { url, migrations: playgroundMigrations },
      authentication: { baseURL, secret,
        identityProviders: { example: {
          async verify(request) { return request.headers.get('authorization') === 'test-proof' ? 'member' : undefined },
          async session(subject) { return subject === 'member' ? mapped : undefined },
        } },
      },
    }, { root: aonidaRepositoryRoot, production: false })
    try {
      const pool = await applicationPool(host.services.database)
      if (!pool) throw new Error('Missing application PostgreSQL pool')
      let acquired = 0
      const record = () => { acquired++ }
      pool.on('acquire', record)
      try {
        expect((await host.authentication.status()).schema).toBe('available')
        expect(acquired).toBe(1)
      } finally { pool.off('acquire', record) }
      const credentials = { email: 'owner@example.test', password: 'a-secure-owner-password-2026' }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const response = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' }, body: JSON.stringify(credentials),
      }), '127.0.0.1')
      const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
      const identity = await host.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))
      if (identity.status !== 'ok') throw new Error(identity.status)
      const options = { actor: identity.actor }
      await preparePostgresSearch({ url, schema: host.services.schema })
      for (let batch = 0; batch < 20; batch++) if ((await backfillPostgresSearch({ url, schema: host.services.schema })).ready) break
      const file = new File(['%PDF-1.4\n%%EOF'], 'example.pdf', { type: 'application/pdf' })
      await expect(host.app.media.upload({ file })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const uploaded = await host.app.media.upload({ file }, options)
      expect(uploaded.document.id).toMatch(/^asset_/)
      expect(uploaded.file).not.toHaveProperty('key')
      const asset = { model: 'asset', id: uploaded.document.id }
      await expect(host.app.media.stat(asset)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.stat(asset, options)).resolves.toMatchObject({ contentType: 'application/pdf' })
      const model = 'productVariant'
      const data = { title: 'Blue' }
      const created = await host.app.api.create({ model, data }, options)
      const { tags, withRequest } = host.app
      const request = new Request(baseURL, { headers: { cookie } })
      const embedded = await createApp({
        models: [], database: { url, migrations: playgroundMigrations }, authentication: { baseURL, secret },
      }, { production: false })
      try {
        await expect(embedded.withRequest(new Request(baseURL), () => true))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const scoped = await embedded.withRequest(request, async context => {
          expect(context.request).toBe(request)
          expect(Object.isFrozen(context)).toBe(true)
          expect(context.auth.actor?.id).toBe(identity.actor.id)
          expect(embedded.services.auth.current()).toBe(context.auth.actor)
          expect(host.app.auth.actor).toBeUndefined()
          await expect(embedded.withRequest(new Request(baseURL), () => true))
            .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
          return embedded.withRequest(request, nested => nested.auth)
        })
        expect(scoped.actor).toBeUndefined()
        expect(embedded.services.auth.current()).toBeUndefined()
      } finally { await embedded.close() }
      const tag = await tags.create({ data: { name: 'New', color: '#123abc' } }, options)
      await expect(tags.find()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(withRequest(new Request(baseURL), () => true)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const scope = { model, documentIds: [created.id] }
      const change = { ...scope, ids: [tag.id] }
      let verifiedInvisible = false
      const assign = Operation.mutation({
        name: 'catalog.mark', input: z.object({ rollback: z.boolean() }), access: { permission: 'documents:read' },
        async run({ app, input }) {
          if (!input.rollback) {
            await app.tags.remove(change)
            return
          }
          await app.tags.assign(change)
          expect((await app.tags.assigned(scope)).assignments[created.id]).toEqual([tag.id])
          expect(await sql`select * from aonida_tag_assignments where document_id = ${created.id}`).toEqual([])
          verifiedInvisible = true
          throw Error('abort assignment')
        },
      })
      await withRequest(request, async () => {
        await expect(host.app.api.execute(assign, { rollback: true })).rejects.toMatchObject({ code: 'OPERATION_FAILED' })
        expect(verifiedInvisible).toBe(true)
        expect((await tags.assigned(scope)).assignments[created.id]).toEqual([])
        await withRequest(request, () => tags.assign(change))
        expect(await tags.findById({ id: tag.id })).toEqual(tag)
        await expect(tags.replace({ model, documentId: created.id, ids: [], expectedIds: [] }))
          .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        await expect(withRequest(new Request(baseURL), () => true)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      })
      await host.app.api.execute(assign, { rollback: false }, options)
      expect((await tags.assigned(scope, options)).assignments[created.id]).toEqual([])
      const replace = () => tags.replace({ model, documentId: created.id, ids: [tag.id], expectedIds: [] }, options)
      const settled = await Promise.allSettled([replace(), replace()])
      expect(settled.filter(item => item.status === 'fulfilled')).toHaveLength(1)
      expect(settled.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'CONCURRENCY_CONFLICT' } })
      const later = Promise.withResolvers<void>()
      let detached!: Promise<unknown>
      await withRequest(request, () => {
        detached = later.promise.then(() => tags.assigned(scope))
      })
      later.resolve()
      await expect(detached).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(tags.assigned(scope)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.search({ query: 'Blue' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect((await host.app.api.search({ query: 'example.pdf' }, options)).results).toMatchObject([{ model: 'asset', data: { id: uploaded.document.id } }])
      expect((await host.app.api.find({ pagination: { total: true }, model, search: 'blue', tags: { ids: [tag.id] } }, options)).pagination).toMatchObject({ total: { items: 1 } })
      expect((await host.app.api.find({ pagination: { total: true }, model, tags: { ids: [tag.id] } }, options)).pagination).toMatchObject({ total: { items: 1 } })
      expect((await host.app.api.find({ pagination: { total: true }, model, where: {}, sort: [], select: { title: true } }, options)).results).toEqual([data])
      await expect(host.app.api.find({ pagination: { total: true }, model, select: { missing: true } }, options)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
      expect(created.id).toMatch(/^product_variant_/)
      const release = Promise.withResolvers<void>()
      let detachedWrite!: Promise<unknown>
      const rollback = Operation.mutation({
        name: 'catalog.rollback', access: { permission: 'documents:read' }, input: z.object({}),
        async run({ app }) {
          const nested = await app.api.create({ model, data })
          await app.events.emit(updated, { id: nested.id })
          expect((await app.api.find({ pagination: { total: true }, model })).pagination).toMatchObject({ total: { items: 2 } })
          detachedWrite = release.promise.then(() => api.create({ model, data }, options))
          throw new Error('rollback probe')
        },
      })
      await expect(host.app.api.execute(rollback, {}, options)).rejects.toMatchObject({ code: 'OPERATION_FAILED', operation: 'catalog.rollback', cause: expect.objectContaining({ message: 'rollback probe' }) })
      release.resolve()
      await expect(detachedWrite).rejects.toThrow(/expired/)
      const invalid = Operation.mutation({
        name: 'catalog.invalid', access: { permission: 'documents:read' }, input: z.object({}), output: z.string().min(1),
        async run({ app }) {
          const nested = await app.api.create({ model, data })
          await app.events.emit(updated, { id: nested.id })
          return ''
        },
      })
      const outer = Operation.mutation({
        name: 'catalog.outer', access: { permission: 'documents:read' }, input: z.object({}),
        async run({ app }) {
          await expect(app.api.execute(invalid, {})).rejects.toMatchObject({ code: 'INVALID_OPERATION_OUTPUT' })
          return true
        },
      })
      await expect(host.app.api.execute(outer, {}, options)).rejects.toMatchObject({ code: 'INVALID_OPERATION_OUTPUT' })
      const commit = Operation.mutation({
        name: 'catalog.commit', access: { permission: 'documents:read' }, input: z.object({}),
        run: ({ app }) => app.events.emit(updated, { id: created.id }),
      })
      const unsubscribe = host.app.events.on(updated, () => {}, { id: 'catalog.removed' })
      await host.app.api.execute(commit, {}, options)
      unsubscribe()
      expect(delivered).toEqual([])
      expect(await host.app.processOutbox()).toMatchObject({ retrying: 1, accepted: 0 })
      expect(await sql`SELECT status, attempts FROM public.content_outbox_delivery WHERE target='@catalog.removed'`).toMatchObject([{ status: 'pending', attempts: 0 }])
      await sql`UPDATE public.content_outbox_delivery SET available_at=now() WHERE target='@catalog.audit'`
      expect(await host.app.processOutbox()).toMatchObject({ accepted: 1 })
      expect(attempts).toEqual([attempts[0], attempts[0]])
      expect(delivered).toEqual([created.id])
      expect(external).toEqual([])
      expect(reactions).toEqual([reactions[0], reactions[0]])
      expect(await host.app.processJobs()).toMatchObject({ completed: 1 })
      expect(ran).toEqual([created.id])
      expect((await host.app.api.find({ pagination: { total: true }, model }, options)).results.map(doc => doc.id)).toEqual([created.id])

      const grouped = await host.app.api.search({ query: 'blue', groupBy: 'model', model: {
        productVariant: { pagination: { mode: 'cursor', total: true }, select: { title: true } },
        notice: { pagination: false },
      } }, options)
      expect(grouped.results.productVariant).toEqual([data])
      expect(grouped.pagination.productVariant).toMatchObject({ total: { items: 1 } })
      expect(grouped.pagination.notice).toBe(false)
      expect(grouped.results.notice).toEqual([])
      const [owner] = await host.services.accessManagement.lookupActiveUsers({ query: credentials.email, limit: 1 })
      const key = await host.authentication.createCredential(owner!.id, {
        name: 'inventory', expiresInDays: 1, permissions: ['documents:read'], models: [model], locales: '*',
        fieldGrants: [{ model, fields: [{ path: 'title', read: true, write: false }] }],
      })
      const keyRequest = new Request(baseURL, { headers: { 'x-api-key': key.secret } })
      await withRequest(keyRequest, async () => {
        expect(auth.actor).toMatchObject({ type: 'machine', id: 'key:' + key.id })
        expect(auth.user).toBeUndefined()
        await expect(api.execute(checkCatalog, {})).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      })
      const role = await host.services.accessManagement.createRole({ name: 'Reader', actorId: owner!.id,
        permissions: ['catalog:checkAccess', 'documents:read', 'model.productvariant:read', 'field.productvariant.title:read'] })
      const email = 'reader@example.test'
      const invitation = await host.services.accessManagement.createInvitation({ email, roleIds: [role.id], expiresInDays: 2, actorId: owner!.id })
      const userId = await host.authentication.establishInvitedAccount({ email, firstName: 'Read', lastName: 'Only', password: credentials.password })
      await host.services.accessManagement.acceptInvitation({ token: invitation.token, userId, firstName: 'Read', lastName: 'Only' })
      const signIn = () => host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: credentials.password }),
      }), '127.0.0.1')
      const login = await signIn()
      const session = login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
      const reader = await host.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie: session } }))
      if (reader.status !== 'ok') throw new Error(reader.status)
      const access = { actor: reader.actor }
      const readerRequest = new Request(baseURL, { headers: { cookie: session } })
      const proof = new Request(baseURL, { headers: { authorization: 'test-proof' } })
      expect(() => auth.actor).toThrow(/No active execution/)
      expect(host.app.auth.actor).toBeUndefined()
      expect(host.app.auth.user).toBeUndefined()
      mapped = request
      expect((await host.dispatch(() => auth.authenticate(proof, 'example'))).status).toBe('forbidden')
      mapped = readerRequest
      expect((await host.dispatch(() => auth.authenticate(proof, 'other'))).status).toBe('forbidden')
      expect((await host.dispatch(() => auth.authenticate(new Request(baseURL), 'example'))).status).toBe('unauthenticated')
      expect(await host.dispatch(() => auth.authenticate(proof, 'example'))).toMatchObject({ status: 'ok', actor: { id: reader.actor.id, superAdmin: false }, setCookies: [] })
      await Promise.all([
        withRequest(request, async () => {
          expect((await tags.assigned(scope)).assignments[created.id]).toEqual([tag.id])
          expect(auth.actor?.id).toBe(identity.actor.id)
        }),
        withRequest(readerRequest, async () => {
          await expect(api.find({ model }, options)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
          expect((await api.find({ model })).results[0]?.id).toBe(created.id)
          expect(auth.actor?.id).toBe(reader.actor.id)
          expect(auth.user?.email).toBe(email)
          expect(auth.user).toBe(auth.user)
          expect(auth.user).toEqual({ email, id: reader.actor.id, name: 'Read Only', firstName: 'Read', lastName: 'Only' })
          await expect(tags.remove(change)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
          await expect(tags.remove(change, options)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        }),
      ])
      const sequence = host.app.api.paginate({ model, pagination: { mode: 'cursor', limit: 1 } }, access)
      const seen = []
      for await (const row of sequence) seen.push(row.id)
      expect(seen).toEqual([created.id])
      const cancelled = new AbortController()
      cancelled.abort()
      const batches = host.app.api.paginate({ model }, { ...access, signal: cancelled.signal }).pages()
      expect((await batches[Symbol.asyncIterator]().next()).done).toBe(true)
      const hits = await host.app.api.search({ query: 'blue', model }, access)
      const marked = await host.app.api.search({ query: 'blue', model, highlight: true }, access)
      expect(marked.results[0]?.meta?.highlights.title?.some(segment => segment.matched)).toBe(true)
      for (const selected of [[model], [model, model], [model, 'notice']] as const)
        expect(await host.app.api.search({ query: 'blue', model: selected }, access)).toEqual(hits)
      expect((await host.app.api.search({ query: 'blue', model: 'notice' }, access)).results).toEqual([])
      expect((await host.app.api.search({ query: 'blue', model: 'notice' }, options)).results).toEqual([])
      expect((await host.app.api.search({ query: 'blue', model: ['notice', model] }, options)).results).toEqual(hits.results)
      for (const invalid of [{ model: [] }, { model: '' }, { model: null }, { model: [model, 1] }, { model: [model, 'unknown'] },
        { model: Array(513).fill(model) }, { models: [model] }, { model, models: [model] }])
        await expect(host.app.api.search({ query: 'blue', ...invalid } as never, options)).rejects.toMatchObject({ code: 'QUERY_VALIDATION_ERROR' })
      expect(hits.results).toEqual([{ model, data: { id: created.id, title: 'Blue', kind: 'document' } }])
      expect((await host.app.api.search({ query: 'example.pdf' }, access)).results).toEqual([])
      await expect(host.app.api.execute(checkCatalog, {}, access)).resolves.toBe(true)
      await expect(host.app.api.execute('catalog.checkAccess', {}, access)).resolves.toBe(true)
      const collision = Operation.mutation({
        name: checkCatalog.name, input: z.object({}), access: { permission: 'documents:read' },
        run: () => 'different contract',
      })
      await expect(host.app.api.execute(collision, {}, access)).rejects.toMatchObject({ code: 'OPERATION_NOT_FOUND' })
      await expect(host.app.media.delete(asset, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.list({ model: ['asset'] }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.reconcile({}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.planStorageMigration({ destination: 'storage-next' }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.migrateStorage({ model, id: created.id, destination: 'storage-next', sourceStorage: 'storage-original', sourceKey: 'key', expectedSourceVersion: 'a'.repeat(64) }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.media.upload({ file }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect((await host.app.api.find({ pagination: { total: true }, model }, access)).results[0]?.title).toBe('Blue')
      expect((await host.app.api.find({ pagination: { total: true }, model, select: { title: true } }, access)).results).toEqual([data])
      await expect(host.app.api.create({ model, data }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const notice = await host.app.api.create({ model: 'notice', data: { title: 'First' } }, options)
      const restricted = { query: 'First', model: [model, 'notice'] } as const
      expect((await host.app.api.search(restricted, options)).results).toMatchObject([{ model: 'notice', data: { id: notice.id } }])
      expect(await host.app.api.search(restricted, access)).toMatchObject({ results: [], pagination: { nav: { has: { next: false } } } })
      const target = { model: 'notice', id: notice.id }
      const history = Operation.mutation({
        name: 'catalog.history', access: { permission: 'documents:read' }, input: z.object({}),
        run: ({ ctx }) => ctx.documents.findRevisions(target),
      })
      await expect(host.app.api.execute(history, {}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const bulletin = await host.services.api.create({ model: 'bulletin', locale: 'en', data: { title: 'News' } })
      const translation = { model: 'bulletin', id: bulletin.id, locale: 'pl' }
      const translate = Operation.mutation({
        name: 'catalog.translateBulletin', access: { permission: 'documents:read' }, input: z.object({}),
        run: async ({ ctx }) => {
          const identity = { model: translation.model, id: translation.id }
          const draft = await ctx.documents.findById({ ...identity, locale: 'en' })
          const localized = await ctx.documents.createLocale({ ...translation, expectedVersion: draft!.version!, data: { title: 'Nowości' } })
          const counts = await ctx.documents.getTranslationCounts({ model: identity.model, ids: [identity.id] })
          const details = await ctx.documents.getTranslations(identity)
          const workspace = await ctx.documents.getLocalization(identity)
          const result = await ctx.documents.publishAll({ ...identity, expectedVersion: localized.version!, confirmShared: true })
          const edit = await ctx.documents.update({ ...translation, scope: 'localized', expectedVersion: result.version, data: { title: 'Draft' } })
          const reverted = await ctx.documents.discardDraft({ ...translation, expectedVersion: edit.version! })
          const removed = await ctx.documents.unpublish({ ...translation, expectedVersion: reverted.version! })
          const current = await ctx.documents.findById(translation)
          const deleted = await ctx.documents.deleteLocale({ ...translation, expectedVersion: current!.version! })
          return { count: counts[0]?.available, translations: details?.translations.length,
            title: workspace?.locales.find(item => item.locale === 'pl')?.values?.title, published: result.publishedLocales,
            reverted: reverted.title, removed, deleted }
        },
      })
      await expect(host.app.api.execute(translate, {}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const editor = await host.services.accessManagement.createRole({ name: 'Notice editor', actorId: owner!.id,
        permissions: ['documents:read', 'documents:write', 'model.notice:read', 'model.notice:update', 'field.notice.title:read',
          'field.notice.title:write', 'revisions:read', 'revisions:restore', 'model.notice:delete', 'trash:write',
          'documents:delete', 'model.bulletin:read', 'model.bulletin:update', 'model.bulletin:delete',
          'model.bulletin:publish', 'model.bulletin:unpublish', 'field.bulletin.title:read', 'field.bulletin.title:write',
          'model.notice:publish', 'publication:publish', 'model.notice:unpublish', 'publication:unpublish'] })
      await host.services.accessManagement.assignRoles({ userId, roleIds: [editor.id], actorId: owner!.id })
      const translated = await host.app.api.execute(translate, {}, access)
      expect(translated).toMatchObject({ count: 2, translations: 2, title: 'Nowości', reverted: 'Nowości', removed: true, deleted: true })
      expect([...translated.published].sort()).toEqual(['en', 'pl'])
      expect((await host.services.api.findById({ ...translation, locale: 'en', stage: 'published' }))?.title).toBe('News')
      const revisions = await host.app.api.execute(history, {}, access)
      const revisionId = revisions.results[0]!.id
      const restore = Operation.mutation({
        name: 'catalog.restore', access: { permission: 'documents:read' }, input: z.object({}),
        async run({ ctx }) {
          const saved = await ctx.documents.update({ ...target, data: { title: 'Second' }, expectedVersion: notice.version! })
          return ctx.documents.restoreRevision({ ...target, revisionId, expectedVersion: saved.version! })
        },
      })
      const restored = await host.app.api.execute(restore, {}, access)
      expect(restored.title).toBe('First')
      const trash = Operation.mutation({
        name: 'catalog.trash', access: { permission: 'documents:read' }, input: z.object({}),
        run: ({ ctx }) => ctx.documents.delete({ ...target, expectedVersion: restored.version! }),
      })
      await expect(host.app.api.execute(trash, {}, access)).resolves.toBe(true)
      const receipt = (await host.services.api.listTrash({ model: 'notice' })).results[0]!
      const recover = Operation.mutation({
        name: 'catalog.recover', access: { permission: 'documents:read' }, input: z.object({}),
        run: ({ ctx }) => ctx.documents.restoreTrash({ ...target, trashedAt: receipt.trashedAt, expectedVersion: receipt.version! }),
      })
      await expect(host.app.api.execute(recover, {}, access)).resolves.toBe(true)
      expect((await host.app.api.find({ pagination: { total: true }, model: 'notice' }, access)).results[0]?.title).toBe('First')
      const inspect = Operation.mutation({
        name: 'catalog.inspectNotice', access: { permission: 'documents:read' }, input: z.object({}),
        run: async ({ ctx }) => ({
          revision: await ctx.documents.findRevision({ ...target, revisionId }),
          lifecycle: await ctx.documents.getLifecycleMetadata({ model: target.model, ids: [target.id] }),
        }),
      })
      const inspected = await host.app.api.execute(inspect, {}, access)
      expect(inspected.revision?.id).toBe(revisionId)
      expect(inspected.lifecycle).toHaveLength(1)
      const publishNotice = Operation.mutation({
        name: 'catalog.publishNotice', access: { permission: 'documents:read' }, input: z.object({}),
        run: async ({ ctx }) => {
          const draft = await ctx.documents.findById(target)
          return ctx.documents.publish({ ...target, expectedVersion: draft!.version! })
        },
      })
      const published = await host.app.api.execute(publishNotice, {}, access)
      expect(published.title).toBe('First')
      expect((await host.services.api.findById({ ...target, stage: 'published' }))?.title).toBe('First')
      const withdraw = Operation.mutation({
        name: 'catalog.withdrawNotice', access: { permission: 'documents:read' }, input: z.object({}),
        run: ({ ctx }) => ctx.documents.unpublish({ ...target, expectedVersion: published.version! }),
      })
      await expect(host.app.api.execute(withdraw, {}, access)).resolves.toBe(true)
      await host.services.accessManagement.assignRoles({ userId, roleIds: [role.id], actorId: owner!.id })
      await expect(host.app.api.execute(history, {}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.execute(publishNotice, {}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      expect(await host.services.api.findById({ ...target, stage: 'published' })).toBeNull()
      await host.app.jobs.enqueue(audit.name, { id: 'authorized' }, { actor: { type: 'user', id: userId } })
      expect(await host.app.processJobs()).toMatchObject({ completed: 1 })
      expect(ran).toEqual([created.id, 'authorized'])
      const deferred = await host.app.jobs.enqueue(audit.name, { id: 'revoked' }, { actor: { type: 'user', id: userId } })
      const mediaReader = await host.services.accessManagement.createRole({ name: 'Media reader', actorId: owner!.id,
        permissions: ['media:read', 'model.asset:read', 'field.asset.title:read'] })
      await host.services.accessManagement.assignRoles({ userId, roleIds: [mediaReader.id], actorId: owner!.id })
      expect(await host.app.processJobs()).toMatchObject({ failed: 1 })
      expect(await host.app.jobs.get(deferred.id)).toMatchObject({ status: 'failed', error: { code: 'INVALID_OPERATION' } })
      expect(ran).toEqual([created.id, 'authorized'])
      await expect(host.dispatch(() => media.stat(asset, access))).resolves.toMatchObject({ contentType: 'application/pdf' })
      await expect(host.app.media.delete(asset, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await host.services.accessManagement.assignRoles({ userId, roleIds: [], actorId: owner!.id })
      await expect(host.dispatch(() => media.stat(asset, access))).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.execute(checkCatalog, {}, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await sql`UPDATE public.session SET "expiresAt"=now()-interval '1 minute' WHERE "userId"=${userId}`
      expect((await host.dispatch(() => auth.authenticate(proof, 'example'))).status).not.toBe('ok')
      await expect(withRequest(readerRequest, () => api.find({ model }))).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(sequence[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.search({ query: 'Blue' }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      await expect(host.app.api.find({ pagination: { total: true }, model }, access)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
      const fresh = await signIn()
      mapped = new Request(baseURL, { headers: {
        cookie: fresh.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; '),
      } })
      expect((await host.dispatch(() => auth.authenticate(proof, 'example'))).status).toBe('ok')
      const [account] = await sql`SELECT version FROM public.cms_users WHERE user_id = ${userId}`
      await host.services.accessManagement.setUserStatus({
        userId, expectedVersion: Number(account!.version), status: 'inactive', actorId: owner!.id,
      })
      expect((await host.dispatch(() => auth.authenticate(proof, 'example'))).status).not.toBe('ok')
      await expect(withRequest(mapped, () => auth.user)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    } finally { await host.close() }
  })
}, 30000)

test('failed or cancelled server processing preserves the original and creates no rendition', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const models = [Model({ name: 'asset', localization: 'none', upload: true, schema: { title: text({ required: false }) } })]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const controller = new AbortController()
    const late = new AbortController()
    const storage = fakeStorage().adapter
    let cancelWrite = false
    let cancelledKey = ''
    let replaceDuringWrite = false
    let staleKey = ''
    let pauseRenditionWrite = false
    let trackInterruption = false
    let releaseRenditionWrite: (() => void) | undefined
    let renditionWriteReached: (() => void) | undefined
    let retryProcessingReached: (() => void) | undefined
    let interruptionProcessingCount = 0
    let interruptedKey = ''
    let originalKey = ''
    let changeSourceVersion = false
    let pauseProcessing = false
    let processingReached: (() => void) | undefined
    let releaseProcessing: (() => void) | undefined
    let pauseLateProcessing = false
    let lateProcessingReached: (() => void) | undefined
    let releaseLateProcessing: (() => void) | undefined
    const processingPaused = new Promise<void>(resolve => { processingReached = resolve })
    const continueProcessing = new Promise<void>(resolve => { releaseProcessing = resolve })
    const lateProcessingPaused = new Promise<void>(resolve => { lateProcessingReached = resolve })
    const continueLateProcessing = new Promise<void>(resolve => { releaseLateProcessing = resolve })
    const renditionWriteStarted = new Promise<void>(resolve => { renditionWriteReached = resolve })
    const retryProcessingStarted = new Promise<void>(resolve => { retryProcessingReached = resolve })
    let calls = 0
    const host = await createAppHost({
      models, database: { url, migrations: playgroundMigrations },
      providers: { storage: { default: { ...storage, async put(input) {
        if (!originalKey) originalKey = input.key
        const result = await storage.put(input)
        if (replaceDuringWrite) staleKey = result.key
        if (cancelWrite) { cancelledKey = result.key; late.abort() }
        if (pauseRenditionWrite) {
          pauseRenditionWrite = false
          interruptedKey = result.key
          renditionWriteReached?.()
          await new Promise<void>(resolve => { releaseRenditionWrite = resolve })
        }
        return result
      }, async stat(key) {
        const metadata = await storage.stat(key)
        if (metadata && changeSourceVersion && key === originalKey) return { ...metadata, createdAt: '2020-01-01T00:00:00Z' }
        return metadata && staleKey && key !== staleKey ? { ...metadata, createdAt: '2020-01-01T00:00:00Z' } : metadata
      } } } },
      media: { serverProcessor: {
        async process(source, _recipe, control) {
          calls++
          if (pauseProcessing) {
            pauseProcessing = false
            processingReached?.()
            await continueProcessing
          }
          if (pauseLateProcessing) {
            pauseLateProcessing = false
            lateProcessingReached?.()
            await continueLateProcessing
          }
          if (trackInterruption && ++interruptionProcessingCount === 2) {
            trackInterruption = false
            retryProcessingReached?.()
          }
          if (calls === 1) throw new Error('Processor unavailable')
          if (calls === 2) {
            expect(control?.signal).toBe(controller.signal)
            controller.abort()
          }
          return source
        },
        async captureVideoPoster() { throw new Error('Unexpected video') },
      } },
    }, { production: false })
    try {
      const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
      await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
      const options = { actor: await login(host, credentials.email, credentials.password) }
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
      const file = new File([bytes], 'pixel.png', { type: 'image/png' })
      const { document } = await host.app.media.upload({ file }, options)
      const asset = { model: 'asset', id: document.id }
      const input = { ...asset, recipe: { kind: 'image', output: { format: 'image/png' } } } as const
      await expect(host.app.media.createServerRendition(input, options)).rejects.toThrow('Processor unavailable')
      await expect(host.app.media.createServerRendition({ ...input, signal: controller.signal }, options))
        .rejects.toMatchObject({ name: 'AbortError' })
      expect(await host.app.media.renditions(asset, options)).toEqual([])
      const original = await host.app.media.get(asset, options)
      expect(Buffer.from(await new Response(original!.body).arrayBuffer())).toEqual(bytes)
      cancelWrite = true
      await expect(host.app.media.createServerRendition({ ...input, signal: late.signal }, options))
        .rejects.toMatchObject({ name: 'AbortError' })
      cancelWrite = false
      expect(cancelledKey).not.toBe('')
      expect(await storage.stat(cancelledKey)).toBeNull()
      expect(await sql`SELECT state FROM public.media_renditions`).toEqual([])
      // This processor echoes the original pixel instead of honoring the requested resize.
      for (const resize of [{ width: 2 }, { height: 2 }]) {
        await expect(host.app.media.createServerRendition({ ...asset,
          recipe: { ...input.recipe, resize: { ...resize, fit: 'contain' } } }, options))
          .rejects.toMatchObject({ code: 'INVALID_OPERATION', errorReason: 'mediaFormatInvalid' })
      }
      expect(await sql`SELECT state FROM public.media_renditions`).toEqual([])
      const render = () => host.app.media.createServerRendition(input, options)
      const [first, second] = await Promise.all([render(), render()])
      expect(first.renditionId).toBe(second.renditionId)
      expect(first.file).not.toHaveProperty('renditionKey')
      const completed = calls
      const same = await host.app.media.createServerRendition({ ...asset,
        recipe: { output: { format: 'image/png' }, kind: 'image' } }, options)
      expect(same.renditionId).toBe(first.renditionId)
      expect(calls).toBe(completed)
      expect(await host.app.media.renditions(asset, options)).toHaveLength(1)
      const rotated = { ...asset, recipe: { ...input.recipe, rotation: 1 } } as const
      replaceDuringWrite = true
      await expect(host.app.media.createServerRendition(rotated, options)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(staleKey).not.toBe('')
      expect(await storage.stat(staleKey)).toBeNull()
      expect(await host.app.media.renditions(asset, options)).toEqual([first])
      replaceDuringWrite = false
      staleKey = ''
      const different = await host.app.media.createServerRendition(rotated, options)
      expect(different.renditionId).not.toBe(first.renditionId)
      expect(await sql`SELECT state FROM public.media_renditions ORDER BY rendition_id`).toEqual([{ state: 'ready' }, { state: 'ready' }])

      // A processor that finishes after the original changes cannot publish bytes for the old version.
      pauseProcessing = true
      const lateRecipe = { ...input.recipe, rotation: 3 } as const
      const lateProcessing = host.app.media.createServerRendition({ ...asset, recipe: lateRecipe }, options)
      await processingPaused
      changeSourceVersion = true
      releaseProcessing?.()
      await expect(lateProcessing).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect((await host.app.media.renditions(asset, options)).map(entry => entry.renditionId).sort())
        .toEqual([first.renditionId, different.renditionId].sort())
      expect(await sql`SELECT state FROM public.media_renditions ORDER BY rendition_id`).toEqual([{ state: 'ready' }, { state: 'ready' }])
      changeSourceVersion = false

      // Interrupt a worker after its bytes reached storage while a same-recipe retry is already processing.
      const interruption = new AbortController()
      const interruptedRecipe = { ...input.recipe, rotation: 2 } as const
      pauseRenditionWrite = true
      trackInterruption = true
      const interrupted = host.app.media.createServerRendition({ ...asset, recipe: interruptedRecipe, signal: interruption.signal }, options)
      await renditionWriteStarted
      const retry = host.app.media.createServerRendition({ ...asset, recipe: interruptedRecipe }, options)
      await retryProcessingStarted
      interruption.abort()
      releaseRenditionWrite?.()
      await expect(interrupted).rejects.toMatchObject({ name: 'AbortError' })
      const promoted = await retry
      expect(promoted.renditionId).toBeTruthy()
      expect(interruptedKey).not.toBe('')
      expect(await storage.stat(interruptedKey)).toBeNull()
      const interruptedResults = await sql`SELECT rendition_id, state FROM public.media_renditions
        WHERE file->>'renditionKey' = (SELECT file->>'renditionKey' FROM public.media_renditions
          WHERE rendition_id = ${promoted.renditionId})`
      expect(interruptedResults).toEqual([{ rendition_id: promoted.renditionId, state: 'ready' }])

      // A late successful worker must reuse the retry's already-promoted rendition.
      pauseLateProcessing = true
      const lateCompletion = host.app.media.createServerRendition({ ...asset, recipe: lateRecipe }, options)
      await lateProcessingPaused
      const retried = await host.app.media.createServerRendition({ ...asset, recipe: lateRecipe }, options)
      releaseLateProcessing?.()
      await expect(lateCompletion).resolves.toMatchObject({ renditionId: retried.renditionId })
      const lateResults = await sql`SELECT rendition_id, state FROM public.media_renditions
        WHERE file->>'renditionKey' = (SELECT file->>'renditionKey' FROM public.media_renditions
          WHERE rendition_id = ${retried.renditionId})`
      expect(lateResults).toEqual([{ rendition_id: retried.renditionId, state: 'ready' }])
    } finally { await host.close() }
  })
}, 30_000)
