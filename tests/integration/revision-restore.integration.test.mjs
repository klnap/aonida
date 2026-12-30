import { expect, test, vi } from 'vite-plus/test'
import { actorOperationContext } from '../../packages/modules/auth/operation-context.js'
import { createModelOperations } from '../../packages/aonida/src/execution/model-operations.js'
import { createArrayItemId, createDocumentId, createRevisionId } from '../../packages/aonida/src/models/identity.js'

function fixture(publishing = true, extra = {}, beforeUpdate) {
  const model = 'article'
  const id = createDocumentId()
  const revisionId = createRevisionId()
  const input = { model, id, revisionId, expectedVersion: 3, locale: 'pl' }
  const text = (name, localized = true) => ({ name, path: name, type: 'text', dataType: 'string', localized, trackChanges: true })
  const definition = { id: model, localization: 'field', publishing, lifecycle: { revisions: true },
    fields: [text('title'), text('code', false), { ...text('slug'), unique: true },
      { ...text('subtitle'), required: true }, { ...text('choice'), type: 'select', options: [{ value: 'new' }] }] }
  const snapshot = Object.freeze({ oldName: 'Old', code: 'Old shared', slug: 'original', choice: 'removed', ...extra })
  const document = { model, id, data: { code: 'Shared' }, version: 3 }
  const localeDocument = { id: 'translation', locale: 'pl', data: { title: 'Current', slug: 'current', choice: 'new' } }
  const db = {
    localization: { read: async () => ({ initialized: true, defaultLocale: 'en', locales: [{ code: 'en' }, { code: 'pl' }], modelLocaleSelections: [] }),
      lockConfiguration: vi.fn(), lockModelLocalePolicy: vi.fn() },
    getDocumentWithLocale: async () => ({ document, localeDocument }),
    getRevision: async () => ({ id: revisionId, version: 1, locale: 'pl', snapshot }),
    findDocuments: vi.fn(async () => ({ records: [] })),
    lockLifecycleDocument: vi.fn(async () => document.version),
    lockDraftKey: vi.fn(),
    advanceLifecycleVersion: vi.fn(async () => ++document.version),
    updateDocument: vi.fn(), updateLocalizedDocument: vi.fn(),
    insertRevision: vi.fn(async row => {
      localeDocument.data = { title: row.snapshot.title, slug: row.snapshot.slug, choice: row.snapshot.choice, subtitle: row.snapshot.subtitle }
      document.data = { code: row.snapshot.code }
    }),
    listRevisions: async () => ({ docs: [] }), insertOperationRecord: vi.fn(),
  }
  const adapter = { documents: db, readDocumentSnapshot: read => read(db), transaction: work => work(db) }
  const target = { id: 'target', localization: 'field', fields: [] }
  const models = [definition, target, { id: 'assets', localization: 'none', upload: true, fields: [] }]
  db.media = { lockIndex: vi.fn(), syncDocument: vi.fn(), findObject: vi.fn(), retainedSources: vi.fn(async () => []) }
  const storedSourceVersion = vi.fn(async (_provider, key) => key)
  const modules = beforeUpdate ? [{ name: 'review', hooks: [{ model, beforeUpdate }] }] : []
  const { api } = createModelOperations({ models }, modules, adapter, undefined, undefined, { validateValue: vi.fn() }, { storedSourceVersion, hookJobs: vi.fn() }, {})
  const resolved = { ...input, keepCurrent: ['oldName'], replacements: { title: 'Old', choice: 'new', subtitle: 'Required' } }
  return { api, db, input, resolved, definition, snapshot, document, storedSourceVersion, target, localeDocument }
}

