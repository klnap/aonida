import { createAppServices } from 'aonida/internal'
import { createOperationId, diffContent, localStorage, type Module, type PublicContentChange } from 'aonida'
import { postgres } from 'aonida/database/postgres'
import { validateRichText } from 'aonida/rich-text'
import { renameExampleRecord } from '@aonida/example-module'
import { config } from './app.config.js'

import { withIsolatedFixture } from './scripts/isolated-fixture.js'

await withIsolatedFixture(runLifecycle)

async function runLifecycle({ url: databaseUrl, storageDirectory }: { url: string; storageDirectory: string }) {
  const events: PublicContentChange[] = []
  let queryCount = 0
  const lifecycleObserver: Module = {
    name: 'lifecycleManualObserver',
    hooks: [{ model: 'articles', onPublicContentChange: event => { events.push(event) } }],
  }
  const cms = await createAppServices({ ...config, providers: { ...config.providers, storage: { ...config.providers?.storage, media: localStorage({ directory: storageDirectory }) } }, modules: [...(config.modules ?? []), lifecycleObserver], database: postgres({ url: databaseUrl, maxConnections: 4, onQuery: () => { queryCount++ } }) })

  try {
    const suffix = Date.now().toString(36)
    const richInitial = { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `Rich ${suffix}` }] }, { type: 'callout', attrs: { variant: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout body' }] }] }] }
    const richDraft = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: `Rich text ${suffix}`, slug: `rich-text-${suffix}`, richContent: richInitial } })
    assert(isRecord(richDraft.richContent) && Array.isArray(richDraft.richContent.content), 'rich text JSON persists in PostgreSQL as the canonical ProseMirror document')
    const richTree = richDraft.richContent as unknown as { content: readonly unknown[] }
    const originalHeadingId = nestedNodeId(richTree, 'heading')
    assert(typeof originalHeadingId === 'string', 'new rich text block nodes receive stable IDs on the server')
    const richSchema = cms.richText.resolve(['example.callout'])
    assert(validateRichText(richDraft.richContent, richSchema, false) !== undefined, 'the module-provided Callout is accepted by the same server schema')
    await expectCode(() => cms.api.update({ model: 'articles', id: richDraft.id, locale: 'pl', expectedVersion: requiredVersion(richDraft), data: { richContent: { type: 'doc', content: [{ type: 'alienNode' }] } } }), 'INVALID_OPERATION')
    await expectCode(() => cms.api.update({ model: 'articles', id: richDraft.id, locale: 'pl', expectedVersion: requiredVersion(richDraft), data: { richContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] } } }), 'INVALID_OPERATION')
    await expectCode(() => cms.api.update({ model: 'articles', id: richDraft.id, locale: 'pl', expectedVersion: requiredVersion(richDraft), data: { richContent: { type: 'doc', content: [{ type: 'paragraph', attrs: { onclick: 'alert(1)' } }] } } }), 'INVALID_OPERATION')
    const publishedRich = await cms.api.publish({ model: 'articles', id: richDraft.id, locale: 'pl', expectedVersion: requiredVersion(richDraft) })
    const richChanged = await cms.api.update({ model: 'articles', id: richDraft.id, locale: 'pl', expectedVersion: requiredVersion(publishedRich), mode: 'autosave', data: { richContent: { type: 'doc', content: [{ type: 'heading', attrs: { id: originalHeadingId, level: 2 }, content: [{ type: 'text', text: `Changed rich ${suffix}`, marks: [{ type: 'bold' }] }] }, { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Callout body changed' }] }] }] } } })
    const richPublic = await cms.api.findById({ model: 'articles', id: richDraft.id, locale: 'pl', stage: 'published' })
    assert(nestedNodeId(richChanged.richContent as unknown as { content: readonly unknown[] }, 'heading') === originalHeadingId, 'updating text preserves the stable ProseMirror node identity')
    assert(JSON.stringify(richPublic?.richContent) === JSON.stringify(publishedRich.richContent), 'working Rich Text updates do not alter the published JSONB projection')
    const richActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: richDraft.id, locale: 'pl', changedField: 'richContent', pagination: { limit: 10, total: true } })
    assert(exactItems(richActivity) > 0 && richActivity.results.some(item => item.changedFields.includes('richContent')), 'Rich Text changes are linked to structured operation activity')
    const richRevisions = await cms.api.findRevisions({ model: 'articles', id: richDraft.id, locale: 'pl', pagination: { limit: 20, total: true } })
    const firstRichRevision = richRevisions.results.find(item => item.operation === 'create')
    assert(firstRichRevision !== undefined, 'Rich Text create records an immutable revision')
    const firstRichSnapshot = await cms.api.findRevision({ model: 'articles', id: richDraft.id, revisionId: firstRichRevision.id })
    assert(firstRichSnapshot?.snapshot?.richContent !== undefined, 'Rich Text revisions preserve the original ProseMirror snapshot')
    const compiledRichModel = cms.schema.models.find(model => model.id === 'articles')
    if (!compiledRichModel) throw new Error('Articles compiled schema is unavailable.')
    const richDiff = diffContent(compiledRichModel, firstRichSnapshot!.snapshot!, richChanged as unknown as Record<string, import('aonida').JsonValue>, { stage: 'draft', locale: 'pl' })
    assert(richDiff.changes.some(change => change.path.some(segment => segment.type === 'richTextNode')), 'schema-aware diff identifies ProseMirror structure and stable node paths')
    const richRestored = await cms.api.restoreRevision({ model: 'articles', id: richDraft.id, locale: 'pl', revisionId: firstRichRevision.id, expectedVersion: requiredVersion(richChanged) })
    assert(nestedNodeId(richRestored.richContent as unknown as { content: readonly unknown[] }, 'heading') === originalHeadingId, 'Rich Text restore preserves historical node IDs')
    assert(JSON.stringify((await cms.api.findById({ model: 'articles', id: richDraft.id, locale: 'pl', stage: 'published' }))?.richContent) === JSON.stringify(publishedRich.richContent), 'Rich Text restore remains draft-only')
    await cms.api.delete({ model: 'articles', id: richDraft.id, expectedVersion: requiredVersion(richRestored) })
    const privacyDraft = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: `Privacy ${suffix}`, slug: `privacy-${suffix}`, seo: { metaTitle: `Meta ${suffix}`, canonicalUrl: `PRIVATE-URL-${suffix}` } } })
    const privacyRevisions = await cms.api.findRevisions({ model: 'articles', id: privacyDraft.id, locale: 'pl', pagination: { limit: 20, total: true } })
    const localizedSnapshot = privacyRevisions.results.find(item => item.locale === 'pl')
    if (!localizedSnapshot) throw new Error('Missing complete Polish revision.')
    const localizedHistory = await cms.api.findRevision({ model: 'articles', id: privacyDraft.id, revisionId: localizedSnapshot.id })
    assert(!Object.hasOwn(localizedHistory?.snapshot ?? {}, 'subtitle') && !Object.hasOwn((localizedHistory?.snapshot?.seo as Record<string, unknown> | undefined) ?? {}, 'canonicalUrl'), 'trackChanges false is redacted in revision details, including nested fields')
    const privacyActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: privacyDraft.id, pagination: { limit: 10, total: true } })
    assert(!JSON.stringify(privacyActivity.results).includes(`PRIVATE-URL-${suffix}`) && !JSON.stringify(privacyActivity.results).includes(`Privacy ${suffix} — example module`), 'trackChanges false values do not appear in persisted operation history responses')
    const privacyChanged = await cms.api.update({ model: 'articles', id: privacyDraft.id, locale: 'pl', expectedVersion: requiredVersion(privacyDraft), data: { title: `Changed ${suffix}`, seo: { canonicalUrl: `CHANGED-PRIVATE-${suffix}` } } })
    const privacyLocaleRestored = await cms.api.restoreRevision({ model: 'articles', id: privacyDraft.id, locale: 'pl', revisionId: localizedSnapshot.id, expectedVersion: requiredVersion(privacyChanged), includeShared: true })
    const restoredPrivacy = await cms.api.findById({ model: 'articles', id: privacyDraft.id, locale: 'pl' })
    assert(restoredPrivacy?.subtitle === `Privacy ${suffix} — example module` && isRecord(restoredPrivacy.seo) && restoredPrivacy.seo.canonicalUrl === `PRIVATE-URL-${suffix}`, 'history redaction does not remove excluded values from internal restore snapshots')
    await cms.api.delete({ model: 'articles', id: privacyDraft.id, expectedVersion: requiredVersion(privacyLocaleRestored) })
    const exampleRecord = await cms.api.create({ model: 'example-records', data: { name: `Before ${suffix}` } })
    await renameExampleRecord(cms.api, exampleRecord.id, `After ${suffix}`)
    const exampleHistory = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'example-records', resourceId: exampleRecord.id, action: 'example.record.rename', pagination: { limit: 10, total: true } })
    assert(exactItems(exampleHistory) === 1 && exampleHistory.results[0]?.changes.length === 1, 'trusted module operation writes one namespaced activity record for its real resource')
    const moduleOperationContext = { source: 'system' as const, operationId: createOperationId() }
    const moduleOperation = await cms.api.transaction(async tx => {
      const input = { action: 'example.backup.created', resource: { type: 'backup', id: `backup-${suffix}` }, context: moduleOperationContext, changedFields: ['token'], changes: [{ path: [{ type: 'field', name: 'token' }], before: { kind: 'value', value: 'secret' }, after: { kind: 'value', value: 'new-secret' } }], redactFields: ['token'] }
      const first = await tx.recordActivity(input)
      const repeated = await tx.recordActivity(input)
      assert(first.id === repeated.id, 'repeating an activity identity inside one transaction does not duplicate its record')
      return first
    })
    const genericHistory = await cms.api.findActivity({ resourceType: 'backup', resourceId: `backup-${suffix}`, action: 'example.backup.created', pagination: { limit: 10, total: true } })
    assert(exactItems(genericHistory) === 1 && genericHistory.results[0]?.id === moduleOperation.id && JSON.stringify(genericHistory.results[0]?.changes).includes('redacted'), 'trusted activity API supports arbitrary resources, transaction participation and redaction')
    await cms.api.delete({ model: 'example-records', id: exampleRecord.id })
    const lifecycleEventsBefore = events.length
    const draft = await cms.api.create({ model: 'articles', locale: 'pl', data: { externalId: `LIFECYCLE-${suffix}` } })
    assert(draft.version === 1, 'draft create starts at version 1')
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'pl', stage: 'draft' })) !== null, 'draft is readable')
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'pl', stage: 'published' })) === null, 'draft is absent from published perspective')
    await expectCode(() => cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(draft) }), 'PUBLICATION_VALIDATION_ERROR')

    const prepared = await cms.api.update({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(draft), data: { title: `Alpha ${suffix}`, slug: `lifecycle-${suffix}` } })
    const publishedPl = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(prepared) })
    assert(events.length === lifecycleEventsBefore + 1 && events.at(-1)?.operation === 'publish', 'first publish emits one post-commit event')
    assert(publishedPl.id === draft.id && publishedPl.localeId === draft.localeId, 'publish preserves document and locale identity')
    const unchangedPublish = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(publishedPl) })
    assert(requiredVersion(unchangedPublish) === requiredVersion(publishedPl) && events.length === lifecycleEventsBefore + 1, 'unchanged publish does not advance version or emit public event')

    const english = await cms.api.createLocale({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(publishedPl), data: { title: `English ${suffix}`, slug: `lifecycle-en-${suffix}` } })
    const publishedEn = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(english) })
    assert(publishedEn.id === draft.id && publishedEn.localeId === english.localeId, 'translation publish preserves its own locale identity')

    const changedEn = await cms.api.update({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(publishedEn), mode: 'autosave', data: { title: `English draft ${suffix}`, externalId: `LIFECYCLE-NEW-${suffix}` } })
    const publicPlBefore = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'pl', stage: 'published' })
    const publicEnBefore = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' })
    assert(publicPlBefore?.externalId === `LIFECYCLE-${suffix}` && publicEnBefore?.externalId === `LIFECYCLE-${suffix}`, 'working shared values do not leak to either published locale')
    assert(publicEnBefore?.title === `English ${suffix}`, 'autosave does not change published localized content')

    const plOnly = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(changedEn) })
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }))?.title === `English ${suffix}`, 'publishing PL does not publish the EN draft')
    const withShared = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(plOnly), includeShared: true })
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }))?.externalId === `LIFECYCLE-NEW-${suffix}`, 'explicit shared publication updates the shared value for existing locales')
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }))?.title === `English ${suffix}`, 'shared publication leaves the other locale draft unpublished')

    const changedAgain = await cms.api.update({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(withShared), data: { title: `Restore target ${suffix}` } })
    const changedOnceMore = await cms.api.update({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(changedAgain), data: { title: `Latest draft ${suffix}` } })
    const history = await cms.api.findRevisions({ model: 'articles', id: draft.id, locale: 'en', pagination: { limit: 100, total: true } })
    const restoreTarget = history.results.find(revision => revision.operation === 'autosave' && revision.version === requiredVersion(changedEn))
    assert(restoreTarget !== undefined, 'revision metadata is pageable and retains autosave operation/version')
    const detail = await cms.api.findRevision({ model: 'articles', id: draft.id, revisionId: restoreTarget!.id })
    assert(detail?.snapshot?.title === `English draft ${suffix}`, 'revision snapshot stores complete locale state')
    assert(history.results.every(revision => revision.locale === 'en'), 'locale history contains only the requested translation')
    const restored = await cms.api.restoreRevision({ model: 'articles', id: draft.id, locale: 'en', revisionId: restoreTarget!.id, expectedVersion: requiredVersion(changedOnceMore) })
    assert(restored.title === `English draft ${suffix}`, 'restore updates working state from the selected revision')
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }))?.title === `English ${suffix}`, 'restore does not publish the restored revision')
    const discarded = await cms.api.discardDraft({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(restored) })
    assert(discarded.title === `English ${suffix}`, 'discard copies the locale from published state')

    const beforeConcurrent = requiredVersion(discarded)
    const raceDraft = await cms.api.update({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: beforeConcurrent, data: { title: `Publish race ${suffix}` } })
    const raceVersion = requiredVersion(raceDraft)
    const revisionsBeforeRace = exactItems((await cms.api.findRevisions({ model: 'articles', id: draft.id, locale: 'en', pagination: { limit: 100, total: true } })))
    const concurrent = await Promise.allSettled([
      cms.api.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: raceVersion }),
      cms.api.update({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: raceVersion, data: { title: `Concurrent writer ${suffix}` } }),
    ])
    assert(concurrent.filter(result => result.status === 'fulfilled').length === 1, 'one concurrent writer succeeds')
    const rejected = concurrent.find(result => result.status === 'rejected')
    assert(rejected?.status === 'rejected' && isCode(rejected.reason, 'CONCURRENCY_CONFLICT'), 'stale concurrent writer receives a typed conflict')
    assert(exactItems((await cms.api.findRevisions({ model: 'articles', id: draft.id, locale: 'en', pagination: { limit: 100, total: true } }))) === revisionsBeforeRace + 1, 'stale concurrent operation creates no phantom revision')

    const beforeRollback = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' })
    assert(beforeRollback !== null, 'published EN exists before rollback scenario')
    const beforeRollbackRevisions = exactItems((await cms.api.findRevisions({ model: 'articles', id: draft.id, pagination: { limit: 100, total: true } })))
    const activityBeforeRollback = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, pagination: { limit: 100, total: true } })
    assert(activityBeforeRollback.results.some(record => record.action === 'content.create' && record.actor.type === 'unknown'), 'activity records include real create operations without inventing an actor')
    assert(exactItems((await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, changedField: 'title', pagination: { limit: 100, total: true } }))) > 0, 'activity history can filter by changed schema field')
    assert(exactItems((await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, action: 'content.autosave', pagination: { limit: 100, total: true } }))) > 0, 'autosave writes a persisted operation record')
    assert(activityBeforeRollback.results.some(record => record.action === 'content.publish' && record.revisionReferences.length > 0), 'operation records link to revisions created by the same operation')
    queryCount = 0
    await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, pagination: { limit: 10, total: true } })
    console.info(`History query count · paginated activity list: ${queryCount}`)
    queryCount = 0
    await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, changedField: 'title', pagination: { limit: 10, total: true } })
    console.info(`History query count · changedFields filter: ${queryCount}`)
    queryCount = 0
    const measuredRevision = history.results[0]
    if (measuredRevision) await cms.api.findRevision({ model: 'articles', id: draft.id, revisionId: measuredRevision.id })
    console.info(`History query count · single revision snapshot: ${queryCount}`)
    queryCount = 0
    if (measuredRevision) {
      await cms.api.findRevision({ model: 'articles', id: draft.id, revisionId: measuredRevision.id })
      await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' })
    }
    console.info(`History query count · revision/current comparison inputs: ${queryCount}`)
    queryCount = 0
    await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, pagination: { limit: 100, total: true } })
    console.info(`History query count · long activity page (100 rows max): ${queryCount}`)
    const beforeRollbackEvents = events.length
    const current = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en' })
    assert(current !== null, 'working document exists before rollback scenario')
    const beforeRollbackVersion = requiredVersion(current)
    try {
      await cms.api.transaction(async tx => {
        await tx.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: requiredVersion(current), includeShared: true })
        throw new Error('manual rollback')
      })
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'manual rollback') throw error
    }
    assert((await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }))?.title === beforeRollback?.title, 'outer transaction rollback restores published projection')
    const afterRollback = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en' })
    assert(afterRollback !== null, 'working document remains after outer rollback')
    assert(afterRollback.externalId === beforeRollback.externalId && requiredVersion(afterRollback) === beforeRollbackVersion, 'outer rollback preserves shared publication and concurrency version')
    assert(exactItems((await cms.api.findRevisions({ model: 'articles', id: draft.id, pagination: { limit: 100, total: true } }))) === beforeRollbackRevisions, 'outer rollback removes lifecycle revisions')
    assert(exactItems((await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, pagination: { limit: 100, total: true } }))) === exactItems(activityBeforeRollback), 'outer rollback removes operation success records')
    assert(events.length === beforeRollbackEvents, 'outer rollback does not emit public content events')

    const latest = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en' })
    assert(latest !== null, 'working document exists before unpublish scenario')
    const unpublished = await cms.api.unpublish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: requiredVersion(latest) })
    assert(unpublished, 'unpublish removes only the selected locale')
    assert(await cms.api.findById({ model: 'articles', id: draft.id, locale: 'pl', stage: 'published' }) === null, 'unpublished locale is not readable as published')
    assert(await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }) !== null, 'unpublishing PL preserves published EN')

    const finalDraft = await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en' })
    assert(finalDraft !== null, 'working document exists before cleanup')
    await cms.api.delete({ model: 'articles', id: draft.id, expectedVersion: requiredVersion(finalDraft) })
    assert(await cms.api.findById({ model: 'articles', id: draft.id, locale: 'en', stage: 'published' }) === null, 'hard delete removes working and published state')
    const afterDeleteActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'articles', resourceId: draft.id, action: 'content.delete', pagination: { limit: 10, total: true } })
    assert(exactItems(afterDeleteActivity) === 1, 'operation history survives deletion of its document')

    const category = await cms.api.create({ model: 'categories', data: { identifier: `lifecycle-${suffix}` } })
    const categoryPl = await cms.api.update({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: requiredVersion(category), data: { name: `Kategoria ${suffix}` } })
    const categoryPublished = await cms.api.publish({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: requiredVersion(categoryPl) })
    const categoryEn = await cms.api.createLocale({ model: 'categories', id: category.id, locale: 'en', expectedVersion: requiredVersion(categoryPublished), data: { name: `Category ${suffix}` } })
    await cms.api.publish({ model: 'categories', id: category.id, locale: 'en', expectedVersion: requiredVersion(categoryEn) })
    assert((await cms.api.findById({ model: 'categories', id: category.id, locale: 'en', stage: 'published' }))?.identifier === `lifecycle-${suffix}`, 'field-localized model publishes shared parent values and independent locale rows')
    const categoryCurrent = await cms.api.findById({ model: 'categories', id: category.id, locale: 'en' })
    assert(categoryCurrent !== null, 'field-localized category exists before cleanup')
    await cms.api.delete({ model: 'categories', id: category.id, expectedVersion: requiredVersion(categoryCurrent) })

    const asset = await cms.api.create({ model: 'example-records', data: { name: `Activity ${suffix}` } })
    const renamedAsset = await cms.api.update({ model: 'example-records', id: asset.id, data: { name: `Activity updated ${suffix}` } })
    const assetActivity = await cms.api.findActivity({ resourceType: 'document', resourceModel: 'example-records', resourceId: asset.id, pagination: { limit: 10, total: true } })
    assert(assetActivity.results.some(record => record.action === 'content.create') && assetActivity.results.some(record => record.action === 'content.update'), 'non-publishing models persist create and update activity without revisions')
    await cms.api.delete({ model: 'example-records', id: renamedAsset.id })
    assert(exactItems((await cms.api.findActivity({ resourceType: 'document', resourceModel: 'example-records', resourceId: asset.id, action: 'content.delete', pagination: { limit: 10, total: true } }))) === 1, 'non-publishing deletion preserves its activity record')

    await cms.api.update({ model: 'site-settings', data: { siteName: 'Lifecycle fixture' } })
    const settings = await cms.api.get({ model: 'site-settings' })
    assert(settings !== null && typeof settings.siteName === 'string', 'non-localized singleton exists in the seed')
    const originalSiteName = settings.siteName
    const settingsPublished = await cms.api.publish({ model: 'site-settings', id: settings.id, expectedVersion: requiredVersion(settings) })
    const editedSettings = await cms.api.update({ model: 'site-settings', data: { siteName: `Lifecycle ${suffix}` }, expectedVersion: requiredVersion(settingsPublished), mode: 'autosave' })
    assert(exactItems((await cms.api.findActivity({ resourceType: 'document', resourceModel: 'site-settings', resourceId: settings.id, action: 'content.autosave', pagination: { limit: 10, total: true } }))) > 0, 'non-localized publishing singleton autosave uses expectedVersion and is persisted in activity history')
    assert((await cms.api.get({ model: 'site-settings', stage: 'published' }))?.siteName === originalSiteName, 'non-localized autosave does not modify published state')
    assert((await cms.api.get({ model: 'site-settings', stage: 'published' }))?.siteName === originalSiteName, 'singleton draft updates do not alter published state')
    const settingsDiscarded = await cms.api.discardDraft({ model: 'site-settings', id: settings.id, expectedVersion: requiredVersion(editedSettings) })
    assert(settingsDiscarded.siteName === originalSiteName, 'singleton discard restores the published working state')
    console.log('Lifecycle scenarios passed on dedicated PostgreSQL: incomplete drafts, publication validation/isolation, locale/shared publication, revisions/restore/discard, singleton and field localization, concurrent version conflict, outer rollback and post-commit events.')
  } finally {
    await cms.close()
  }
}

function requiredVersion(document: { readonly version?: number }): number {
  if (document.version === undefined) throw new Error('A publishing-enabled document did not return its concurrency version.')
  return document.version
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`Lifecycle verification failed: ${message}`)
}

async function expectCode(operation: () => Promise<unknown>, code: string): Promise<void> {
  try { await operation() }
  catch (error) { if (isCode(error, code)) return; throw error }
  throw new Error(`Expected lifecycle error ${code}.`)
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function nestedNodeId(value: { readonly content: readonly unknown[] }, type: string): string | undefined {
  const stack = [...value.content]
  while (stack.length) {
    const node = stack.pop()
    if (!isRecord(node)) continue
    if (node.type === type && isRecord(node.attrs) && typeof node.attrs.id === 'string') return node.attrs.id
    if (Array.isArray(node.content)) stack.push(...node.content)
  }
  return undefined
}


function exactItems(page: { pagination: false | { total?: { items: number } } }): number {
  if (!page.pagination || !page.pagination.total) throw new Error('Expected an exact total.')
  return page.pagination.total.items
}
