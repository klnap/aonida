import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { createDocumentId, createRuntime } from '@aonida/backend'
import { postgres } from '../src/index.js'
import { migrate } from '../src/migrations.js'
import { playgroundMigrations, withDatabase } from './support.js'

describe('PostgreSQL content releases', () => {
  test('publishes multiple localized documents atomically through the existing lifecycle and records execution history', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const ownerId = `release-owner-${randomUUID()}`
      const editorId = `release-editor-${randomUUID()}`
      await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES (${ownerId}, 'Release Owner', ${`${ownerId}@example.test`}, false)`
      await sql`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES (${editorId}, 'Release Editor', ${`${editorId}@example.test`}, false)`
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES (${ownerId}, 'first-administrator')`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${ownerId}, 'Release', 'Owner', 'active')`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${editorId}, 'Release', 'Editor', 'active')`

      const runtime = await createRuntime({ models: [{ id: 'categories', publishing: true, fields: [
        { name: 'name', type: 'text', required: true },
        { name: 'identifier', type: 'text', localized: false },
      ] }], database: postgres({ url, maxConnections: 4 }) })
      try {
        expect((await runtime.project.get()).locales.map(locale => locale.code)).toContain('pl')
        const editorRole = await runtime.accessManagement.createRole({ name: 'Release publisher', permissions: ['publication:publish', 'model.categories:publish'], actorId: ownerId })
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [editorRole.id], actorId: ownerId })
        const first = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'First', identifier: 'one' } })
        await runtime.api.createLocale({ model: 'categories', id: first.id, locale: 'pl', expectedVersion: first.version, data: { name: 'Pierwszy' } })
        const second = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Second', identifier: 'two' } })
        const [firstLifecycle, secondLifecycle] = await Promise.all([
          runtime.api.getLifecycleMetadata({ model: 'categories', ids: [first.id] }).then(result => result[0]!),
          runtime.api.getLifecycleMetadata({ model: 'categories', ids: [second.id] }).then(result => result[0]!),
        ])
        const [firstPersisted] = await sql`SELECT version FROM public.categories WHERE id = ${first.id}`
        expect(firstLifecycle.version).toBe(Number(firstPersisted.version))
        const release = await runtime.contentReleases.create({ name: 'Two category release', entries: [first, second].map(document => ({
          model: 'categories', documentId: document.id, operation: 'publish' as const, locales: document.id === first.id ? ['en', 'pl'] : ['en'], expectedVersion: document.id === first.id ? firstLifecycle.version : secondLifecycle.version, includeShared: true,
        })) }, ownerId)
        const reviewed = await runtime.contentReleases.review(release.id, release.version, ownerId)
        expect(reviewed.ready).toBe(true)
        await expect(runtime.contentReleases.create({ name: 'Conflicting intents', entries: [
          { model: 'categories', documentId: first.id, operation: 'publish', locales: ['en'], expectedVersion: firstLifecycle.version, includeShared: true },
          { model: 'categories', documentId: first.id, operation: 'unpublish', locales: ['en'], expectedVersion: firstLifecycle.version, includeShared: false },
        ] }, ownerId)).rejects.toThrow('publish and unpublish the same document locale')
        const completed = await runtime.contentReleases.publish(release.id, release.version, ownerId)
        expect(completed.status).toBe('completed')
        expect(completed.history).toHaveLength(1)
        expect(completed.history?.[0]?.status).toBe('succeeded')
        const [publishedFirst, publishedPolish, publishedSecond] = await Promise.all([
          runtime.api.findById({ model: 'categories', id: first.id, locale: 'en', stage: 'published' }),
          runtime.api.findById({ model: 'categories', id: first.id, locale: 'pl', stage: 'published' }),
          runtime.api.findById({ model: 'categories', id: second.id, locale: 'en', stage: 'published' }),
        ])
        expect(publishedFirst?.name).toBe('First')
        expect(publishedPolish?.name).toBe('Pierwszy')
        expect(publishedFirst?.identifier).toBe('one')
        expect(publishedPolish?.identifier).toBe('one')
        expect(publishedSecond?.name).toBe('Second')
        const rows = await sql`SELECT status, jsonb_array_length(history) AS history_count FROM public.cms_content_release WHERE id = ${release.id}::uuid`
        expect(rows[0]).toMatchObject({ status: 'completed', history_count: 1 })

        const third = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Third', identifier: 'three' } })
        const fourth = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Forced failure', identifier: 'four' } })
        await sql.unsafe(`CREATE FUNCTION fail_release_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = 'Forced failure' THEN RAISE EXCEPTION 'fixture publication failure'; END IF; RETURN NEW; END $$`)
        await sql.unsafe('CREATE TRIGGER fail_release_publication BEFORE INSERT OR UPDATE ON categories_locales_published FOR EACH ROW EXECUTE FUNCTION fail_release_publication()')
        const failedRelease = await runtime.contentReleases.create({ name: 'Rollback release', entries: [third, fourth].map(document => ({
          model: 'categories', documentId: document.id, operation: 'publish' as const, locales: ['en'], expectedVersion: document.version!, includeShared: true,
        })) }, ownerId)
        expect((await runtime.contentReleases.review(failedRelease.id, failedRelease.version, ownerId)).ready).toBe(true)
        await expect(runtime.contentReleases.publish(failedRelease.id, failedRelease.version, ownerId)).rejects.toThrow()
        const [publishedThird, publishedFourth] = await Promise.all([
          runtime.api.findById({ model: 'categories', id: third.id, locale: 'en', stage: 'published' }),
          runtime.api.findById({ model: 'categories', id: fourth.id, locale: 'en', stage: 'published' }),
        ])
        expect(publishedThird).toBeNull()
        expect(publishedFourth).toBeNull()
        expect(await runtime.contentReleases.get(failedRelease.id)).toMatchObject({ status: 'failed', history: [{ status: 'failed' }] })

        const scheduledDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Scheduled', identifier: 'scheduled' } })
        const scheduledRelease = await runtime.contentReleases.create({ name: 'Scheduled release', entries: [{
          model: 'categories', documentId: scheduledDocument.id, operation: 'publish', locales: ['en'], expectedVersion: scheduledDocument.version!, includeShared: true,
        }] }, ownerId)
        const queued = await runtime.contentReleases.schedule(scheduledRelease.id, scheduledRelease.version, new Date(Date.now() + 300), 'Europe/Warsaw', ownerId)
        await new Promise(resolve => setTimeout(resolve, 600))
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.contentReleases.get(queued.id)).toMatchObject({ status: 'completed', history: [{ status: 'succeeded' }] })
        expect((await runtime.api.findById({ model: 'categories', id: scheduledDocument.id, locale: 'en', stage: 'published' }))?.name).toBe('Scheduled')

        const cancellableDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Cancellable', identifier: 'cancellable' } })
        const cancellableRelease = await runtime.contentReleases.create({ name: 'Cancellable release', entries: [{
          model: 'categories', documentId: cancellableDocument.id, operation: 'publish', locales: ['en'], expectedVersion: cancellableDocument.version!, includeShared: true,
        }] }, ownerId)
        const firstSchedule = await runtime.contentReleases.schedule(cancellableRelease.id, cancellableRelease.version, new Date(Date.now() + 60_000), 'Europe/Warsaw', ownerId)
        const rescheduled = await runtime.contentReleases.reschedule(firstSchedule.id, firstSchedule.version, new Date(Date.now() + 120_000), 'Europe/Warsaw', ownerId)
        expect(rescheduled.executionId).not.toBe(firstSchedule.executionId)
        const cancelled = await runtime.contentReleases.cancel(rescheduled.id, rescheduled.version, ownerId)
        expect(cancelled.status).toBe('cancelled')

        const permissionDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Permission check', identifier: 'permission-check' } })
        const permissionRelease = await runtime.contentReleases.create({ name: 'Revoked publisher', entries: [{
          model: 'categories', documentId: permissionDocument.id, operation: 'publish', locales: ['en'], expectedVersion: permissionDocument.version!, includeShared: true,
        }] }, editorId)
        const permissionSchedule = await runtime.contentReleases.schedule(permissionRelease.id, permissionRelease.version, new Date(Date.now() + 300), 'Europe/Warsaw', editorId)
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [], actorId: ownerId })
        await new Promise(resolve => setTimeout(resolve, 600))
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.contentReleases.get(permissionSchedule.id)).toMatchObject({ status: 'failed', failure: { code: 'INVALID_OPERATION' }, history: [{ status: 'failed', error: { code: 'INVALID_OPERATION' } }] })
        expect(await runtime.api.findById({ model: 'categories', id: permissionDocument.id, locale: 'en', stage: 'published' })).toBeNull()
      } finally { await runtime.close() }
    })
  }, 180_000)
})
