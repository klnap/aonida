import { Job } from '../../modules/jobs/jobs.js'
import { z } from 'zod'
import { createAppServices } from 'aonida/internal'
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vite-plus/test'
import { createDocumentId } from '../src/models/identity.js'
import { postgres } from '../src/database/postgres/index.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { Model, text } from '../src/models/declarations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL content releases', () => {
  test('publishes multiple localized documents atomically through the existing lifecycle and records execution history', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const releaseSchema = compilePostgresSchema(compileAppSchema({ models: [
        Model({ name: 'releasePages', localization: 'none', lifecycle: { drafts: true, revisions: true }, schema: {
          name: text({ required: true }), related: { type: 'relationship', relationTo: 'releasePages' },
        } }),
        Model({ name: 'releaseTargets', localization: 'none', lifecycle: { drafts: true, revisions: true }, schema: {
          name: text({ required: true }), identifier: text({ required: true }),
        } }),
      ] }))
      const schemaPlan = await diffSchema({ url, schema: releaseSchema })
      await sql.begin(async transaction => {
        for (const statement of schemaPlan) await transaction.unsafe(statement)
        await transaction.unsafe('ALTER TABLE public.categories_locales ADD COLUMN related text')
      })
      const ownerId = `release-owner-${randomUUID()}`
      const editorId = `release-editor-${randomUUID()}`
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${ownerId}, 'Release Super Admin', ${`${ownerId}@example.test`}, false)`
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${editorId}, 'Release Editor', ${`${editorId}@example.test`}, false)`
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES (${ownerId}, 'first-administrator')`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${ownerId}, 'Release', 'Super Admin', 'active')`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${editorId}, 'Release', 'Editor', 'active')`

      let editorCanPublishEnglish = true
      const publications: string[] = []
      const control = Job({
        name: 'releaseControl.observe', input: z.string(),
        async run({ ctx, input }) {
          if (ctx.actor.type !== 'system' || ctx.actor.id) throw Error('Expected independent system work')
          return { inspected: input }
        },
      })
      const open = () => createAppServices({ modules: [{ name: 'releaseControl', jobs: [control],
        hooks: [{ model: 'categories', onPublicContentChange(event) { publications.push(event.id) } }],
      }], models: [{ id: 'releasePages', localization: 'none', lifecycle: { drafts: true, revisions: true }, fields: [
        { name: 'name', type: 'text', required: true }, { name: 'related', type: 'relationship', relationTo: 'releasePages' },
      ] }, { id: 'categories', lifecycle: { drafts: true, revisions: true },
        access: { read: ({ user, locale }) => user?.id !== 'english-reader' || locale === 'en',
          publish: ({ user, locale }) => user?.id === editorId && locale === 'en' && editorCanPublishEnglish },
        fields: [
        { name: 'name', type: 'text', required: true },
        { name: 'identifier', type: 'text', localized: false, required: true },
        { name: 'related', type: 'relationship', relationTo: 'releaseTargets', localized: true },
      ] }, { id: 'releaseTargets', localization: 'none', lifecycle: { drafts: true, revisions: true }, fields: [
        { name: 'name', type: 'text', required: true }, { name: 'identifier', type: 'text', required: true },
      ] }], database: postgres({ url, maxConnections: 4 }) })
      const runtime = await open()
      try {
        for (const reverse of [false, true]) {
          const a = await runtime.api.create({ model: 'releasePages', data: { name: `Cycle A ${reverse}` } })
          const b = await runtime.api.create({ model: 'releasePages', data: { name: `Cycle B ${reverse}` } })
          const aUpdated = await runtime.api.update({ model: 'releasePages', id: a.id, expectedVersion: a.version!, data: { related: b.id } })
          const bUpdated = await runtime.api.update({ model: 'releasePages', id: b.id, expectedVersion: b.version!, data: { related: a.id } })
          const order = reverse ? [bUpdated, aUpdated] : [aUpdated, bUpdated]
          const cycle = await runtime.contentReleases.create({ name: `Mutual release cycle ${reverse}`, entries: order.map(document => ({
            model: 'releasePages', documentId: document.id, operation: 'publish' as const, locales: [], expectedVersion: document.version!, includeShared: true,
          })) }, ownerId)
          const cycleReview = await runtime.contentReleases.review(cycle.id, cycle.version, ownerId)
          expect(cycleReview.ready).toBe(true)
          await runtime.contentReleases.publish(cycle.id, cycle.version, ownerId)
          expect((await runtime.api.findById({ model: 'releasePages', id: a.id, stage: 'published' }))?.related).toBe(b.id)
          expect((await runtime.api.findById({ model: 'releasePages', id: b.id, stage: 'published' }))?.related).toBe(a.id)
        }
        const pageA = await runtime.api.create({ model: 'releasePages', data: { name: 'Relink A' } })
        const pageB = await runtime.api.create({ model: 'releasePages', data: { name: 'Withdraw B' } })
        const pageC = await runtime.api.create({ model: 'releasePages', data: { name: 'Replacement C' } })
        const external = await runtime.api.create({ model: 'releasePages', data: { name: 'External source' } })
        const linkedA = await runtime.api.update({ model: 'releasePages', id: pageA.id, expectedVersion: pageA.version!, data: { related: pageB.id } })
        const linkedExternal = await runtime.api.update({ model: 'releasePages', id: external.id, expectedVersion: external.version!, data: { related: pageB.id } })
        const initialGraph = await runtime.contentReleases.create({ name: 'Initial linked graph', entries: [linkedA, pageB, pageC, linkedExternal].map(document => ({
          model: 'releasePages', documentId: document.id, operation: 'publish' as const, locales: [], expectedVersion: document.version!, includeShared: true,
        })) }, ownerId)
        await runtime.contentReleases.publish(initialGraph.id, initialGraph.version, ownerId)
        const aState = (await runtime.api.getLifecycleMetadata({ model: 'releasePages', ids: [pageA.id] }))[0]!
        const bState = (await runtime.api.getLifecycleMetadata({ model: 'releasePages', ids: [pageB.id] }))[0]!
        const relinkedA = await runtime.api.update({ model: 'releasePages', id: pageA.id, expectedVersion: aState.version, data: { related: pageC.id } })
        const relinkAndWithdraw = await runtime.contentReleases.create({ name: 'Relink and withdraw', entries: [
          { model: 'releasePages', documentId: pageA.id, operation: 'publish', locales: [], expectedVersion: relinkedA.version!, includeShared: true },
          { model: 'releasePages', documentId: pageB.id, operation: 'unpublish', locales: [], expectedVersion: bState.version, includeShared: true },
        ] }, ownerId)
        expect((await runtime.contentReleases.review(relinkAndWithdraw.id, relinkAndWithdraw.version, ownerId)).ready).toBe(false)
        const externalState = (await runtime.api.getLifecycleMetadata({ model: 'releasePages', ids: [external.id] }))[0]!
        const unlinkedExternal = await runtime.api.update({ model: 'releasePages', id: external.id, expectedVersion: externalState.version, data: { related: null } })
        const removeExternalEdge = await runtime.contentReleases.create({ name: 'Remove external edge', entries: [{
          model: 'releasePages', documentId: external.id, operation: 'publish', locales: [], expectedVersion: unlinkedExternal.version!, includeShared: true,
        }] }, ownerId)
        await runtime.contentReleases.publish(removeExternalEdge.id, removeExternalEdge.version, ownerId)
        expect((await runtime.contentReleases.review(relinkAndWithdraw.id, relinkAndWithdraw.version, ownerId)).ready).toBe(true)
        await runtime.contentReleases.publish(relinkAndWithdraw.id, relinkAndWithdraw.version, ownerId)
        expect((await runtime.api.findById({ model: 'releasePages', id: pageA.id, stage: 'published' }))?.related).toBe(pageC.id)
        expect(await runtime.api.findById({ model: 'releasePages', id: pageB.id, stage: 'published' })).toBeNull()
        expect((await runtime.project.get()).locales.map(locale => locale.code)).toContain('pl')
        const editorRole = await runtime.accessManagement.createRole({ name: 'Release publisher', permissions: ['publication:publish', 'publication:schedule', 'publication:schedule-manage', 'model.categories:publish'], actorId: ownerId })
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [editorRole.id], actorId: ownerId })
        const first = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'First', identifier: 'one' } })
        if (first.version === undefined) throw new Error('Expected a version for the first publishing document.')
        await runtime.api.createLocale({ model: 'categories', id: first.id, locale: 'pl', expectedVersion: first.version, data: { name: 'Pierwszy' } })
        const workspace = await runtime.api.getLocalization({ model: 'categories', id: first.id,
          context: { actor: { type: 'user', id: 'english-reader' } } })
        expect(workspace?.locales.map(item => item.locale)).toEqual(['en'])
        expect(workspace?.locales[0]?.values?.name).toBe('First')
        const second = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Second', identifier: 'two' } })
        const [firstLifecycle, secondLifecycle] = await Promise.all([
          runtime.api.getLifecycleMetadata({ model: 'categories', ids: [first.id] }).then(result => result[0]!),
          runtime.api.getLifecycleMetadata({ model: 'categories', ids: [second.id] }).then(result => result[0]!),
        ])
        const [firstPersisted] = await sql`SELECT version FROM public.categories WHERE id = ${first.id}`
        if (!firstPersisted) throw new Error("Expected the first category to be persisted.")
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
        const evidence = (await runtime.contentReleases.get(release.id))?.history?.[0]?.scopes
        expect(evidence).toHaveLength(5)
        expect(evidence).toContainEqual({ model: 'categories', documentId: first.id, scope: 'locale', locale: 'pl',
          before: null, after: expect.stringMatching(/^[a-f0-9]{64}$/) })
        expect(JSON.stringify(evidence)).not.toContain('Pierwszy')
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

        const campaign = await runtime.contentReleases.create({ name: 'Independent campaign', entries: [] }, ownerId)
        const campaignA = await runtime.contentReleases.campaign(campaign.id, { action: 'add', expectedVersion: campaign.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'en', from: { kind: 'published' } }, ownerId)
        expect(campaignA.member?.snapshot.values.name).toBe('First')
        expect((await runtime.contentReleases.get(campaign.id))?.entries).toEqual([])
        expect(JSON.stringify(await runtime.contentReleases.get(campaign.id))).not.toContain('First')
        const campaignDraft = (await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [first.id] }))[0]!
        await runtime.api.update({ model: 'categories', id: first.id, locale: 'en', expectedVersion: campaignDraft.version,
          data: { name: 'Ordinary draft edit' } })
        expect((await runtime.contentReleases.campaign(campaign.id, { action: 'read', memberId: campaignA.member!.id }, ownerId)).baseChanged).toBe(false)
        const saves = await Promise.allSettled([
          runtime.contentReleases.campaign(campaign.id, { action: 'patch', memberId: campaignA.member!.id,
            expectedMemberVersion: campaignA.member!.version, patch: { name: 'Campaign winner' } }, ownerId),
          runtime.contentReleases.campaign(campaign.id, { action: 'patch', memberId: campaignA.member!.id,
            expectedMemberVersion: campaignA.member!.version, patch: { name: 'Stale campaign edit' } }, ownerId),
        ])
        expect(saves.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        expect(saves.filter(result => result.status === 'rejected')).toHaveLength(1)
        const campaignVersion = (saves.find(result => result.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof runtime.contentReleases.campaign>>>).value.releaseVersion
        const campaignB = await runtime.contentReleases.campaign(campaign.id, { action: 'add', expectedVersion: campaignVersion,
          model: 'categories', documentId: second.id, scope: 'locale', locale: 'en', from: { kind: 'published' } }, ownerId)
        expect(campaignB.member?.snapshot.values.name).toBe('Second')
        const heads = (releaseVersion: number) => runtime.api.transaction(async (_api, db) => {
          const store = db.contentReleases?.campaign
          if (!store?.readHeads) throw new Error('Expected campaign head resolution.')
          return store.readHeads(campaign.id, releaseVersion)
        })
        expect(await heads(campaignVersion)).toBeNull()
        const currentHeads = await heads(campaignB.releaseVersion)
        expect(currentHeads).toHaveLength(2)
        expect(currentHeads).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: campaignA.member!.id, version: 2 }),
          expect.objectContaining({ id: campaignB.member!.id, version: 1 }),
        ]))
        const checkpoints = await runtime.contentReleases.campaign(campaign.id, { action: 'history', memberId: campaignA.member!.id }, ownerId)
        expect(checkpoints.history?.map(item => item.version)).toEqual([2, 1])
        await runtime.contentReleases.campaign(campaign.id, { action: 'discard', memberId: campaignB.member!.id,
          expectedMemberVersion: campaignB.member!.version, expectedVersion: campaignB.releaseVersion }, ownerId)
        expect(await runtime.api.findById({ model: 'categories', id: first.id, locale: 'en', stage: 'published' })).toMatchObject({ name: 'First' })
        expect(await runtime.api.findById({ model: 'categories', id: first.id, locale: 'en' })).toMatchObject({ name: 'Ordinary draft edit' })
        expect((await runtime.contentReleases.review(campaign.id, (await runtime.contentReleases.get(campaign.id))!.version, ownerId)).ready).toBe(true)
        const reviewedVersion = (await runtime.contentReleases.get(campaign.id))!.version
        expect(await heads(campaignB.releaseVersion)).toBeNull()
        expect(await heads(reviewedVersion)).toEqual([expect.objectContaining({ id: campaignA.member!.id, version: 2 })])
        await expect(runtime.contentReleases.publish(campaign.id, campaignB.releaseVersion, ownerId)).rejects.toThrow()
        await expect(runtime.contentReleases.schedule(campaign.id, campaignB.releaseVersion, new Date(Date.now() + 60_000), 'UTC', ownerId)).rejects.toThrow()

        const campaignRace = await runtime.contentReleases.create({ name: 'Concurrent schedule and edit', entries: [] }, ownerId)
        const contender = await runtime.contentReleases.campaign(campaignRace.id, { action: 'add', expectedVersion: campaignRace.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'en' }, ownerId)
        const [save, seal] = await Promise.allSettled([
          runtime.contentReleases.campaign(campaignRace.id, { action: 'patch', memberId: contender.member!.id,
            expectedMemberVersion: 1, patch: { name: 'Still private' } }, ownerId),
          runtime.contentReleases.schedule(campaignRace.id, contender.releaseVersion, new Date(Date.now() + 600_000), 'UTC', ownerId),
        ])
        expect([save.status, seal.status].sort()).toEqual(['fulfilled', 'rejected'])
        expect(await runtime.contentReleases.get(campaignRace.id)).toMatchObject({
          status: seal.status === 'fulfilled' ? 'scheduled' : 'draft', version: contender.releaseVersion + 1,
        })
        if (seal.status === 'fulfilled') await runtime.contentReleases.cancel(campaignRace.id, seal.value.version, ownerId)
        await expect(runtime.contentReleases.campaign(completed.id, { action: 'add', expectedVersion: completed.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'en' }, ownerId))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        expect(await runtime.contentReleases.get(completed.id)).toMatchObject({ status: 'completed', version: completed.version })

        const privateContent = await runtime.contentReleases.create({ name: 'Release-only page and target', entries: [] }, ownerId)
        const privatePageShared = await runtime.contentReleases.campaign(privateContent.id, { action: 'add', expectedVersion: privateContent.version,
          model: 'categories', scope: 'shared', from: { kind: 'new' } }, ownerId)
        const privatePageIdentity = await runtime.contentReleases.campaign(privateContent.id, { action: 'patch', memberId: privatePageShared.member!.id,
          expectedMemberVersion: privatePageShared.member!.version, patch: { identifier: 'private-page' } }, ownerId)
        const privatePage = await runtime.contentReleases.campaign(privateContent.id, { action: 'add', expectedVersion: privatePageIdentity.releaseVersion,
          model: 'categories', documentId: privatePageShared.member!.documentId, scope: 'locale', locale: 'en', from: { kind: 'new' } }, ownerId)
        const privateTarget = await runtime.contentReleases.campaign(privateContent.id, { action: 'add', expectedVersion: privatePage.releaseVersion,
          model: 'releaseTargets', scope: 'document', from: { kind: 'new' } }, ownerId)
        await runtime.contentReleases.campaign(privateContent.id, { action: 'patch', memberId: privateTarget.member!.id,
          expectedMemberVersion: privateTarget.member!.version, patch: { name: 'Private target', identifier: 'private-target' } }, ownerId)
        const privatePageEdit = await runtime.contentReleases.campaign(privateContent.id, { action: 'patch', memberId: privatePage.member!.id,
          expectedMemberVersion: privatePage.member!.version, patch: { name: 'Private page', related: privateTarget.member!.documentId } }, ownerId)
        expect(privatePageEdit.member?.snapshot.references).toContainEqual(expect.objectContaining({ model: 'releaseTargets', id: privateTarget.member!.documentId }))
        expect(await runtime.api.findById({ model: 'categories', id: privatePage.member!.documentId, locale: 'en' })).toBeNull()
        expect(await runtime.api.findById({ model: 'releaseTargets', id: privateTarget.member!.documentId })).toBeNull()

        await expect(runtime.api.create({ model: 'releaseTargets', id: privateTarget.member!.documentId,
          data: { name: 'Ordinary collision', identifier: 'ordinary-collision' } })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        const targetRead = { action: 'read', memberId: privateTarget.member!.id } as const
        await expect(runtime.contentReleases.campaign(privateContent.id, targetRead, editorId))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const authorGrants = ['documents:read', 'documents:write', 'model.releasetargets:read', 'model.releasetargets:create',
          'field.releasetargets.name:read', 'field.releasetargets.name:write', 'field.releasetargets.identifier:read']
        const limited = await runtime.accessManagement.createRole({ name: 'Restricted campaign author', permissions: authorGrants, actorId: ownerId })
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [limited.id], actorId: ownerId })
        await expect(runtime.contentReleases.campaign(privateContent.id, targetRead, editorId))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const author = await runtime.accessManagement.createRole({ name: 'Campaign author',
          permissions: [...authorGrants, 'field.releasetargets.identifier:write'], actorId: ownerId })
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [author.id], actorId: ownerId })
        const targetHead = await runtime.contentReleases.campaign(privateContent.id, targetRead, editorId)
        const edits = await Promise.all([
          runtime.contentReleases.campaign(privateContent.id, { action: 'patch', memberId: privateTarget.member!.id,
            expectedMemberVersion: targetHead.member!.version, patch: { name: 'Team edit' } }, editorId),
          runtime.contentReleases.campaign(privateContent.id, { action: 'patch', memberId: privatePageShared.member!.id,
            expectedMemberVersion: privatePageIdentity.member!.version, patch: { identifier: 'other-private-page' } }, ownerId),
        ])
        expect(edits.map(edit => edit.releaseVersion).sort((a, b) => a - b)).toEqual([targetHead.releaseVersion + 1, targetHead.releaseVersion + 2])
        expect((await runtime.contentReleases.campaign(privateContent.id, targetRead, ownerId)).member?.snapshot.values.name).toBe('Team edit')
        await expect(runtime.contentReleases.publish(privateContent.id, targetHead.releaseVersion + 2, editorId)).rejects.toThrow()
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [editorRole.id], actorId: ownerId })
        await expect(runtime.contentReleases.campaign(privateContent.id, targetRead, editorId))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })

        const privateCopy = await runtime.contentReleases.create({ name: 'Private page copy', entries: [] }, ownerId)
        const privateMember = await runtime.contentReleases.campaign(privateCopy.id, { action: 'add', expectedVersion: privateCopy.version,
          model: 'categories', scope: 'locale', locale: 'en', from: { kind: 'checkpoint', releaseId: privateContent.id,
            memberId: privatePage.member!.id, version: privatePageEdit.member!.version } }, ownerId)
        const editedCopy = await runtime.contentReleases.campaign(privateCopy.id, { action: 'patch', memberId: privateMember.member!.id,
          expectedMemberVersion: privateMember.member!.version, patch: { name: 'Independent private copy' } }, ownerId)
        expect(editedCopy.member?.snapshot.values.name).toBe('Independent private copy')
        expect((await runtime.contentReleases.campaign(privateContent.id, { action: 'read', memberId: privatePage.member!.id }, ownerId))
          .member?.snapshot.values.name).toBe('Private page')
        expect(await runtime.api.findById({ model: 'categories', id: privatePage.member!.documentId, locale: 'en' })).toBeNull()

        const linked = await runtime.api.create({ model: 'releaseTargets', data: { name: 'Temporary', identifier: 'temporary' } })
        const linkedEdit = await runtime.contentReleases.campaign(privateCopy.id, { action: 'patch', memberId: privateMember.member!.id,
          expectedMemberVersion: editedCopy.member!.version, patch: { related: linked.id } }, ownerId)
        await runtime.api.delete({ model: 'releaseTargets', id: linked.id, expectedVersion: linked.version! })
        const linkedImpact = () => runtime.api.previewImpact({ model: 'releaseTargets', id: linked.id, operation: 'purge' })
        expect((await linkedImpact()).issues).toContainEqual(expect.objectContaining({ reason: 'ACTIVE_RELEASE_REFERENCE' }))
        await runtime.contentReleases.campaign(privateCopy.id, { action: 'discard', memberId: privateMember.member!.id,
          expectedMemberVersion: linkedEdit.member!.version, expectedVersion: linkedEdit.releaseVersion }, ownerId)
        expect((await linkedImpact()).status).toBe('ready')

        const mutual = await runtime.contentReleases.create({ name: 'Reserved circular references', entries: [] }, ownerId)
        const reserve = (expectedVersion: number) => runtime.contentReleases.campaign(mutual.id, {
          action: 'add', expectedVersion, model: 'releasePages', scope: 'document', from: { kind: 'new' },
        }, ownerId)
        const left = await reserve(mutual.version)
        const right = await reserve(left.releaseVersion)
        const attach = (source: typeof left, target: typeof left, name: string) => runtime.contentReleases.campaign(mutual.id, {
          action: 'patch', memberId: source.member!.id, expectedMemberVersion: source.member!.version,
          patch: { name, related: target.member!.documentId },
        }, ownerId)
        await attach(left, right, 'Left')
        const paired = await attach(right, left, 'Right')
        await runtime.contentReleases.publish(mutual.id, paired.releaseVersion, ownerId)
        for (const [source, target] of [[left, right], [right, left]] as const) {
          expect(await runtime.api.findById({ model: 'releasePages', id: source.member!.documentId, stage: 'published' }))
            .toMatchObject({ related: target.member!.documentId })
        }

        const privateVersion = targetHead.releaseVersion + 2
        expect((await runtime.contentReleases.review(privateContent.id, privateVersion, ownerId)).ready).toBe(true)
        await runtime.contentReleases.publish(privateContent.id, privateVersion, ownerId)
        expect(await runtime.api.findById({ model: 'categories', id: privatePage.member!.documentId, locale: 'en', stage: 'published' }))
          .toMatchObject({ name: 'Private page', identifier: 'other-private-page', related: privateTarget.member!.documentId })
        expect(await runtime.api.findById({ model: 'releaseTargets', id: privateTarget.member!.documentId, stage: 'published' }))
          .toMatchObject({ name: 'Team edit' })

        const ordinaryState = async () => ({
          draft: await runtime.api.findById({ model: 'categories', id: first.id, locale: 'pl', stage: 'draft' }),
          live: await runtime.api.findById({ model: 'categories', id: first.id, locale: 'pl', stage: 'published' }),
          results: await runtime.api.find({ model: 'categories', locale: 'pl', pagination: { total: true } }),
          revisions: await runtime.api.findRevisions({ model: 'categories', id: first.id, locale: 'pl' }),
          references: await sql`SELECT source_id, target_id, stage, scope, locale, path FROM public.content_reference_index
            WHERE source_id = ${first.id} OR target_id = ${first.id} ORDER BY source_id, target_id, stage, scope, locale, path`,
          effects: await sql`SELECT (SELECT count(*) FROM cms_job_execution) AS jobs,
            (SELECT count(*) FROM content_outbox_event) AS events,
            (SELECT count(*) FROM content_outbox_delivery) AS deliveries`,
          publications: [...publications],
        })
        const beforeCampaigns = await ordinaryState()
        const plA = await runtime.contentReleases.create({ name: 'PL campaign A', entries: [] }, ownerId)
        const plAMember = await runtime.contentReleases.campaign(plA.id, { action: 'add', expectedVersion: plA.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'pl' }, ownerId)
        const plAEdit = await runtime.contentReleases.campaign(plA.id, { action: 'patch', memberId: plAMember.member!.id,
          expectedMemberVersion: plAMember.member!.version, patch: { name: 'Kampania A' } }, ownerId)
        const copiedRelease = await runtime.contentReleases.create({ name: 'Copied PL version', entries: [] }, ownerId)
        const copiedMember = await runtime.contentReleases.campaign(copiedRelease.id, { action: 'add', expectedVersion: copiedRelease.version,
          model: 'categories', scope: 'locale', locale: 'pl', from: { kind: 'checkpoint', releaseId: plA.id,
            memberId: plAMember.member!.id, version: plAEdit.member!.version } }, ownerId)
        await runtime.contentReleases.campaign(copiedRelease.id, { action: 'patch', memberId: copiedMember.member!.id,
          expectedMemberVersion: copiedMember.member!.version, patch: { name: 'Independent copied PL' } }, ownerId)
        expect((await runtime.contentReleases.campaign(plA.id, { action: 'read', memberId: plAMember.member!.id }, ownerId)).member?.snapshot.values.name).toBe('Kampania A')
        const plB = await runtime.contentReleases.create({ name: 'PL campaign B', entries: [] }, ownerId)
        const plBMember = await runtime.contentReleases.campaign(plB.id, { action: 'add', expectedVersion: plB.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'pl' }, ownerId)
        const plBEdit = await runtime.contentReleases.campaign(plB.id, { action: 'patch', memberId: plBMember.member!.id,
          expectedMemberVersion: plBMember.member!.version, patch: { name: 'Kampania B' } }, ownerId)
        const backup = await runtime.contentReleases.create({ name: 'Independent backup', entries: [] }, ownerId)
        const backupMember = await runtime.contentReleases.campaign(backup.id, { action: 'add', expectedVersion: backup.version,
          model: 'categories', scope: 'locale', locale: 'pl', from: { kind: 'checkpoint', releaseId: plB.id,
            memberId: plBMember.member!.id, version: plBEdit.member!.version } }, ownerId)
        const campaignPeer = await open()
        try {
          expect((await campaignPeer.contentReleases.campaign(plA.id, { action: 'read', memberId: plAMember.member!.id }, ownerId)).member?.snapshot.values.name).toBe('Kampania A')
          expect((await campaignPeer.contentReleases.campaign(plB.id, { action: 'read', memberId: plBMember.member!.id }, ownerId)).member?.snapshot.values.name).toBe('Kampania B')
        } finally { await campaignPeer.close() }
        await runtime.contentReleases.campaign(plB.id, { action: 'discard', memberId: plBMember.member!.id,
          expectedMemberVersion: plBEdit.member!.version, expectedVersion: plBEdit.releaseVersion }, ownerId)
        expect((await runtime.contentReleases.campaign(plA.id, { action: 'read', memberId: plAMember.member!.id }, ownerId)).member?.snapshot.values.name).toBe('Kampania A')
        expect((await runtime.api.findById({ model: 'categories', id: first.id, locale: 'pl', stage: 'published' }))?.name).toBe('Pierwszy')
        expect((await runtime.api.findById({ model: 'categories', id: first.id, locale: 'en', stage: 'published' }))?.name).toBe('First')

        expect(await ordinaryState()).toEqual(beforeCampaigns)
        const restored = await runtime.contentReleases.campaign(backup.id, { action: 'patch', memberId: backupMember.member!.id,
          expectedMemberVersion: backupMember.member!.version, patch: { name: 'Independent after discard' } }, ownerId)
        expect(restored.member?.snapshot.values.name).toBe('Independent after discard')
        const retained = await runtime.contentReleases.campaign(plB.id, { action: 'read', memberId: plBMember.member!.id,
          version: plBEdit.member!.version }, ownerId)
        expect(retained.member?.snapshot.values.name).toBe('Kampania B')
        await expect(runtime.contentReleases.campaign(plB.id, { action: 'read', memberId: plBMember.member!.id }, ownerId))
          .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const [toPublish] = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [first.id] })
        await runtime.api.publish({ model: 'categories', id: first.id, locale: 'en', expectedVersion: toPublish!.version,
          context: await runtime.accessManagement.operationContext(ownerId, 'campaign-base-change') })
        const changedBase = await runtime.contentReleases.campaign(campaign.id, { action: 'read', memberId: campaignA.member!.id }, ownerId)
        expect(changedBase.baseChanged).toBe(true)
        expect((await runtime.contentReleases.campaign(plA.id, { action: 'read', memberId: plAMember.member!.id }, ownerId)).baseChanged).toBe(false)

        const independentRelease = await runtime.contentReleases.create({ name: 'Promote only campaign PL', entries: [] }, ownerId)
        const member = await runtime.contentReleases.campaign(independentRelease.id, { action: 'add', expectedVersion: independentRelease.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'pl', from: { kind: 'published' } }, ownerId)
        const change = await runtime.contentReleases.campaign(independentRelease.id, { action: 'patch', memberId: member.member!.id,
          expectedMemberVersion: member.member!.version, patch: { name: 'Promoted PL' } }, ownerId)
        const [beforeDraft] = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [first.id] })
        await runtime.api.update({ model: 'categories', id: first.id, locale: 'pl', expectedVersion: beforeDraft!.version, data: { name: 'Pending PL' } })
        expect((await runtime.contentReleases.review(independentRelease.id, change.releaseVersion, ownerId)).ready).toBe(true)
        await runtime.contentReleases.publish(independentRelease.id, change.releaseVersion, ownerId)
        const fresh = await open()
        try {
          const key = { model: 'categories', id: first.id, locale: 'pl' }
          expect(await fresh.api.findById({ ...key, stage: 'published' })).toMatchObject({ name: 'Promoted PL' })
          expect(await fresh.api.findById(key)).toMatchObject({ name: 'Pending PL' })
          expect(await fresh.api.findById({ ...key, locale: 'en', stage: 'published' })).toMatchObject({ name: 'Ordinary draft edit' })
          expect(await fresh.contentReleases.campaign(plA.id, { action: 'read', memberId: plAMember.member!.id }, ownerId))
            .toMatchObject({ baseChanged: true, member: { snapshot: { values: { name: 'Kampania A' } } } })
          expect((await fresh.contentReleases.review(plA.id, plAEdit.releaseVersion, ownerId)).ready).toBe(false)
        } finally { await fresh.close() }

        const dependent = await runtime.contentReleases.create({ name: 'Depends on shared fields', entries: [] }, ownerId)
        const dependentLocale = await runtime.contentReleases.campaign(dependent.id, { action: 'add', expectedVersion: dependent.version,
          model: 'categories', documentId: first.id, scope: 'locale', locale: 'pl', from: { kind: 'published' } }, ownerId)
        expect((await runtime.contentReleases.review(dependent.id, dependentLocale.releaseVersion, ownerId)).ready).toBe(true)
        for (const withLocale of [false, true]) {
          const sharedRelease = await runtime.contentReleases.create({ name: 'Shared campaign', entries: [] }, ownerId)
          const shared = await runtime.contentReleases.campaign(sharedRelease.id, { action: 'add', expectedVersion: sharedRelease.version,
            model: 'categories', documentId: first.id, scope: 'shared' }, ownerId)
          const identifier = 'shared-campaign-' + withLocale
          let selection = await runtime.contentReleases.campaign(sharedRelease.id, { action: 'patch', memberId: shared.member!.id,
            expectedMemberVersion: 1, patch: { identifier } }, ownerId)
          if (withLocale) {
            const en = await runtime.contentReleases.campaign(sharedRelease.id, { action: 'add', expectedVersion: selection.releaseVersion,
              model: 'categories', documentId: first.id, scope: 'locale', locale: 'en' }, ownerId)
            selection = await runtime.contentReleases.campaign(sharedRelease.id, { action: 'patch', memberId: en.member!.id,
              expectedMemberVersion: 1, patch: { name: 'Campaign EN' } }, ownerId)
          }
          await runtime.contentReleases.publish(sharedRelease.id, selection.releaseVersion, ownerId)
          expect(await runtime.contentReleases.campaign(dependent.id, { action: 'read', memberId: dependentLocale.member!.id }, ownerId))
            .toMatchObject({ baseChanged: true })
          expect((await runtime.contentReleases.review(dependent.id, dependentLocale.releaseVersion, ownerId)).ready).toBe(false)
          const key = { model: 'categories', id: first.id }
          expect(await runtime.api.findById({ ...key, locale: 'en', stage: 'published' }))
            .toMatchObject({ name: withLocale ? 'Campaign EN' : 'Ordinary draft edit', identifier })
          expect(await runtime.api.findById({ ...key, locale: 'pl', stage: 'published' })).toMatchObject({ name: 'Promoted PL', identifier })
          expect(await runtime.api.findById({ ...key, locale: 'pl' })).toMatchObject({ name: 'Pending PL' })
        }

        const revisionBound = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Selected historical title', identifier: 'revision-bound' } })
        const historical = (await runtime.api.findRevisions({ model: 'categories', id: revisionBound.id, locale: 'en', includeSummaries: true })).results.find(item => item.operation === 'create')!
        const changed = await runtime.api.update({ model: 'categories', id: revisionBound.id, locale: 'en', expectedVersion: revisionBound.version!, data: { name: 'Newer working title' } })
        const selectedRevisionRelease = await runtime.contentReleases.create({ name: 'Explicit revision release', entries: [{
          model: 'categories', documentId: revisionBound.id, operation: 'publish', locales: ['en'], expectedVersion: changed.version!, includeShared: true, revisionIds: [historical.id],
        }] }, ownerId)
        expect((await runtime.contentReleases.review(selectedRevisionRelease.id, selectedRevisionRelease.version, ownerId)).ready).toBe(true)
        await runtime.contentReleases.publish(selectedRevisionRelease.id, selectedRevisionRelease.version, ownerId)
        expect((await runtime.api.findById({ model: 'categories', id: revisionBound.id, locale: 'en', stage: 'published' }))?.name).toBe('Selected historical title')
        expect((await runtime.api.findById({ model: 'categories', id: revisionBound.id, locale: 'en' }))?.name).toBe('Selected historical title')

        const staleBound = await runtime.api.create({ model: 'categories', locale: 'en', data: {
          name: 'Initial live title', identifier: 'stale-release-isolation',
        } })
        const initialRevision = (await runtime.api.findRevisions({ model: 'categories', id: staleBound.id, locale: 'en', includeSummaries: true }))
          .results.find(item => item.operation === 'create')!
        const initialRelease = await runtime.contentReleases.create({ name: 'Publish initial live title', entries: [{
          model: 'categories', documentId: staleBound.id, operation: 'publish', locales: ['en'],
          expectedVersion: staleBound.version!, includeShared: true,
        }] }, ownerId)
        await runtime.contentReleases.publish(initialRelease.id, initialRelease.version, ownerId)
        const liveState = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [staleBound.id] }).then(result => result[0]!)
        const pinnedDraft = await runtime.api.update({ model: 'categories', id: staleBound.id, locale: 'en',
          expectedVersion: liveState.version, data: { name: 'Draft before review' },
        })
        const staleRelease = await runtime.contentReleases.create({ name: 'Reviewed historical selection', entries: [{
          model: 'categories', documentId: staleBound.id, operation: 'publish', locales: ['en'],
          expectedVersion: pinnedDraft.version!, includeShared: true, revisionIds: [initialRevision.id],
        }] }, ownerId)
        expect((await runtime.contentReleases.review(staleRelease.id, staleRelease.version, ownerId)).ready).toBe(true)
        await runtime.api.update({ model: 'categories', id: staleBound.id, locale: 'en',
          expectedVersion: pinnedDraft.version!, data: { name: 'Ordinary edit after review' },
        })
        await expect(runtime.contentReleases.publish(staleRelease.id, staleRelease.version, ownerId)).rejects.toThrow()
        expect((await runtime.api.findById({ model: 'categories', id: staleBound.id, locale: 'en', stage: 'published' }))?.name)
          .toBe('Initial live title')
        expect((await runtime.api.findById({ model: 'categories', id: staleBound.id, locale: 'en' }))?.name)
          .toBe('Ordinary edit after review')

        const validTarget = await runtime.api.create({ model: 'releaseTargets', data: { name: 'Published relation target', identifier: 'published-relation-target' } })
        const targetRelease = await runtime.contentReleases.create({ name: 'Publish relation target', entries: [{
          model: 'releaseTargets', documentId: validTarget.id, operation: 'publish', locales: [], expectedVersion: validTarget.version!, includeShared: true,
        }] }, ownerId)
        await runtime.contentReleases.publish(targetRelease.id, targetRelease.version, ownerId)
        const workingTarget = await runtime.api.create({ model: 'releaseTargets', data: { name: 'Draft relation target', identifier: 'draft-relation-target' } })
        const relationshipSource = await runtime.api.create({ model: 'categories', locale: 'en', data: {
          name: 'Historical relationship source', identifier: 'relationship-source', related: validTarget.id,
        } })
        const relationshipRevision = (await runtime.api.findRevisions({ model: 'categories', id: relationshipSource.id, locale: 'en', includeSummaries: true })).results.find(item => item.operation === 'create')!
        const changedRelationship = await runtime.api.update({ model: 'categories', id: relationshipSource.id, locale: 'en', expectedVersion: relationshipSource.version!, data: {
          related: workingTarget.id,
        } })
        const relationshipRelease = await runtime.contentReleases.create({ name: 'Selected valid relationship', entries: [{
          model: 'categories', documentId: relationshipSource.id, operation: 'publish', locales: ['en'], expectedVersion: changedRelationship.version!, includeShared: true,
          revisionIds: [relationshipRevision.id],
        }] }, ownerId)
        expect((await runtime.contentReleases.review(relationshipRelease.id, relationshipRelease.version, ownerId)).ready).toBe(true)
        const targetState = await runtime.api.getLifecycleMetadata({ model: 'releaseTargets', ids: [validTarget.id] }).then(result => result[0]!)
        const unpublishTarget = await runtime.contentReleases.create({ name: 'Unpublish relation target', entries: [{
          model: 'releaseTargets', documentId: validTarget.id, operation: 'unpublish', locales: [], expectedVersion: targetState.version, includeShared: true,
        }] }, ownerId)
        await runtime.contentReleases.publish(unpublishTarget.id, unpublishTarget.version, ownerId)
        const invalidRelationshipReview = await runtime.contentReleases.review(relationshipRelease.id, relationshipRelease.version, ownerId)
        expect(invalidRelationshipReview.ready).toBe(false)
        expect(invalidRelationshipReview.findings).toContainEqual(expect.objectContaining({ code: 'REFERENCE_UNAVAILABLE', severity: 'blocking' }))

        const invalidWorking = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Selected valid source', identifier: 'invalid-working-source' } })
        const validSource = (await runtime.api.findRevisions({ model: 'categories', id: invalidWorking.id, locale: 'en', includeSummaries: true })).results.find(item => item.operation === 'create')!
        await sql`UPDATE categories_locales SET name = '' WHERE parent_id = ${invalidWorking.id} AND locale = 'en'`
        const validSourceRelease = await runtime.contentReleases.create({ name: 'Validate selected source', entries: [{
          model: 'categories', documentId: invalidWorking.id, operation: 'publish', locales: ['en'], expectedVersion: invalidWorking.version!, includeShared: true, revisionIds: [validSource.id],
        }] }, ownerId)
        expect((await runtime.contentReleases.review(validSourceRelease.id, validSourceRelease.version, ownerId)).ready).toBe(true)
        await runtime.contentReleases.publish(validSourceRelease.id, validSourceRelease.version, ownerId)
        expect((await runtime.api.findById({ model: 'categories', id: invalidWorking.id, locale: 'en', stage: 'published' }))?.name).toBe('Selected valid source')

        const invalidHistorical = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Working source', identifier: 'invalid-historical-source' } })
        const invalidRevision = (await runtime.api.findRevisions({ model: 'categories', id: invalidHistorical.id, locale: 'en', includeSummaries: true })).results.find(item => item.operation === 'create')!
        await sql`UPDATE categories_revisions SET snapshot = jsonb_set(snapshot, '{name}', '""'::jsonb) WHERE id = ${invalidRevision.id} AND document_id = ${invalidHistorical.id}`
        const invalidSourceRelease = await runtime.contentReleases.create({ name: 'Reject invalid selected source', entries: [{
          model: 'categories', documentId: invalidHistorical.id, operation: 'publish', locales: ['en'], expectedVersion: invalidHistorical.version!, includeShared: true, revisionIds: [invalidRevision.id],
        }] }, ownerId)
        const invalidSourceReview = await runtime.contentReleases.review(invalidSourceRelease.id, invalidSourceRelease.version, ownerId)
        expect(invalidSourceReview.ready).toBe(false)
        expect(invalidSourceReview.issues.join(' ').toLowerCase()).toContain('required text cannot be blank')
        expect(invalidSourceReview.findings).toContainEqual(expect.objectContaining({ model: 'categories', documentId: invalidHistorical.id,
          scope: 'localized', locale: 'en', field: 'name', code: 'REQUIRED_FIELD', severity: 'blocking' }))
        const missingRevisionRelease = await runtime.contentReleases.create({ name: 'Missing retained revision', entries: [{
          model: 'categories', documentId: invalidHistorical.id, operation: 'publish', locales: ['en'], expectedVersion: invalidHistorical.version!, includeShared: true,
          revisionIds: [invalidRevision.id],
        }] }, ownerId)
        await sql`DELETE FROM categories_revisions WHERE id = ${invalidRevision.id} AND document_id = ${invalidHistorical.id}`
        const missingRevisionReview = await runtime.contentReleases.review(missingRevisionRelease.id, missingRevisionRelease.version, ownerId)
        expect(missingRevisionReview.ready).toBe(false)
        expect(missingRevisionReview.findings).toContainEqual(expect.objectContaining({ code: 'INVALID_REVISION', severity: 'blocking' }))

        for (const reverse of [false, true]) for (const sharedFirst of [true, false]) {
          const english = await runtime.api.create({ model: 'categories', locale: 'en', data: {
            name: 'English historical source', identifier: `english-shared-source-${reverse}-${sharedFirst}`,
          } })
          const englishRevision = (await runtime.api.findRevisions({ model: 'categories', id: english.id, locale: 'en', includeSummaries: true })).results.find(item => item.operation === 'create')!
          const changedShared = await runtime.api.update({ model: 'categories', id: english.id, locale: 'en', expectedVersion: english.version!, data: { identifier: `polish-shared-source-${reverse}-${sharedFirst}` } })
          await runtime.api.createLocale({ model: 'categories', id: english.id, locale: 'pl', expectedVersion: changedShared.version!, data: { name: 'Polish historical source' } })
          const polishRevision = (await runtime.api.findRevisions({ model: 'categories', id: english.id, locale: 'pl', includeSummaries: true })).results.find(item => item.locale === 'pl')!
          expect((await runtime.api.findRevision({ model: 'categories', id: english.id, revisionId: polishRevision.id }))?.snapshot?.identifier).toBe(`polish-shared-source-${reverse}-${sharedFirst}`)
          const current = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [english.id] }).then(result => result[0]!)
          const englishWorking = await runtime.api.update({ model: 'categories', id: english.id, locale: 'en', expectedVersion: current.version, data: { name: 'English working source', identifier: `current-shared-source-${reverse}-${sharedFirst}` } })
          await runtime.api.update({ model: 'categories', id: english.id, locale: 'pl', expectedVersion: englishWorking.version!, data: { name: 'Polish working source' } })
          const latest = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [english.id] }).then(result => result[0]!)
          await sql`UPDATE categories SET identifier = '' WHERE id = ${english.id}`
          const englishEntry = { model: 'categories', documentId: english.id, operation: 'publish' as const, locales: ['en'], expectedVersion: latest.version, includeShared: reverse, revisionIds: [englishRevision.id] }
          const polishEntry = { model: 'categories', documentId: english.id, operation: 'publish' as const, locales: ['pl'], expectedVersion: latest.version, includeShared: !reverse, revisionIds: [polishRevision.id] }
          const orderedEntries = reverse === sharedFirst ? [englishEntry, polishEntry] : [polishEntry, englishEntry]
          const release = await runtime.contentReleases.create({ name: `Localized source order ${reverse} ${sharedFirst}`, entries: orderedEntries }, ownerId)
          expect((await runtime.contentReleases.review(release.id, release.version, ownerId)).ready).toBe(true)
          // Custom access callbacks cannot be reproduced by the SQL perspective.
          const context = await runtime.accessManagement.operationContext(ownerId, 'review-preview')
          await expect(runtime.api.findById({ model: 'categories', id: english.id, locale: 'en', context,
            perspective: { release: release.id, version: release.version } })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
          await runtime.contentReleases.publish(release.id, release.version, ownerId)
          expect((await runtime.api.findById({ model: 'categories', id: english.id, locale: 'en', stage: 'published' }))?.name).toBe('English historical source')
          expect((await runtime.api.findById({ model: 'categories', id: english.id, locale: 'pl', stage: 'published' }))?.name).toBe('Polish historical source')
          expect((await runtime.api.findById({ model: 'categories', id: english.id, locale: 'en', stage: 'published' }))?.identifier)
            .toBe(reverse ? `english-shared-source-${reverse}-${sharedFirst}` : `polish-shared-source-${reverse}-${sharedFirst}`)
        }

        const limitsDocument = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Release limits', identifier: 'release-limits' } })
        const localeEntry = (index: number, locales = 5) => ({ model: 'categories', documentId: limitsDocument.id, operation: 'publish' as const,
          locales: Array.from({ length: locales }, (_, locale) => `zz-${String(index * 10 + locale).padStart(5, '0')}`), expectedVersion: limitsDocument.version!, includeShared: index === 0 })
        const fiveHundred = await runtime.contentReleases.create({ name: 'Five hundred pairs', entries: Array.from({ length: 100 }, (_, index) => localeEntry(index)) }, ownerId)
        expect(fiveHundred.entries.reduce((count, entry) => count + entry.locales.length, 0)).toBe(500)
        await expect(runtime.contentReleases.create({ name: 'Five hundred one pairs', entries: [
          ...Array.from({ length: 99 }, (_, index) => localeEntry(index)), localeEntry(99, 6),
        ] }, ownerId)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await expect(runtime.contentReleases.create({ name: 'One hundred one entries', entries: Array.from({ length: 101 }, (_, index) => localeEntry(index, 1)) }, ownerId))
          .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await expect(runtime.contentReleases.create({ name: 'Mixed document versions', entries: [
          { model: 'categories', documentId: limitsDocument.id, operation: 'publish', locales: ['en'], expectedVersion: limitsDocument.version!, includeShared: true },
          { model: 'categories', documentId: limitsDocument.id, operation: 'publish', locales: ['pl'], expectedVersion: limitsDocument.version! + 1, includeShared: false },
        ] }, ownerId)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        await expect(runtime.contentReleases.create({ name: 'Duplicate shared source', entries: [
          { model: 'categories', documentId: limitsDocument.id, operation: 'publish', locales: ['en'], expectedVersion: limitsDocument.version!, includeShared: true },
          { model: 'categories', documentId: limitsDocument.id, operation: 'publish', locales: ['pl'], expectedVersion: limitsDocument.version!, includeShared: true },
        ] }, ownerId)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })

        const third = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Third', identifier: 'three' } })
        const fourth = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Forced failure', identifier: 'four' } })
        await sql.unsafe(`CREATE FUNCTION fail_release_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = 'Forced failure' THEN RAISE EXCEPTION 'fixture publication failure'; END IF; RETURN NEW; END $$`)
        await sql.unsafe('CREATE TRIGGER fail_release_publication BEFORE INSERT OR UPDATE ON categories_locales FOR EACH ROW EXECUTE FUNCTION fail_release_publication()')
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

        const scheduledPayload = 'scheduled-content-payload-must-not-leak'
        const scheduledDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: scheduledPayload, identifier: 'scheduled' } })
        const scheduledRelease = await runtime.contentReleases.create({ name: 'Scheduled release', entries: [{
          model: 'categories', documentId: scheduledDocument.id, operation: 'publish', locales: ['en'], expectedVersion: scheduledDocument.version!, includeShared: true,
        }] }, ownerId)
        const queued = await runtime.contentReleases.schedule(scheduledRelease.id, scheduledRelease.version, new Date(Date.now() + 300), 'Europe/Warsaw', ownerId)
        const listed = await runtime.contentReleases.list({ actorId: ownerId })
        expect(listed.results).toContainEqual(expect.objectContaining({ id: queued.id }))
        expect(JSON.stringify(listed)).not.toContain(scheduledPayload)
        const [scheduledJob] = await sql`SELECT input FROM public.cms_job_execution WHERE id = ${queued.executionId}::uuid`
        expect(scheduledJob?.input).toEqual({ releaseId: queued.id, version: queued.version, publisherId: ownerId })
        await new Promise(resolve => setTimeout(resolve, 600))
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.contentReleases.get(queued.id)).toMatchObject({ status: 'completed', history: [{ status: 'succeeded' }] })
        expect((await runtime.api.findById({ model: 'categories', id: scheduledDocument.id, locale: 'en', stage: 'published' }))?.name).toBe(scheduledPayload)

        const cancellableDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Cancellable', identifier: 'cancellable' } })
        const cancellableRelease = await runtime.contentReleases.create({ name: 'Cancellable release', entries: [{
          model: 'categories', documentId: cancellableDocument.id, operation: 'publish', locales: ['en'], expectedVersion: cancellableDocument.version!, includeShared: true,
        }] }, ownerId)
        const firstSchedule = await runtime.contentReleases.schedule(cancellableRelease.id, cancellableRelease.version, new Date(Date.now() + 60_000), 'Europe/Warsaw', ownerId)
        const rescheduled = await runtime.contentReleases.reschedule(firstSchedule.id, firstSchedule.version, new Date(Date.now() + 120_000), 'Europe/Warsaw', ownerId)
        expect(rescheduled.executionId).not.toBe(firstSchedule.executionId)
        const cancelled = await runtime.contentReleases.cancel(rescheduled.id, rescheduled.version, ownerId)
        expect(cancelled.status).toBe('cancelled')

        const scopedDocument = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Scoped', identifier: 'scoped' } })
        const createScoped = () => runtime.contentReleases.create({ name: 'Scoped publisher', entries: [{
          model: 'categories', documentId: scopedDocument.id, operation: 'publish', locales: ['en'], expectedVersion: scopedDocument.version!, includeShared: true,
        }] }, editorId)
        await expect(createScoped()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const fieldRole = await runtime.accessManagement.createRole({ name: 'Category editor', actorId: ownerId,
          permissions: ['documents:read', 'model.categories:read', 'field.categories.name:read', 'field.categories.name:write',
            'field.categories.identifier:read', 'field.categories.identifier:write', 'field.categories.related:read', 'field.categories.related:write',
            'model.releasetargets:read', 'field.releasetargets.name:read', 'field.releasetargets.identifier:read'] })
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [editorRole.id, fieldRole.id], actorId: ownerId })
        // Revoke authority on claim, after the last preflight but before the document transaction.
        const race = await createScoped()
        expect((await runtime.contentReleases.review(race.id, race.version, editorId)).ready).toBe(true)
        await sql.unsafe(`CREATE FUNCTION revoke_on_claim() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            UPDATE public.cms_users SET status='inactive' WHERE user_id=NEW.created_by;
            RETURN NEW;
          END $$`)
        await sql.unsafe(`CREATE TRIGGER revoke_on_claim AFTER UPDATE ON public.cms_content_release
          FOR EACH ROW WHEN (NEW.status='executing') EXECUTE FUNCTION revoke_on_claim()`)
        await expect(runtime.contentReleases.publish(race.id, race.version, editorId)).rejects.toThrow()
        expect(await sql`SELECT status FROM public.cms_users WHERE user_id=${editorId}`).toMatchObject([{ status: 'inactive' }])
        expect(await runtime.api.findById({ model: 'categories', id: scopedDocument.id, locale: 'en', stage: 'published' })).toBeNull()
        await sql.unsafe('DROP TRIGGER revoke_on_claim ON public.cms_content_release')
        await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${editorId}`
        await expect(runtime.contentReleases.create({ name: 'Restricted revision', entries: [{
          model: 'categories', documentId: revisionBound.id, operation: 'publish', locales: ['en'],
          expectedVersion: changed.version!, includeShared: true, revisionIds: [historical.id],
        }] }, editorId)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        const scopedRelease = await createScoped()
        const scopedReleaseJob = await runtime.contentReleases.schedule(scopedRelease.id, scopedRelease.version, new Date(Date.now() + 500), 'Europe/Warsaw', editorId)
        const schedule = async (label: string) => {
          const draft = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: label, identifier: label } })
          const impact = await runtime.api.previewImpact({ model: 'categories', id: draft.id, locale: 'en', operation: 'publish', includeShared: true })
          return runtime.publicationSchedules.create({ model: 'categories', documentId: draft.id, locales: ['en'], action: 'publish',
            startsAt: new Date(Date.now() + 500).toISOString(), timeZone: 'Europe/Warsaw', includeShared: true,
            expectedVersion: draft.version!, impactTokens: [{ locale: 'en', token: impact.token }] }, editorId)
        }
        const [schedulesBeforeFailedEnqueue] = await sql`SELECT count(*)::int AS count FROM public.cms_publication_schedule`
        const [publicationJobsBeforeFailedEnqueue] = await sql`SELECT count(*)::int AS count FROM public.cms_job_execution WHERE job_name = 'cms.publication.execute'`
        await sql.unsafe(`CREATE FUNCTION fail_publication_job_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.job_name = 'cms.publication.execute' THEN RAISE EXCEPTION 'fixture publication enqueue failure'; END IF; RETURN NEW; END $$`)
        await sql.unsafe('CREATE TRIGGER fail_publication_job_enqueue BEFORE INSERT ON public.cms_job_execution FOR EACH ROW EXECUTE FUNCTION fail_publication_job_enqueue()')
        await expect(schedule('failed-enqueue')).rejects.toThrow()
        await sql.unsafe('DROP TRIGGER fail_publication_job_enqueue ON public.cms_job_execution')
        await sql.unsafe('DROP FUNCTION fail_publication_job_enqueue()')
        expect((await sql`SELECT count(*)::int AS count FROM public.cms_publication_schedule`)[0]?.count).toBe(schedulesBeforeFailedEnqueue!.count)
        expect((await sql`SELECT count(*)::int AS count FROM public.cms_job_execution WHERE job_name = 'cms.publication.execute'`)[0]?.count).toBe(publicationJobsBeforeFailedEnqueue!.count)
        const permitted = await schedule('scoped-schedule')
        await expect(runtime.publicationSchedules.update(permitted.id, { expectedVersion: permitted.version, endsAt: new Date(Date.now() + 60_000).toISOString() }, editorId)).rejects.toMatchObject({ code: 'INVALID_OPERATION', message: expect.stringContaining('publication:schedule-unpublish') })
        expect(await runtime.publicationSchedules.get(permitted.id)).toMatchObject({ version: permitted.version, startExecutionId: permitted.startExecutionId })
        const [jobsBeforeFailedReschedule] = await sql`SELECT count(*)::int AS count FROM public.cms_job_execution WHERE job_name = 'cms.publication.execute'`
        await sql.unsafe(`CREATE FUNCTION fail_publication_schedule_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture schedule update failure'; END $$`)
        await sql.unsafe('CREATE TRIGGER fail_publication_schedule_update BEFORE UPDATE ON public.cms_publication_schedule FOR EACH ROW EXECUTE FUNCTION fail_publication_schedule_update()')
        await expect(runtime.publicationSchedules.update(permitted.id, { expectedVersion: permitted.version, startsAt: new Date(Date.now() + 60_000).toISOString() }, editorId)).rejects.toMatchObject({ code: 'DATABASE_TRANSACTION_ERROR', message: expect.stringContaining('P0001') })
        await sql.unsafe('DROP TRIGGER fail_publication_schedule_update ON public.cms_publication_schedule')
        await sql.unsafe('DROP FUNCTION fail_publication_schedule_update()')
        expect(await runtime.publicationSchedules.get(permitted.id)).toMatchObject({ status: 'scheduled', version: permitted.version, startsAt: permitted.startsAt })
        expect((await sql`SELECT count(*)::int AS count FROM public.cms_job_execution WHERE job_name = 'cms.publication.execute'`)[0]?.count).toBe(jobsBeforeFailedReschedule!.count)
        await new Promise(resolve => setTimeout(resolve, 650))
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.contentReleases.get(scopedReleaseJob.id)).toMatchObject({ status: 'completed' })
        expect(await runtime.publicationSchedules.get(permitted.id)).toMatchObject({ status: 'completed' })

        const denied = await schedule('revoked-record-schedule')
        editorCanPublishEnglish = false
        await new Promise(resolve => setTimeout(resolve, 650))
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.publicationSchedules.get(denied.id)).toMatchObject({ status: 'failed', failure: { code: 'RECORD_ACCESS_DENIED' } })
        expect(await runtime.api.findById({ model: 'categories', id: denied.documentId, locale: 'en', stage: 'published' })).toBeNull()

        const failure = (await runtime.publicationSchedules.get(denied.id))!
        editorCanPublishEnglish = true
        await expect(runtime.publicationSchedules.retry(denied.id, denied.version, editorId)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        await expect(runtime.publicationSchedules.retry(denied.id, failure.version, editorId)).rejects.toMatchObject({
          code: 'INVALID_OPERATION', message: expect.stringContaining('publication:schedule-retry'),
        })
        expect(await runtime.publicationSchedules.get(denied.id)).toMatchObject({
          status: 'failed', version: failure.version, startExecutionId: failure.startExecutionId,
        })
        const retry = await runtime.publicationSchedules.retry(denied.id, failure.version, ownerId)
        expect(retry.startExecutionId).not.toBe(failure.startExecutionId)
        expect(retry.failure).toBeUndefined()
        await runtime.jobs.processBatch({ limit: 10 })
        expect(await runtime.publicationSchedules.get(denied.id)).toMatchObject({ status: 'completed', lastExecutionId: retry.startExecutionId })
        expect(await runtime.api.findById({ model: 'categories', id: denied.documentId, locale: 'en', stage: 'published' })).toMatchObject({ name: 'revoked-record-schedule' })

        const permissionDocument = await runtime.api.create({ model: 'categories', id: createDocumentId(), locale: 'en', data: { name: 'Permission check', identifier: 'permission-check' } })
        const permissionRelease = await runtime.contentReleases.create({ name: 'Revoked publisher', entries: [{
          model: 'categories', documentId: permissionDocument.id, operation: 'publish', locales: ['en'], expectedVersion: permissionDocument.version!, includeShared: true,
        }] }, editorId)
        const deferred = await schedule('revoked-on-peer')
        const permissionSchedule = await runtime.contentReleases.schedule(permissionRelease.id, permissionRelease.version, new Date(Date.now() + 300), 'Europe/Warsaw', editorId)
        await runtime.accessManagement.assignRoles({ userId: editorId, roleIds: [], actorId: ownerId })
        await expect(runtime.contentReleases.reschedule(permissionSchedule.id, permissionSchedule.version,
          new Date(Date.now() + 60_000), 'UTC', editorId)).rejects.toThrow()
        await expect(runtime.contentReleases.cancel(permissionSchedule.id, permissionSchedule.version, editorId)).rejects.toThrow()
        expect(await runtime.contentReleases.get(permissionSchedule.id)).toMatchObject({ version: permissionSchedule.version, status: 'scheduled' })
        const independent = await runtime.jobs.enqueue(control.name, deferred.documentId, { actor: { type: 'system' } })
        await sql`UPDATE public.cms_publication_schedule SET starts_at=now()-interval '1 minute' WHERE id=${deferred.id}::uuid`
        await sql`UPDATE public.cms_job_execution SET scheduled_at=now()-interval '1 minute' WHERE id=${deferred.startExecutionId}::uuid`
        await new Promise(resolve => setTimeout(resolve, 600))
        const peer = await open()
        try {
          await peer.jobs.processBatch({ limit: 10 })
          expect(await runtime.jobs.get(independent.id)).toMatchObject({ status: 'succeeded', result: { inspected: deferred.documentId } })
          expect(await runtime.publicationSchedules.get(deferred.id)).toMatchObject({ status: 'failed', failure: { code: 'RECORD_ACCESS_DENIED' } })
          expect(await runtime.api.findById({ model: 'categories', id: deferred.documentId, locale: 'en', stage: 'published' })).toBeNull()
          expect(publications).not.toContain(deferred.documentId)
          expect(publications).toContain(denied.documentId)
        } finally { await peer.close() }
        expect(await runtime.contentReleases.get(permissionSchedule.id)).toMatchObject({ status: 'failed', failure: { code: 'INVALID_OPERATION' }, history: [{ status: 'failed', error: { code: 'INVALID_OPERATION' } }] })
        const failed = (await runtime.contentReleases.get(permissionSchedule.id))!
        await expect(runtime.contentReleases.retry(failed.id, failed.version, editorId)).rejects.toThrow()
        await expect(runtime.contentReleases.archive(failed.id, failed.version, editorId)).rejects.toThrow()
        expect(await runtime.contentReleases.get(failed.id)).toMatchObject({ version: failed.version, status: 'failed' })
        expect(await runtime.api.findById({ model: 'categories', id: permissionDocument.id, locale: 'en', stage: 'published' })).toBeNull()
        for (const reverse of [false, true]) {
          const key = { model: 'categories', id: createDocumentId() }
          const draft = await runtime.api.create({ ...key, locale: 'en', data: { name: 'Initial', identifier: 'initial-' + reverse } })
          await runtime.api.createLocale({ ...key, locale: 'pl', expectedVersion: draft.version!, data: { name: 'Polski' } })
          const [initial] = await runtime.api.getLifecycleMetadata({ model: key.model, ids: [key.id] })
          const context = await runtime.accessManagement.operationContext(ownerId, 'split-locale-setup')
          const english = await runtime.api.publish({ ...key, context, locale: 'en', expectedVersion: initial!.version, includeShared: true })
          await runtime.api.publish({ ...key, context, locale: 'pl', expectedVersion: english.version! })
          const [state] = await runtime.api.getLifecycleMetadata({ model: key.model, ids: [key.id] })
          const update = await runtime.api.update({ ...key, locale: 'en', expectedVersion: state!.version,
            data: { name: 'Updated', identifier: 'updated-' + reverse } })
          const rows = ['en', 'pl'].map(locale => ({ model: key.model, documentId: key.id, operation: 'publish' as const,
            locales: [locale], expectedVersion: update.version!, includeShared: locale === 'en' }))
          const split = await runtime.contentReleases.create({ name: 'Split localized rows', entries: reverse ? rows.reverse() : rows }, ownerId)
          expect((await runtime.contentReleases.review(split.id, split.version, ownerId)).ready).toBe(true)
          await runtime.contentReleases.publish(split.id, split.version, ownerId)
          for (const locale of ['en', 'pl']) expect(await runtime.api.findById({ ...key, locale, stage: 'published' }))
            .toMatchObject({ name: locale === 'en' ? 'Updated' : 'Polski', identifier: 'updated-' + reverse })
        }
      } finally { await runtime.close() }
    })
  }, 180_000)
})
