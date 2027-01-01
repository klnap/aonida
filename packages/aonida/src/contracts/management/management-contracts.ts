// Pure data: the transport request schemas shared by the HTTP validator, OpenAPI and the local MCP server.
// Its only import is the dependency-free permission vocabulary, so clients load it without the application services.

export const localeCodeSchema = { type: 'string', minLength: 2, maxLength: 128 } as const
const policySchema = {
  oneOf: [
    { type: 'object', properties: { mode: { const: 'all' } }, required: ['mode'], additionalProperties: false },
    { type: 'object', properties: { mode: { const: 'selected' }, locales: { type: 'array', minItems: 1, uniqueItems: true, items: localeCodeSchema } }, required: ['mode', 'locales'], additionalProperties: false },
  ],
} as const
const expectedVersionSchema = { type: 'integer', minimum: 1 } as const
const campaignId = { type: 'string', format: 'uuid', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' } as const
const campaignSource = { oneOf: [
  { type: 'object', properties: { kind: { enum: ['new', 'published', 'draft'] } }, required: ['kind'], additionalProperties: false },
  { type: 'object', properties: { kind: { const: 'revision' }, revisionId: { type: 'string', pattern: '^rev_[0-9a-hjkmnp-tv-z]{26}$' } },
    required: ['kind', 'revisionId'], additionalProperties: false },
  { type: 'object', properties: { kind: { const: 'checkpoint' }, releaseId: campaignId, memberId: campaignId, version: expectedVersionSchema },
    required: ['kind', 'releaseId', 'memberId', 'version'], additionalProperties: false },
] } as const
const impactTokenSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' } as const
const localizedDataSchema = { type: 'object', additionalProperties: true } as const
const jobScheduleName = { type: 'string', pattern: '^[a-z][a-z0-9._-]{1,119}$' } as const
const contentReleaseEntriesSchema = { type: 'array', maxItems: 100, items: { type: 'object', properties: {
  model: { type: 'string', minLength: 1, maxLength: 100 }, documentId: { type: 'string', minLength: 1, maxLength: 100 }, operation: { enum: ['publish', 'unpublish'] },
  locales: { type: 'array', maxItems: 100, uniqueItems: true, items: localeCodeSchema }, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' },
  revisionIds: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', pattern: '^rev_[0-9a-hjkmnp-tv-z]{26}$' } },
}, required: ['model', 'documentId', 'operation', 'locales', 'expectedVersion', 'includeShared'], additionalProperties: false } } as const
const jobScheduleCommon = { name: jobScheduleName, input: {}, timeZone: { type: 'string', minLength: 1, maxLength: 100 }, overlap: { enum: ['allow', 'skip'] } } as const

/** Shared transport request schemas. The HTTP adapter validates against these same definitions. */
const tagId = { type: 'string', pattern: '^tag_[0-7][0-9a-hjkmnp-tv-z]{25}$' }
const tagIds = { type: 'array', items: tagId, maxItems: 50 }
const resourceId = { type: 'string', minLength: 1, maxLength: 90 }
const tagResource = { model: { type: 'string', maxLength: 128 }, locale: localeCodeSchema }
const tagResources = { ...tagResource, documentIds: { type: 'array', items: resourceId, minItems: 1, maxItems: 100 } }
const tagParent = { oneOf: [tagId, { type: 'null' }] }
const tagMetadata = { name: { type: 'string', minLength: 1, maxLength: 100 }, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  description: { oneOf: [{ type: 'string', maxLength: 1000 }, { type: 'null' }] } }
const tagAction = (action: string, properties: Record<string, unknown>, ...required: string[]) => ({
  type: 'object', properties: { action: { const: action }, ...properties }, required: ['action', ...required], additionalProperties: false,
})
export const managementInputSchemas = {
  tags: { oneOf: [
    tagAction('list', { search: { type: 'string', maxLength: 100 }, pagination: { oneOf: [
      { type: 'boolean' },
      { type: 'object', additionalProperties: false, properties: { mode: { const: 'page' }, page: { type: 'integer', minimum: 1, maximum: 100000 }, limit: { type: 'integer', minimum: 1, maximum: 500 }, total: { type: 'boolean' } } },
      { type: 'object', required: ['mode'], additionalProperties: false, properties: { mode: { const: 'cursor' }, before: { type: 'string' }, after: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 }, total: { type: 'boolean' } } },
    ] } }),
    tagAction('read', { id: tagId }, 'id'),
    tagAction('create', { ...tagMetadata, parentId: tagParent }, 'name', 'color'),
    tagAction('update', { ...tagMetadata, id: tagId }, 'id', 'name', 'color'),
    tagAction('move', { id: tagId, parentId: tagParent, expectedParentId: tagParent }, 'id', 'parentId'),
    tagAction('delete', { id: tagId, mode: { enum: ['branch','promote'] } }, 'id'),
    tagAction('merge', { ids: { ...tagIds, minItems: 1 }, targetId: tagId }, 'ids', 'targetId'),
    tagAction('assigned', tagResources, 'model', 'documentIds'),
    tagAction('assign', { ...tagResources, ids: { ...tagIds, minItems: 1 }, requestId: { type:'string', pattern:'^[0-9]{13}:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' } }, 'model', 'documentIds', 'ids'),
    tagAction('remove', { ...tagResources, ids: { ...tagIds, minItems: 1 } }, 'model', 'documentIds', 'ids'),
    tagAction('undo', { receipt: { type:'string', format:'uuid' } }, 'receipt'),
    tagAction('replace', { ...tagResource, documentId: resourceId, ids: tagIds, expectedIds: tagIds }, 'model', 'documentId', 'ids', 'expectedIds'),
  ] },
  localeCreate: { type: 'object', properties: { code: localeCodeSchema, label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, group: { anyOf: [{ type: 'string', minLength: 1, maxLength: 120 }, { type: 'null' }] }, fallback: { anyOf: [localeCodeSchema, { type: 'null' }] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, required: ['code'], additionalProperties: false },
  localeUpdate: { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, group: { anyOf: [{ type: 'string', minLength: 1, maxLength: 120 }, { type: 'null' }] }, fallback: { anyOf: [localeCodeSchema, { type: 'null' }] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, minProperties: 1, additionalProperties: false },
  defaultLocale: { type: 'object', properties: { code: localeCodeSchema }, required: ['code'], additionalProperties: false },
  modelLocalePolicyUpdate: { type: 'object', properties: { policy: policySchema, expectedPolicy: policySchema }, required: ['policy', 'expectedPolicy'], additionalProperties: false },
  modelLocalePolicyReset: { type: 'object', properties: { expectedPolicy: policySchema }, required: ['expectedPolicy'], additionalProperties: false },
  documentCreate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema }, required: ['data'], additionalProperties: false },
  documentCreateLocale: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema }, required: ['locale', 'data'], additionalProperties: false },
  documentUpdate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema, scope: { enum: ['shared', 'localized'] }, selectionMappingKeys: { type: 'array', maxItems: 128, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 512 } }, selectionMappings: { type: 'array', maxItems: 128, items: { type: 'object', properties: { key: { type: 'string', minLength: 1, maxLength: 512 }, threadId: { type: 'string', format: 'uuid' }, selection: { anyOf: [{ type: 'null' }, { type: 'object', properties: { start: { type: 'object', properties: { blockId: { type: 'string', minLength: 1, maxLength: 128 }, offset: { type: 'integer', minimum: 0 } }, required: ['blockId', 'offset'], additionalProperties: false }, end: { type: 'object', properties: { blockId: { type: 'string', minLength: 1, maxLength: 128 }, offset: { type: 'integer', minimum: 0 } }, required: ['blockId', 'offset'], additionalProperties: false }, quote: { type: 'string', minLength: 1, maxLength: 2048 }, before: { type: 'string', maxLength: 32 }, after: { type: 'string', maxLength: 32 } }, required: ['start', 'end', 'quote', 'before', 'after'], additionalProperties: false }] } }, required: ['key', 'threadId', 'selection'], additionalProperties: false } } }, required: ['data'], additionalProperties: false },
  documentPublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentUnpublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentPublishAll: { type: 'object', properties: { expectedVersion: expectedVersionSchema, confirmShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  revisionRestore: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' } }, required: ['expectedVersion'], additionalProperties: false },
  documentTrash: { type: 'object', properties: { expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['impactToken'], additionalProperties: false },
  trashRestore: { type: 'object', properties: { trashedAt: { type: 'string', format: 'date-time' }, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['trashedAt', 'impactToken'], additionalProperties: false },
  documentDeleteLocale: { type: 'object', properties: { expectedVersion: expectedVersionSchema }, additionalProperties: false },
  mediaUpdate: { type: 'object', properties: { data: localizedDataSchema, expectedUpdatedAt: { type: 'string', format: 'date-time' } }, required: ['data', 'expectedUpdatedAt'], additionalProperties: false },
  mediaRetirementRevalidate: { type: 'object', properties: { scope: { const: 'media.permanent-delete' }, expectedVersion: expectedVersionSchema,
    expectedSourceVersion: { type: 'string', pattern: '^[a-f0-9]{64}$' }, impactToken: impactTokenSchema },
    required: ['scope', 'expectedVersion', 'impactToken'], additionalProperties: false },
  mediaRetirementConfirm: { type: 'object', properties: { scope: { const: 'media.permanent-delete' }, expectedVersion: expectedVersionSchema,
    expectedSourceVersion: { type: 'string', pattern: '^[a-f0-9]{64}$' }, impactToken: impactTokenSchema, confirm: { const: true } },
    required: ['scope', 'expectedVersion', 'impactToken', 'confirm'], additionalProperties: false },
  mediaDelete: { type: 'object', properties: {}, additionalProperties: false },
  translation: { type: 'object', properties: { sourceLocale: localeCodeSchema, targetLocale: localeCodeSchema, field: { type: 'string', minLength: 1, maxLength: 128 }, fields: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } }, overwrite: { type: 'boolean' } }, required: ['sourceLocale', 'targetLocale'], additionalProperties: false },
  credentialCreate: { type: 'object', properties: {
    kind: { enum: ['secret', 'publishable'] },
    name: { type: 'string', minLength: 1, maxLength: 32 },
    expiresInDays: { anyOf: [{ type: 'integer', minimum: 1, maximum: 365 }, { type: 'null' }] },
    permissions: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: { type: 'string', minLength: 3, maxLength: 256, pattern: '^[a-z][a-zA-Z0-9._-]*:[a-z][a-zA-Z0-9-]*$' } },
    models: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 100 } }] },
    locales: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: localeCodeSchema }] },
    contentGrants: { type: 'array', maxItems: 100, items: { type: 'object', properties: {
      model: { type: 'string', minLength: 1, maxLength: 100 },
      locales: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: localeCodeSchema }] },
      operations: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['find', 'findOne', 'findById', 'singleton', 'count'] } },
      fields: { type: 'array', maxItems: 500, items: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 256 }, read: { type: 'boolean' }, filter: { type: 'boolean' }, sort: { type: 'boolean' }, search: { type: 'boolean' } }, required: ['path', 'read', 'filter', 'sort', 'search'], additionalProperties: false } },
    }, required: ['model', 'locales', 'operations', 'fields'], additionalProperties: false } },
    fieldGrants: { type: 'array', maxItems: 100, items: { type: 'object', properties: {
      model: { type: 'string', minLength: 1, maxLength: 100 },
      fields: { type: 'array', maxItems: 500, items: { type: 'object', properties: {
        path: { type: 'string', minLength: 1, maxLength: 256 }, read: { type: 'boolean' }, write: { type: 'boolean' },
      }, required: ['path', 'read', 'write'], additionalProperties: false } },
    }, required: ['model', 'fields'], additionalProperties: false } },
  }, required: ['name', 'expiresInDays', 'permissions', 'models', 'locales'], additionalProperties: false },
  credentialUpdate: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    expiresInDays: { anyOf: [{ type: 'integer', minimum: 1, maximum: 365 }, { type: 'null' }] },
    permissions: { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: { type: 'string', minLength: 3, maxLength: 256, pattern: '^[a-z][a-zA-Z0-9._-]*:[a-z][a-zA-Z0-9-]*$' } },
    models: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 100 } }] },
    locales: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: localeCodeSchema }] },
    contentGrants: { type: 'array', maxItems: 100, items: { type: 'object', properties: {
      model: { type: 'string', minLength: 1, maxLength: 100 },
      locales: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: localeCodeSchema }] },
      operations: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: ['find', 'findOne', 'findById', 'singleton', 'count'] } },
      fields: { type: 'array', maxItems: 500, items: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 256 }, read: { type: 'boolean' }, filter: { type: 'boolean' }, sort: { type: 'boolean' }, search: { type: 'boolean' } }, required: ['path', 'read', 'filter', 'sort', 'search'], additionalProperties: false } },
    }, required: ['model', 'locales', 'operations', 'fields'], additionalProperties: false } },
    fieldGrants: { type: 'array', maxItems: 100, items: { type: 'object', properties: {
      model: { type: 'string', minLength: 1, maxLength: 100 },
      fields: { type: 'array', maxItems: 500, items: { type: 'object', properties: {
        path: { type: 'string', minLength: 1, maxLength: 256 }, read: { type: 'boolean' }, write: { type: 'boolean' },
      }, required: ['path', 'read', 'write'], additionalProperties: false } },
    }, required: ['model', 'fields'], additionalProperties: false } },
  }, required: ['name', 'expiresInDays', 'permissions', 'models', 'locales'], additionalProperties: false },
  roleCreate: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', maxLength: 1000 },
    permissions: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } },
  }, required: ['name', 'permissions'], additionalProperties: false },
  roleUpdate: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', maxLength: 1000 },
    permissions: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } },
    expectedVersion: expectedVersionSchema,
  }, required: ['name', 'permissions', 'expectedVersion'], additionalProperties: false },
  roleAssignments: { type: 'object', properties: {
    roleIds: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
  }, required: ['roleIds'], additionalProperties: false },
  userUpdate: { type: 'object', properties: {
    expectedVersion: expectedVersionSchema,
    firstName: { type: 'string', maxLength: 120 },
    lastName: { type: 'string', maxLength: 120 },
    profile: { type: 'object', additionalProperties: true },
  }, required: ['expectedVersion', 'firstName', 'lastName', 'profile'], additionalProperties: false },
  accountProfileUpdate: { type: 'object', properties: {
    expectedVersion: expectedVersionSchema,
    firstName: { type: 'string', maxLength: 120 },
    lastName: { type: 'string', maxLength: 120 },
    profile: { type: 'object', additionalProperties: true },
  }, required: ['expectedVersion', 'firstName', 'lastName', 'profile'], additionalProperties: false },
  userStatus: { type: 'object', properties: { expectedVersion: expectedVersionSchema, status: { enum: ['active', 'inactive'] } }, required: ['expectedVersion', 'status'], additionalProperties: false },
  teamCreate: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, description: { type: 'string', maxLength: 1000 } }, required: ['name'], additionalProperties: false },
  teamUpdate: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, description: { type: 'string', maxLength: 1000 }, expectedVersion: expectedVersionSchema }, required: ['name', 'description', 'expectedVersion'], additionalProperties: false },
  teamMembershipChange: { type: 'object', properties: {
    addUserIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    removeUserIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
  }, required: ['addUserIds', 'removeUserIds'], additionalProperties: false },
  userTeamMembershipChange: { type: 'object', properties: {
    addTeamIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    removeTeamIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
  }, required: ['addTeamIds', 'removeTeamIds'], additionalProperties: false },
  bulkUserRoleChange: { type: 'object', properties: {
    userIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    addRoleIds: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    removeRoleIds: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
  }, required: ['userIds', 'addRoleIds', 'removeRoleIds'], additionalProperties: false },
  bulkUserMembershipChange: { type: 'object', properties: {
    add: { type: 'array', maxItems: 100, items: { type: 'object', properties: { userId: { type: 'string', minLength: 1, maxLength: 128 }, teamId: { type: 'string', minLength: 1, maxLength: 128 } }, required: ['userId', 'teamId'], additionalProperties: false } },
    remove: { type: 'array', maxItems: 100, items: { type: 'object', properties: { userId: { type: 'string', minLength: 1, maxLength: 128 }, teamId: { type: 'string', minLength: 1, maxLength: 128 } }, required: ['userId', 'teamId'], additionalProperties: false } },
  }, required: ['add', 'remove'], additionalProperties: false },
  teamRoleChange: { type: 'object', properties: {
    addRoleIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    removeRoleIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
  }, required: ['addRoleIds', 'removeRoleIds'], additionalProperties: false },
  invitationCreate: { type: 'object', properties: { email: { type: 'string', minLength: 3, maxLength: 254 }, roleIds: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } }, teamIds: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } }, expiresInDays: { type: 'integer', minimum: 1, maximum: 30 } }, required: ['email', 'expiresInDays'], additionalProperties: false },
  invitationAccept: { type: 'object', properties: { token: { type: 'string', pattern: '^[a-f0-9]{64}$' }, firstName: { type: 'string', minLength: 1, maxLength: 120 }, lastName: { type: 'string', minLength: 1, maxLength: 120 }, password: { type: 'string', minLength: 15, maxLength: 128 } }, required: ['token', 'firstName', 'lastName', 'password'], additionalProperties: false },
  outboxRetry: { type: 'object', properties: { eventId: { type: 'string', pattern: '^[0-9a-fA-F-]{36}$' }, target: { type: 'string', pattern: '^[\\w.-]{1,80}$' } }, required: ['eventId', 'target'], additionalProperties: false },
  jobAction: { type: 'object', properties: {}, additionalProperties: false },
  schedulingSettingsUpdate: { type: 'object', properties: { defaultTimeZone: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['defaultTimeZone'], additionalProperties: false },
  jobScheduleCreate: { oneOf: [
    { type: 'object', properties: { ...jobScheduleCommon, everyMs: { type: 'integer', minimum: 1000, maximum: 31536000000 } }, required: ['name', 'input', 'everyMs'], additionalProperties: false },
    { type: 'object', properties: { ...jobScheduleCommon, cron: { type: 'string', minLength: 1, maxLength: 120 } }, required: ['name', 'input', 'cron'], additionalProperties: false },
  ] },
  jobScheduleUpdate: { type: 'object', properties: { input: {}, everyMs: { type: 'integer', minimum: 1000, maximum: 31536000000 }, cron: { type: 'string', minLength: 1, maxLength: 120 }, timeZone: { type: 'string', minLength: 1, maxLength: 100 }, overlap: { enum: ['allow', 'skip'] } }, minProperties: 1, additionalProperties: false },
  jobScheduleActive: { type: 'object', properties: { active: { type: 'boolean' } }, required: ['active'], additionalProperties: false },
  publicationScheduleCreate: { type: 'object', properties: {
    action: { enum: ['publish', 'unpublish'] }, locales: { type: 'array', maxItems: 100, uniqueItems: true, items: localeCodeSchema },
    startsAt: { type: 'string', format: 'date-time' }, endsAt: { type: 'string', format: 'date-time' },
    timeZone: { type: 'string', minLength: 1, maxLength: 100 }, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' },
    impactTokens: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { locale: localeCodeSchema, token: impactTokenSchema }, required: ['token'], additionalProperties: false } },
  }, required: ['action', 'locales', 'startsAt', 'timeZone', 'expectedVersion', 'includeShared', 'impactTokens'], additionalProperties: false },
  publicationScheduleUpdate: { type: 'object', properties: { expectedVersion: expectedVersionSchema, startsAt: { type: 'string', format: 'date-time' }, endsAt: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] } }, required: ['expectedVersion'], minProperties: 2, additionalProperties: false },
  publicationScheduleAction: { type: 'object', properties: { expectedVersion: expectedVersionSchema }, required: ['expectedVersion'], additionalProperties: false },
  contentReleaseCreate: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 160 }, description: { type: 'string', maxLength: 2000 },
    entries: contentReleaseEntriesSchema,
  }, required: ['name', 'entries'], additionalProperties: false },
  contentReleaseUpdate: { type: 'object', properties: {
    expectedVersion: expectedVersionSchema, name: { type: 'string', minLength: 1, maxLength: 160 }, description: { type: 'string', maxLength: 2000 },
    entries: contentReleaseEntriesSchema,
  }, required: ['expectedVersion', 'name', 'entries'], additionalProperties: false },
  contentReleaseAction: { type: 'object', properties: { expectedVersion: expectedVersionSchema }, required: ['expectedVersion'], additionalProperties: false },
  contentReleaseCampaign: { oneOf: [
    { type: 'object', properties: {
      action: { const: 'add' }, expectedVersion: expectedVersionSchema,
      model: { type: 'string', minLength: 1, maxLength: 100 }, documentId: { type: 'string', minLength: 1, maxLength: 100 },
      scope: { enum: ['document', 'shared', 'locale'] }, locale: localeCodeSchema, from: campaignSource,
    }, required: ['action', 'expectedVersion', 'model', 'scope'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'read' }, memberId: campaignId, version: expectedVersionSchema },
      required: ['action', 'memberId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'history' }, memberId: campaignId, before: expectedVersionSchema },
      required: ['action', 'memberId'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'patch' }, memberId: campaignId, expectedMemberVersion: expectedVersionSchema,
      patch: { type: 'object', maxProperties: 100, additionalProperties: true }, intent: { enum: ['publish', 'withdraw'] } },
      required: ['action', 'memberId', 'expectedMemberVersion', 'patch'], additionalProperties: false },
    { type: 'object', properties: { action: { const: 'discard' }, memberId: campaignId, expectedMemberVersion: expectedVersionSchema, expectedVersion: expectedVersionSchema },
      required: ['action', 'memberId', 'expectedMemberVersion', 'expectedVersion'], additionalProperties: false },
  ] },
  contentReleaseSchedule: { type: 'object', properties: { expectedVersion: expectedVersionSchema, at: { type: 'string', format: 'date-time' }, timeZone: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['expectedVersion', 'at', 'timeZone'], additionalProperties: false },
  configurationPlan: { type: 'object', properties: { configuration: { type: 'object', additionalProperties: true } }, required: ['configuration'], additionalProperties: false },
  configurationApply: { type: 'object', properties: { plan: { type: 'object', additionalProperties: true } }, required: ['plan'], additionalProperties: false },
  collectionChange: { type: 'object', properties: { ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', maxLength: 90 } }, change: { type: 'object', additionalProperties: true }, token: { type: 'string', maxLength: 512 }, confirmShared: { type: 'boolean' } }, required: ['ids', 'change'], additionalProperties: false },
  redirectCreate: { type: 'object', properties: { scopeKey: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$' }, sourcePath: { type: 'string', minLength: 1, maxLength: 4096 }, destinationPath: { type: 'string', minLength: 1, maxLength: 4096 }, statusCode: { enum: [301, 302] }, enabled: { type: 'boolean' }, notes: { type: 'string', maxLength: 2000 } }, required: ['scopeKey', 'sourcePath', 'destinationPath', 'statusCode', 'enabled'], additionalProperties: false },
  redirectUpdate: { type: 'object', properties: { sourcePath: { type: 'string', minLength: 1, maxLength: 4096 }, destinationPath: { type: 'string', minLength: 1, maxLength: 4096 }, statusCode: { enum: [301, 302] }, enabled: { type: 'boolean' }, notes: { type: 'string', maxLength: 2000 }, expectedUpdatedAt: { type: 'string', format: 'date-time' } }, required: ['sourcePath', 'destinationPath', 'statusCode', 'enabled', 'expectedUpdatedAt'], additionalProperties: false },
  redirectScopeCreate: { type: 'object', properties: { key: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,62}$' }, name: { type: 'string', minLength: 1, maxLength: 120 }, description: { type: 'string', maxLength: 500 } }, required: ['key', 'name'], additionalProperties: false },
  redirectScopeUpdate: { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, description: { type: 'string', maxLength: 500 }, expectedUpdatedAt: { type: 'string', format: 'date-time' } }, required: ['name', 'expectedUpdatedAt'], additionalProperties: false },
  importContent: { type: 'object', properties: {
    worksheet: { type: 'string', maxLength: 128 }, mode: { enum: ['create', 'update', 'upsert'] },
    mapping: { type: 'array', maxItems: 200, items: { type: 'object', properties: { column: { type: 'string', minLength: 1, maxLength: 256 }, field: { anyOf: [{ type: 'string', minLength: 1, maxLength: 256 }, { type: 'null' }] } }, required: ['column', 'field'], additionalProperties: false } },
    idColumn: { type: 'string', maxLength: 256 }, localeColumn: { type: 'string', maxLength: 256 }, locale: localeCodeSchema, matchField: { type: 'string', maxLength: 256 }, emptyCell: { enum: ['omit', 'empty-string', 'null'] },
  }, required: ['mode'], additionalProperties: false },
  exportContent: { type: 'object', properties: {
    format: { enum: ['json', 'csv', 'xlsx'] }, scope: { enum: ['all', 'filtered', 'selected'] },
    ids: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    locale: localeCodeSchema, locales: { type: 'array', maxItems: 50, uniqueItems: true, items: localeCodeSchema }, stage: { enum: ['draft', 'published'] }, publication: { enum: ['draft', 'published', 'modified'] }, translation: { enum: ['missing', 'exists', 'published', 'unpublished'] },
    fields: { type: 'array', maxItems: 200, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } }, where: { type: 'object', additionalProperties: true }, sort: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 128 } },
  }, required: ['format', 'scope'], additionalProperties: false },
} as const satisfies Readonly<Record<string, Readonly<Record<string, unknown>>>>

export type ManagementInputName = keyof typeof managementInputSchemas