test('a hook cannot switch an approved relationship to another available target', async () => {
  const related = createDocumentId(), other = createDocumentId()
  const { api, db, resolved, definition } = fixture(true, { related }, ({ data }) => ({ ...data, related: other }))
  definition.fields.push({ name: 'related', path: 'related', type: 'relationship', dataType: 'relationship', localized: true, relationTo: 'article' })
  db.getLifecycleSnapshots = async () => [related, other].map(id => ({ id, working: { data: {} }, locales: [] }))
  db.integrity = { lock: vi.fn(), lockModelReferences: vi.fn() }
  const { impactToken } = await api.previewRevisionRestore(resolved)
  expect(impactToken).toBeTruthy()
  await expect(api.restoreRevision({ ...resolved, impactToken })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('preview and commit check the PL target even when EN is the default', async () => {
  const related = createDocumentId()
  const { api, db, resolved, definition, target } = fixture(true, { related })
  let allowed = 'pl'
  target.access = { read: ({ locale }) => locale === allowed }
  definition.fields.push({ name: 'related', path: 'related', type: 'relationship', dataType: 'relationship', localized: true, relationTo: 'target' })
  db.getLifecycleSnapshots = async () => [{ id: related, working: { data: {} }, locales: [] }]
  db.findDocuments.mockImplementation(async ({ model }) => ({ records: model === 'target' ? [{}] : [] }))
  const input = { ...resolved, context: { actor: { type: 'user' }, authorization: { permissions: ['model.target:read'] } } }
  const { impactToken } = await api.previewRevisionRestore(input)
  expect(impactToken).toBeTruthy()
  allowed = 'en'
  await expect(api.previewRevisionRestore(input)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  await expect(api.restoreRevision({ ...input, impactToken })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('machine restores recheck target model, locale and row access before reporting availability', async () => {
  const related = createDocumentId()
  const { api, db, resolved, definition, target } = fixture(true, { related })
  definition.fields.push({ name: 'related', path: 'related', type: 'relationship', dataType: 'relationship', localized: true, relationTo: 'target' })
  db.getLifecycleSnapshots = vi.fn(async () => [{ id: related, working: { data: {} }, locales: [] }])
  db.findDocuments.mockImplementation(async ({ model }) => ({ records: model === 'target' ? [{}] : [] }))
  const authorization = { models: ['article', 'target'], locales: ['pl'], permissions: ['documents:read', 'model.target:read', 'content:draft'] }
  const machine = access => actorOperationContext({ type: 'machine', kind: 'secret', id: 'key:import', name: 'Import', access }, 'api')
  const input = { ...resolved, context: machine({ ...authorization, fields: {} }) }
  target.access = { read: true }
  const { impactToken } = await api.previewRevisionRestore(input)
  expect(impactToken).toBeTruthy()
  const legacy = { ...authorization, permissions: ['documents:read', 'model.target:read'] }
  expect((await api.previewRevisionRestore({ ...input, context: machine(legacy) })).issues).toEqual([])
  for (const change of [{ models: ['article'] }, { locales: ['en'] }, { permissions: ['documents:read'] },
    { permissions: legacy.permissions }, { ...legacy, fields: undefined, models: ['article'] }, {}]) {
    if (!Object.keys(change).length) target.access.read = false
    const context = machine({ ...authorization, fields: {}, ...change })
    db.getLifecycleSnapshots.mockClear()
    await expect(api.previewRevisionRestore({ ...input, context })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.restoreRevision({ ...input, context, impactToken })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(db.getLifecycleSnapshots).not.toHaveBeenCalled()
  }
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('restoring a cleared group cannot erase an untracked child', async () => {
  const { api, db, resolved, definition, localeDocument } = fixture(true, { details: null })
  definition.fields.push({ name: 'details', path: 'details', type: 'group', localized: true, fields: [
    { name: 'private', path: 'details.private', type: 'text', localized: true, trackChanges: false },
  ] })
  localeDocument.data.details = { private: 'hidden' }
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([{ field: 'details', code: 'INVALID_FIELD' }])
  await expect(api.restoreRevision(resolved)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('restoring an older array cannot drop a later row with untracked data', async () => {
  const { api, db, resolved, definition, localeDocument } = fixture(true, { rows: [] })
  definition.fields.push({ name: 'rows', path: 'rows', type: 'array', localized: true, fields: [
    { name: 'private', path: 'rows[].private', type: 'text', localized: true, trackChanges: false },
  ] })
  localeDocument.data.rows = [{ id: createArrayItemId(), private: 'hidden' }]
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([{ field: 'rows', code: 'INVALID_FIELD' }])
  await expect(api.restoreRevision(resolved)).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
  expect(db.insertRevision).not.toHaveBeenCalled()
})

for (const drafts of [true, false]) {
  test(`preview validates the resolved PL candidate without writes; drafts=${drafts}`, async () => {
    const { api, db, input, resolved, snapshot } = fixture(drafts)
    expect((await api.previewRevisionRestore(input)).issues).toMatchObject([{ code: 'INVALID_FIELD', field: 'oldName' }])
    expect((await api.previewRevisionRestore({ ...input, keepCurrent: ['oldName'] })).issues).toMatchObject([{ field: 'choice' }])
    expect((await api.previewRevisionRestore({ ...resolved, replacements: { choice: 'new' } })).issues)
      .toMatchObject([{ field: 'subtitle', code: 'REQUIRED_FIELD', locale: 'pl' }])
    const preview = await api.previewRevisionRestore(resolved)
    expect(preview).toMatchObject({ effect: drafts ? 'draft' : 'immediate', issues: [] })
    expect(preview.changes.map(change => change.path[0].name)).toEqual(['title', 'slug', 'subtitle'])
    expect(db.lockLifecycleDocument).not.toHaveBeenCalled()
    expect(db.lockDraftKey).not.toHaveBeenCalled()
    expect(db.insertRevision).not.toHaveBeenCalled()
    expect(db.advanceLifecycleVersion).not.toHaveBeenCalled()
    const restored = await api.restoreRevision({ ...resolved, impactToken: preview.impactToken })
    expect(restored).toMatchObject({ version: 4, title: 'Old', code: 'Shared', slug: 'original' })
    expect(db.updateLocalizedDocument).toHaveBeenCalledTimes(drafts ? 0 : 1)
    expect(db.updateDocument).not.toHaveBeenCalled()
    expect(db.insertRevision).toHaveBeenCalledTimes(1)
    expect(db.insertOperationRecord).toHaveBeenCalledTimes(1)
    expect(db.lockDraftKey).toHaveBeenCalledTimes(drafts ? 1 : 0)
    expect(snapshot.oldName).toBe('Old')
  })
}

test('keeping and replacing the same historical media field is invalid in preview and commit', async () => {
  const cover = { model: 'assets', assetId: createDocumentId() }
  const { api, db, resolved, definition } = fixture(true, { cover })
  definition.fields.push({ name: 'cover', path: 'cover', type: 'assetUsage', localized: true, dataType: 'json', relationTo: 'assets' })
  db.media.retainedSources.mockResolvedValue([{ version: 'prior' }])
  const overlap = { ...resolved, keepCurrent: [...resolved.keepCurrent, 'cover'], replacements: { ...resolved.replacements, cover } }
  await expect(api.previewRevisionRestore(overlap)).rejects.toMatchObject({ code: 'INVALID_REVISION' })
  await expect(api.restoreRevision(overlap)).rejects.toMatchObject({ code: 'INVALID_REVISION' })
  expect(db.advanceLifecycleVersion).not.toHaveBeenCalled()
})

test('a transforming hook cannot also change an unchanged field outside the confirmed diff', async () => {
  const hook = vi.fn(({ data }) => ({ ...data, title: 'Normalized', choice: 'other' }))
  const { api, db, resolved, definition } = fixture(true, {}, hook)
  definition.fields.find(field => field.name === 'choice').options.push({ value: 'other' })
  const { impactToken, changes } = await api.previewRevisionRestore(resolved)
  expect(changes.map(change => change.path[0].name)).not.toContain('choice')
  expect(hook).not.toHaveBeenCalled()
  await expect(api.restoreRevision({ ...resolved, impactToken })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  expect(hook).toHaveBeenCalledTimes(1)
  expect(db.advanceLifecycleVersion).not.toHaveBeenCalled()
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('nested media retains its row identity, rejects source changes and hides restricted targets', async () => {
  const id = createArrayItemId()
  const assetId = createDocumentId()
  const { api, db, resolved, definition, storedSourceVersion } = fixture(true, { gallery: [{ id, image: { model: 'assets', assetId } }] })
  definition.fields.push({ name: 'gallery', path: 'gallery', localized: true, type: 'array', fields: [
    { name: 'image', type: 'assetUsage', path: 'gallery[].image', localized: true, dataType: 'json', relationTo: 'assets', required: true },
  ] })
  db.getLifecycleSnapshots = async () => [{ id: assetId, working: { data: {} }, locales: [] }]
  const issue = { field: `gallery[${id}].image`, code: 'MEDIA_UNAVAILABLE', locale: 'pl' }
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([issue])
  const restricted = { ...resolved, context: { actor: { type: 'user' }, authorization: { permissions: [] } } }
  await expect(api.previewRevisionRestore(restricted)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  db.media.findObject.mockResolvedValue({ id: assetId, state: 'ready', kind: 'image', objectKey: 'one' })
  const preview = await api.previewRevisionRestore(resolved)
  expect(preview.issues).toEqual([])
  db.integrity = { lock: vi.fn(), lockModelReferences: vi.fn() }
  storedSourceVersion.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([issue])
  await expect(api.restoreRevision({ ...resolved, impactToken: preview.impactToken })).rejects.toMatchObject({ issues: [issue] })
  storedSourceVersion.mockRejectedValueOnce(new Error('private storage key'))
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([issue])
  db.media.retainedSources.mockResolvedValue([{ version: 'prior' }])
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([issue])
  db.media.retainedSources.mockResolvedValue([])
  db.media.findObject.mockResolvedValue({ id: assetId, state: 'ready', kind: 'image', objectKey: 'two' })
  await expect(api.restoreRevision({ ...resolved, impactToken: preview.impactToken })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  expect(db.advanceLifecycleVersion).not.toHaveBeenCalled()
  expect(db.insertRevision).not.toHaveBeenCalled()
})

test('shared scope is explicit; a removed optional relationship can be cleared', async () => {
  const { api, db, resolved, definition } = fixture(true, { related: createDocumentId() })
  definition.fields.push({ name: 'related', path: 'related', type: 'relationship', dataType: 'relationship', localized: true, relationTo: 'article' })
  db.getLifecycleSnapshots = async () => []
  expect((await api.previewRevisionRestore(resolved)).issues).toMatchObject([{ field: 'related', code: 'REFERENCE_UNAVAILABLE' }])
  const input = { ...resolved, includeShared: true, replacements: { ...resolved.replacements, related: null } }
  const preview = await api.previewRevisionRestore(input)
  expect(preview.changes.some(change => change.scope.shared && change.path[0].name === 'code')).toBe(true)
  expect(await api.restoreRevision({ ...input, impactToken: preview.impactToken })).toMatchObject({ code: 'Old shared' })
  expect(db.insertRevision.mock.calls[0][0].snapshot.related).toBeNull()
})

test('a removed nested field identifies the stored row without disclosing the value', async () => {
  const id = createArrayItemId()
  const { api, resolved, definition } = fixture(true, { rows: [{ id, retired: 'private value' }] })
  definition.fields.push({ name: 'rows', path: 'rows', localized: true, type: 'array', fields: [] })
  const preview = await api.previewRevisionRestore(resolved)
  expect(preview.issues).toMatchObject([{ field: `rows[${id}].retired`, locale: 'pl' }])
  expect(JSON.stringify(preview)).not.toContain('private value')
})

test('a schema change invalidates confirmation and disabled restore blocks preview', async () => {
  const { api, resolved, definition, db } = fixture()
  const { impactToken } = await api.previewRevisionRestore(resolved)
  definition.fields[0].maxLength = 100
  await expect(api.restoreRevision({ ...resolved, impactToken })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  delete definition.fields[0].maxLength
  Object.defineProperty(definition.fields[0], 'requiredWhen', { value: () => false })
  await expect(api.restoreRevision({ ...resolved, impactToken })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  definition.lifecycle.actions = { update: false }
  await expect(api.previewRevisionRestore(resolved)).rejects.toMatchObject({ code: 'LIFECYCLE_ACTION_DISABLED' })
  expect(db.insertOperationRecord).not.toHaveBeenCalled()
})

test('commit rechecks unique ownership including Trash, access, version and confirmation scope', async () => {
  const { api, db, resolved, definition, document } = fixture()
  const { impactToken } = await api.previewRevisionRestore(resolved)
  const confirmed = { ...resolved, impactToken }
  expect(db.findDocuments).toHaveBeenCalledWith(expect.objectContaining({ locale: 'pl', includeTrash: true }))
  await expect(api.restoreRevision({ ...confirmed, includeShared: true })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
  db.findDocuments.mockResolvedValue({ records: [{ id: 'hidden-owner' }] })
  const conflict = await api.previewRevisionRestore(resolved)
  expect(conflict.issues).toMatchObject([{ field: 'slug', locale: 'pl' }])
  expect(JSON.stringify(conflict)).not.toContain('hidden-owner')
  await expect(api.restoreRevision(confirmed)).rejects.toMatchObject({ code: 'UNIQUE_CONFLICT' })
  definition.access = { update: () => false }
  await expect(api.restoreRevision(confirmed)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  document.version++
  await expect(api.restoreRevision(confirmed)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
  expect(db.advanceLifecycleVersion).not.toHaveBeenCalled()
  expect(db.insertRevision).not.toHaveBeenCalled()
  expect(db.insertOperationRecord).not.toHaveBeenCalled()
})
