// Pure data: the transport request schemas shared by the HTTP validator, OpenAPI and the local MCP server.
// Its only import is the dependency-free permission vocabulary, so clients load it without the CMS runtime.
import { permissions } from './authorization.js'

export const localeCodeSchema = { type: 'string', minLength: 2, maxLength: 128 } as const
const policySchema = {
  oneOf: [
    { type: 'object', properties: { mode: { const: 'all' } }, required: ['mode'], additionalProperties: false },
    { type: 'object', properties: { mode: { const: 'selected' }, locales: { type: 'array', minItems: 1, uniqueItems: true, items: localeCodeSchema } }, required: ['mode', 'locales'], additionalProperties: false },
  ],
} as const
const expectedVersionSchema = { type: 'integer', minimum: 1 } as const
const impactTokenSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' } as const
const localizedDataSchema = { type: 'object', additionalProperties: true } as const

/** Shared transport request schemas. The HTTP adapter validates against these same definitions. */
export const managementInputSchemas = {
  localeCreate: { type: 'object', properties: { code: localeCodeSchema, label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, required: ['code'], additionalProperties: false },
  localeUpdate: { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: 120 }, direction: { enum: ['ltr', 'rtl'] }, flag: { anyOf: [{ type: 'string', maxLength: 2 }, { type: 'null' }] } }, minProperties: 1, additionalProperties: false },
  defaultLocale: { type: 'object', properties: { code: localeCodeSchema }, required: ['code'], additionalProperties: false },
  modelLocalePolicyUpdate: { type: 'object', properties: { policy: policySchema, expectedPolicy: policySchema }, required: ['policy', 'expectedPolicy'], additionalProperties: false },
  modelLocalePolicyReset: { type: 'object', properties: { expectedPolicy: policySchema }, required: ['expectedPolicy'], additionalProperties: false },
  documentCreate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema }, required: ['data'], additionalProperties: false },
  documentCreateLocale: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema }, required: ['locale', 'data'], additionalProperties: false },
  documentUpdate: { type: 'object', properties: { locale: localeCodeSchema, data: localizedDataSchema, expectedVersion: expectedVersionSchema, scope: { enum: ['shared', 'localized'] } }, required: ['data'], additionalProperties: false },
  documentPublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentUnpublish: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  documentPublishAll: { type: 'object', properties: { expectedVersion: expectedVersionSchema, confirmShared: { type: 'boolean' }, impactToken: impactTokenSchema }, required: ['expectedVersion'], additionalProperties: false },
  revisionRestore: { type: 'object', properties: { locale: localeCodeSchema, expectedVersion: expectedVersionSchema, includeShared: { type: 'boolean' } }, required: ['expectedVersion'], additionalProperties: false },
  documentTrash: { type: 'object', properties: { expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['impactToken'], additionalProperties: false },
  trashRestore: { type: 'object', properties: { trashedAt: { type: 'string', format: 'date-time' }, expectedVersion: expectedVersionSchema, impactToken: impactTokenSchema }, required: ['trashedAt', 'impactToken'], additionalProperties: false },
  documentDeleteLocale: { type: 'object', properties: { expectedVersion: expectedVersionSchema }, additionalProperties: false },
  mediaUpdate: { type: 'object', properties: { data: localizedDataSchema, expectedUpdatedAt: { type: 'string', format: 'date-time' } }, required: ['data', 'expectedUpdatedAt'], additionalProperties: false },
  mediaDelete: { type: 'object', properties: {}, additionalProperties: false },
  translation: { type: 'object', properties: { sourceLocale: localeCodeSchema, targetLocale: localeCodeSchema, field: { type: 'string', minLength: 1, maxLength: 128 }, overwrite: { type: 'boolean' } }, required: ['sourceLocale', 'targetLocale'], additionalProperties: false },
  credentialCreate: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 32 },
    expiresInDays: { type: 'integer', minimum: 1, maximum: 365 },
    permissions: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: [...permissions] } },
    models: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 100 } }] },
    locales: { oneOf: [{ const: '*' }, { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: localeCodeSchema }] },
  }, required: ['name', 'expiresInDays', 'permissions', 'models', 'locales'], additionalProperties: false },
  applicationRegister: { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 64 },
    redirectUris: { type: 'array', minItems: 1, maxItems: 5, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 2048 } },
  }, required: ['name', 'redirectUris'], additionalProperties: false },
  outboxRetry: { type: 'object', properties: { eventId: { type: 'string', pattern: '^[0-9a-fA-F-]{36}$' }, target: { type: 'string', pattern: '^[\\w.-]{1,80}$' } }, required: ['eventId', 'target'], additionalProperties: false },
  configurationPlan: { type: 'object', properties: { configuration: { type: 'object', additionalProperties: true } }, required: ['configuration'], additionalProperties: false },
  configurationApply: { type: 'object', properties: { plan: { type: 'object', additionalProperties: true } }, required: ['plan'], additionalProperties: false },
  collectionChange: { type: 'object', properties: { ids: { type: 'array', minItems: 1, maxItems: 50, uniqueItems: true, items: { type: 'string', maxLength: 64 } }, change: { type: 'object', additionalProperties: true }, token: { type: 'string', maxLength: 512 }, confirmShared: { type: 'boolean' } }, required: ['ids', 'change'], additionalProperties: false },
  transferImport: { type: 'object', properties: {
    worksheet: { type: 'string', maxLength: 128 }, mode: { enum: ['create', 'update', 'upsert'] },
    mapping: { type: 'array', maxItems: 200, items: { type: 'object', properties: { column: { type: 'string', minLength: 1, maxLength: 256 }, field: { anyOf: [{ type: 'string', minLength: 1, maxLength: 256 }, { type: 'null' }] } }, required: ['column', 'field'], additionalProperties: false } },
    idColumn: { type: 'string', maxLength: 256 }, localeColumn: { type: 'string', maxLength: 256 }, locale: localeCodeSchema, matchField: { type: 'string', maxLength: 256 }, emptyCell: { enum: ['omit', 'empty-string', 'null'] },
  }, required: ['mode'], additionalProperties: false },
  transferExport: { type: 'object', properties: {
    format: { enum: ['json', 'csv', 'xlsx'] }, scope: { enum: ['all', 'filtered', 'selected'] },
    ids: { type: 'array', maxItems: 2000, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 128 } },
    locale: localeCodeSchema, locales: { type: 'array', maxItems: 50, uniqueItems: true, items: localeCodeSchema }, stage: { enum: ['draft', 'published'] }, publication: { enum: ['draft', 'published', 'modified'] }, translation: { enum: ['missing', 'exists', 'published', 'unpublished'] },
    fields: { type: 'array', maxItems: 200, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 256 } }, where: { type: 'object', additionalProperties: true }, sort: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 128 } },
  }, required: ['format', 'scope'], additionalProperties: false },
} as const satisfies Readonly<Record<string, Readonly<Record<string, unknown>>>>

