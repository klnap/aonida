import { describe, expect, it } from 'vite-plus/test'
import { compileWhere } from '../content/query.js'
import { matchesRecordCondition, mergeRecordPatch, resolveRecordAccessRule } from './record-access.js'
import { createModelOperations } from '../../aonida/src/execution/model-operations.js'
import type { CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { DatabaseAdapter, DatabaseFindResult, DatabaseOperations } from "aonida/database"
import type { HumanActor } from 'aonida/contracts/actor'
import type { EmailService } from 'aonida/email'
import { FieldRegistry, registerBuiltinFields } from 'aonida/models/registry'

const model: CompiledModel = {
  idPrefix: 'doc',
  id: 'articles', singleton: false, publishing: false, lifecycle: { drafts: false, revisions: false }, contentPublic: false, localization: 'none',
  fields: [
    { name: 'owner', path: 'owner', type: 'text', dataType: 'string', localized: false, required: true, unique: false, trackChanges: true },
    { name: 'status', path: 'status', type: 'text', dataType: 'string', localized: false, required: true, unique: false, trackChanges: true },
    { name: 'assignee', path: 'assignee', type: 'relationship', dataType: 'relationship', relationTo: 'users', localized: false, required: false, unique: false, trackChanges: true },
  ],
  access: {
    read: ({ user }) => user ? { owner: { eq: user.id } } : false,
    update: ({ user }) => user ? { owner: { eq: user.id } } : false,
    delete: false,
  },
}
const schema: CompiledSchema = { version: 1, models: [model] }
const actor: HumanActor = { type: 'user', id: 'user:alice', name: 'Alice', email: 'alice@example.test', superAdmin: false,
  roles: ['editors'], permissions: ['documents:read'] }
const context = { actor: { type: 'user' as const, id: actor.id }, authorization: { superAdmin: false, roles: ['editors'], permissions: actor.permissions } }
const fields = () => { const registry = new FieldRegistry(); registerBuiltinFields(registry); return registry }

describe('native record access', () => {
  it('composes user and relationship assignment rules as typed query conditions', () => {
    const assigned = resolveRecordAccessRule(({ user }) => user ? {
      or: [{ owner: { eq: user.id } }, { assignee: { eq: 'doc_01arz3ndektsv4rrffq69g5fav' } }],
    } : false, { operation: 'read', model: 'articles', user: { id: 'alice', roles: ['editors'], permissions: ['documents:read'], superAdmin: false } })
    expect(assigned).not.toBe(false)
    const predicate = compileWhere(model as never, assigned as never)
    expect(predicate).toEqual({ kind: 'or', predicates: [
      { kind: 'condition', path: ['owner'], localized: false, operator: 'eq', value: 'alice' },
      { kind: 'condition', path: ['assignee'], localized: false, operator: 'eq', value: 'doc_01arz3ndektsv4rrffq69g5fav' },
    ] })
    expect(matchesRecordCondition({ owner: 'bob', assignee: 'doc_01arz3ndektsv4rrffq69g5fav' }, assigned as never)).toBe(true)
    expect(matchesRecordCondition({ owner: 'bob', assignee: 'doc_01arz3ndektsv4rrffq69g5faw' }, assigned as never)).toBe(false)
  })

  it('prevents update escalation by checking both saved and proposed ownership', () => {
    const current = { owner: 'alice', nested: { state: 'draft' } }
    const proposed = mergeRecordPatch(current, { owner: 'bob', nested: { state: 'review' } })
    const ownerCondition = { owner: { eq: 'alice' } }
    expect(matchesRecordCondition(current, ownerCondition)).toBe(true)
    expect(matchesRecordCondition(proposed, ownerCondition)).toBe(false)
    expect(proposed.nested).toEqual({ state: 'review' })
  })

  it('rejects ownership reassignment before persistence and allows an authorized record update', async () => {
    let data: Record<string, unknown> = { owner: 'alice', status: 'draft' }
    const stored = () => ({ model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data, createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' })
    const operations = {
      async lockDocument() {}, async lockLifecycleDocument() { return 1 }, async advanceLifecycleVersion() { return 2 },
      async getDocument() { return stored() },
      async getLifecycleSnapshots(input: { ids: readonly string[] }) { return [{ id: input.ids[0]!, working: { data, createdAt: '', updatedAt: '' }, locales: [] }] },
      async updateDocument(input: { data: Record<string, unknown> }) { data = { ...data, ...input.data }; return stored() },
      async insertOperationRecord() {},
    }
    const localization = { read: async () => ({ initialized: true, defaultLocale: 'en', locales: [{ code: 'en', label: 'English', direction: 'ltr' as const }] }) }
    const connection = { ...operations, localization, integrity: { lock: async () => {}, lockModelReferences: async () => {}, replaceReferences: async () => {} } }
    const database = { documents: connection, localization, transaction: async (run: (connection: typeof operations) => Promise<unknown>) => run(connection) } as unknown as DatabaseAdapter
    const api = createModelOperations(schema, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    const denied = await api.update({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data: { owner: 'bob' }, context }).catch(error => error)
    expect(denied).toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(data.owner).toBe('alice')
    await api.update({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data: { status: 'review' }, context })
    expect(data).toEqual({ owner: 'alice', status: 'review' })
    const deleteDeniedSchema = { version: 1, models: [{ ...model, access: { ...model.access, delete: false } }] } as CompiledSchema
    expect(deleteDeniedSchema.models[0]!.access?.delete).toBe(false)
    const deleteApi = createModelOperations(deleteDeniedSchema, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    await expect(deleteApi.delete({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', context })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(data).toEqual({ owner: 'alice', status: 'review' })

    const trashedAt = '2025-01-02T00:00:00.000Z'
    const restoreModel = { ...model, access: { ...model.access, restore: false } }
    const restoreConnection = { integrity: {
      async lock() {},
      async lockModelReferences() {},
      async listTrash() { return { entries: [{ model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', trashedAt }], total: 1 } },
      async readTrashed() { return { id: 'doc_01arz3ndektsv4rrffq69g5fav', working: { ...stored(), data }, locales: [] } },
    } }
    const restoreDatabase = { documents: restoreConnection, transaction: async (run: (connection: typeof restoreConnection) => Promise<unknown>) => run(restoreConnection) } as unknown as DatabaseAdapter
    const restoreApi = createModelOperations({ version: 1, models: [restoreModel] }, [], restoreDatabase, undefined, undefined, fields(), undefined, {} as EmailService).api
    await expect(restoreApi.restoreTrash({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', trashedAt, context })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })

  it('preserves trusted direct ID comparisons without exposing raw target IDs to restricted readers', async () => {
    const queries: Parameters<DatabaseOperations['findDocuments']>[0][] = []
    const documents = { findDocuments: async (query: Parameters<DatabaseOperations['findDocuments']>[0]) => {
      queries.push(query)
      return { records: [], totalDocs: 0 }
    } }
    const api = createModelOperations({ version: 1, models: [{ ...model, access: {} }] }, [],
      { documents } as unknown as DatabaseAdapter, undefined, undefined, fields(), undefined, {} as EmailService).api
    const id = 'doc_01arz3ndektsv4rrffq69g5fav'
    const where = { assignee: { eq: id } }
    await api.count({ model: 'articles', where })
    expect(queries[0]?.where).toMatchObject({ kind: 'condition', path: ['assignee'], operator: 'eq', value: id })
    const restricted = { ...context, authorization: { ...context.authorization,
      permissions: ['documents:read', 'field.articles.assignee:read'] } }
    await expect(api.count({ model: 'articles', context: restricted, where: { not: where } }))
      .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(queries).toHaveLength(1)
  })

  it('checks nested grants under NOT and keeps the target policy separate from every', async () => {
    const queries: Parameters<DatabaseOperations['findDocuments']>[0][] = []
    const documents = { findDocuments: async (query: Parameters<DatabaseOperations['findDocuments']>[0]) => {
      queries.push(query)
      return { records: [], totalDocs: 0 }
    } }
    const source = { ...model, fields: [{ ...model.fields[2]!, hasMany: true }] }
    const target = { ...model, id: 'users', fields: model.fields.slice(0, 2) }
    const api = createModelOperations({ version: 1, models: [source, target] }, [], { documents } as unknown as DatabaseAdapter,
      undefined, undefined, fields(), undefined, {} as EmailService).api
    const where = { not: { assignee: { every: { status: { eq: 'active' } } } } }
    const permissions = ['documents:read', 'content:draft', 'model.users:read', 'field.articles.assignee:read']
    const restricted = { ...context, actor: { type: 'integration' as const, id: 'integration:reader' },
      authorization: { ...context.authorization, permissions, models: ['articles', 'users'] } }
    const count = () => api.count({ model: 'articles', context: restricted, where })
    await expect(count()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    permissions.push('field.users.status:read')
    restricted.authorization.models.pop()
    await expect(count()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(queries).toHaveLength(0)
    restricted.authorization.models.push('users')
    const draftGrant = permissions.indexOf('content:draft')
    permissions.splice(draftGrant, 1)
    await expect(count()).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    permissions.push('content:draft')
    const unrestrictedSource = { ...source, access: {} }
    const reader = createModelOperations({ version: 1, models: [unrestrictedSource, target] }, [], { documents } as unknown as DatabaseAdapter,
      undefined, undefined, fields(), undefined, {} as EmailService).api
    await reader.count({ model: 'articles', context: restricted, where })
    expect(queries[0]?.where).toMatchObject({ kind: 'not', predicates: [{ kind: 'reference', quantifier: 'every', visibility: { access: false } }] })
    const legacy = { ...restricted, authorization: { ...restricted.authorization, unrestrictedSecretFields: true as const,
      permissions: ['documents:read', 'model.users:read'] } }
    await reader.count({ model: 'articles', context: legacy, where })
    await expect(reader.count({ model: 'articles', context: { ...legacy, authorization: {
      ...legacy.authorization, models: ['articles'],
    } }, where })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })

  it('passes record conditions to the database before pagination and count', async () => {
    const queries: Parameters<DatabaseOperations['findDocuments']>[0][] = []
    const result: DatabaseFindResult = { records: [], totalDocs: 0 }
    const documents = { findDocuments: async (query: Parameters<DatabaseOperations['findDocuments']>[0]) => { queries.push(query); return result } }
    const database = { documents } as unknown as DatabaseAdapter
    const api = createModelOperations(schema, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    const list = await api.find({ model: 'articles', context, where: { status: { eq: 'draft' } }, pagination: { page: 2, limit: 1, total: true } })
    expect(list.pagination && list.pagination.total?.items).toBe(0)
    expect(queries[0]).toMatchObject({ offset: 1, limit: 1, where: { kind: 'and' } })
    expect(queries[0]!.where).toEqual({ kind: 'and', predicates: [
      { kind: 'condition', path: ['status'], localized: false, operator: 'eq', value: 'draft' },
      { kind: 'condition', path: ['owner'], localized: false, operator: 'eq', value: 'alice' },
    ] })
    await api.count({ model: 'articles', context })
    expect(queries[1]!.where).toEqual({ kind: 'condition', path: ['owner'], localized: false, operator: 'eq', value: 'alice' })
    const before = queries.length
    await api.find({ model: 'articles', context: { actor: { type: 'user', id: 'user:bob' }, authorization: { superAdmin: false, roles: [], permissions: [] } } })
    expect(queries).toHaveLength(before + 1)
    expect(queries[2]!.where).toEqual({ kind: 'condition', path: ['owner'], localized: false, operator: 'eq', value: 'bob' })
  })

  it('fails closed without a trusted user and preserves unrestricted models', async () => {
    const deniedModel = { ...model, access: { read: false } }
    let queries = 0
    const database = { documents: { findDocuments: async () => { queries++; return { records: [], totalDocs: 0 } } } } as unknown as DatabaseAdapter
    const denied = createModelOperations({ version: 1, models: [deniedModel] }, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    expect(await denied.count({ model: 'articles', context })).toBe(0)
    expect(queries).toBe(0)
    const { access: _access, ...unrestricted } = model
    const open = createModelOperations({ version: 1, models: [unrestricted] }, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    await open.count({ model: 'articles', context })
    expect(queries).toBe(1)
  })

  it('keeps localized record rules in Trash filtering and restores against every stored locale', async () => {
    const localizedModel: CompiledModel = {
      ...model, localization: 'document',
      fields: [{ name: 'owner', path: 'owner', type: 'text', dataType: 'string', localized: true, required: true, unique: false, trackChanges: true }],
      access: { read: ({ user }) => user ? { owner: { eq: user.id } } : false, restore: ({ user }) => user ? { owner: { eq: user.id } } : false },
    }
    let captured: Parameters<NonNullable<DatabaseOperations['integrity']>['listTrash']>[0] | undefined
    const trashedAt = '2025-01-02T00:00:00.000Z'
    const connection = {
      localization: { read: async () => ({ initialized: true, defaultLocale: 'en', locales: [{ code: 'en', label: 'English', direction: 'ltr' as const }] }) },
      integrity: {
        async listTrash(input: Parameters<NonNullable<DatabaseOperations['integrity']>['listTrash']>[0]) {
          captured = input
          return { entries: [{ model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', trashedAt }], total: 1 }
        },
        async readTrashed() { return undefined },
        async lock() {},
        async lockModelReferences() {},
      },
    }
    const database = { documents: connection } as unknown as DatabaseAdapter
    const api = createModelOperations({ version: 1, models: [localizedModel] }, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    await api.listTrash({ model: 'articles', context })
    expect(captured?.recordWhereByModel).toEqual([{ model: 'articles', where: { kind: 'condition', path: ['owner'], localized: true, operator: 'eq', value: 'alice' } }])

    const restoreConnection = {
      ...connection,
      integrity: {
        ...connection.integrity,
        async readTrashed() {
          return { id: 'doc_01arz3ndektsv4rrffq69g5fav', working: { model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data: {}, createdAt: '', updatedAt: '' },
            locales: [{ locale: 'en', working: { model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', locale: 'en', parentId: 'doc_01arz3ndektsv4rrffq69g5fav', data: { owner: 'bob' }, createdAt: '', updatedAt: '' } }] }
        },
      },
    }
    const restoreApi = createModelOperations({ version: 1, models: [localizedModel] }, [], {
      documents: restoreConnection, transaction: async (run: (tx: typeof restoreConnection) => Promise<unknown>) => run(restoreConnection),
    } as unknown as DatabaseAdapter,
      undefined, undefined, fields(), undefined, {} as EmailService).api
    await expect(restoreApi.restoreTrash({ model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', trashedAt, context })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })

  it('blocks activity and document diagnostics for records outside the read condition', async () => {
    const database = { documents: { findDocuments: async () => ({ records: [], totalDocs: 0 }) } } as unknown as DatabaseAdapter
    const api = createModelOperations(schema, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    const deniedContext = { actor: { type: 'user' as const, id: 'user:bob' }, authorization: { superAdmin: false, roles: [], permissions: [] } }
    const target = { model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', context: deniedContext }
    await expect(api.findActivity({ resourceType: 'document', resourceModel: target.model, resourceId: target.id, context: deniedContext })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.inspectQuality({ ...target, stage: 'draft' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.inspectDependencies({ ...target, stage: 'draft', direction: 'incoming' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    await expect(api.previewImpact({ ...target, operation: 'restore' })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
  })

  it('rejects relationship assignment when the target is not readable', async () => {
    const targetId = 'doc_01arz3ndektsv4rrffq69g5faw'
    const article = { ...model, fields: model.fields.map(field => field.name === 'assignee' ? { ...field, relationTo: 'users' } : field) }
    const users: CompiledModel = { ...model, id: 'users', fields: [model.fields[0]!], access: { read: ({ user }) => user ? { owner: { eq: user.id } } : false } }
    const relatedSchema: CompiledSchema = { version: 1, models: [article, users] }
    let data: Record<string, unknown> = { owner: 'alice', status: 'draft', assignee: null }
    const record = () => ({ model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data, createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z' })
    const connection = {
      async lockDocument() {}, async lockLifecycleDocument() { return 1 }, async advanceLifecycleVersion() { return 2 }, async getDocument() { return record() },
      async updateDocument(input: { data: Record<string, unknown> }) { data = { ...data, ...input.data }; return record() },
      async findDocuments() { return { records: [], totalDocs: 0 } }, async insertOperationRecord() {},
      integrity: { async lock() {}, async lockModelReferences() {} },
      localization: { async read() { return { initialized: true, defaultLocale: 'en', locales: [{ code: 'en', label: 'English', direction: 'ltr' as const }] } } },
    }
    const database = { documents: connection, transaction: async (run: (tx: typeof connection) => Promise<unknown>) => {
      const before = data
      try { return await run(connection) } catch (error) { data = before; throw error }
    } } as unknown as DatabaseAdapter
    const api = createModelOperations(relatedSchema, [], database, undefined, undefined, fields(), undefined, {} as EmailService).api
    const withoutTargetGrant = { ...context, authorization: { ...context.authorization, permissions: ['model.articles:update'] } }
    await expect(api.update({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data: { assignee: targetId }, context: withoutTargetGrant })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(data.assignee).toBeNull()
    const targetReadButUnmatched = { ...context, authorization: { ...context.authorization, permissions: ['model.articles:update', 'model.users:read'] } }
    await expect(api.update({ expectedVersion: 1, model: 'articles', id: 'doc_01arz3ndektsv4rrffq69g5fav', data: { assignee: targetId }, context: targetReadButUnmatched })).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
    expect(data.assignee).toBeNull()
  })

  it('preserves the protected Super Admin bypass for model record conditions', () => {
    expect(resolveRecordAccessRule(false, { operation: 'delete', model: 'articles', user: {
      id: 'owner', roles: [], permissions: [], superAdmin: true,
    } })).toBe(true)
  })
})
