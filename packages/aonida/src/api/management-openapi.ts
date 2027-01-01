import { operationPagination } from '../application/management-source.js'
import { lifecycleActions } from '../models/lifecycle.js'
import { managementInputSchemas, routingMediaType } from './management.js'
import { idParam, managementOperations, modelParam } from "aonida/contracts/management"
import type { Schema } from "aonida/contracts/management"

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const str = { type: 'string' } as const
const bool = { type: 'boolean' } as const
const int = { type: 'integer' } as const
const json = { description: 'Any JSON value.' } as const
const obj = (properties: Record<string, unknown>, required: readonly string[] = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false }) as const
const list = (items: unknown) => ({ type: 'array', items }) as const
const envelope = (properties: Record<string, unknown>, required?: readonly string[]) =>
  obj({ contractVersion: { const: 1 }, ...properties }, required ?? ['contractVersion', ...Object.keys(properties)])

const directions = (value: Schema) => obj({ prev: value, next: value })
const has = directions(bool)
const paginated = (item: Schema) => ({ results: list(item), pagination: ref('Pagination') })

function configurationSchemas(prefix: '' | 'Localized') {
  return {
    [prefix + 'ConfigurationLocale']: obj({ code: str, label: str, direction: { enum: ['ltr', 'rtl'] }, ...(prefix && { group: { type: ['string', 'null'] }, fallback: { type: ['string', 'null'] } }), flag: { type: ['string', 'null'], description: 'Omit to preserve. null clears a registered flag.' } }, ['code']),
    [prefix + 'Configuration']: { type: 'object', description: 'Portable configuration, format version 1. Present values are managed; absent ones are preserved. Request the localization media type to include groups and fallback links. Policy mode all is never expanded to a locale list.', properties: { version: { const: 1 }, localization: obj({ defaultLocale: str, locales: list(ref(prefix + 'ConfigurationLocale')) }, []), models: { type: 'object', additionalProperties: obj({ locales: ref('ModelLocalePolicy') }, []) } }, required: ['version'], additionalProperties: false },
    [prefix + 'ConfigurationResponse']: envelope({ configuration: ref(prefix + 'Configuration') }),
    [prefix + 'ConfigurationPlan']: { type: 'object', description: 'Portable, project-specific, read-only comparison. digest is an integrity check against hand edits, not a signature or credential.', required: ['planVersion', 'configurationVersion', 'target', 'desired', 'changes', 'unchanged', 'blockers', 'changesRequired', 'eligible', 'digest'], properties: { planVersion: { const: 1 }, configurationVersion: { const: 1 }, target: obj({ projectName: str, initializedAt: str }), desired: ref(prefix + 'Configuration'), changes: list(ref('ConfigurationChange')), unchanged: list(obj({ kind: { enum: ['locale', 'default', 'model'] }, id: str, description: str }, ['kind', 'description'])), blockers: list(obj({ code: str, message: str, model: str, locale: str }, ['code', 'message'])), changesRequired: bool, eligible: bool, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, additionalProperties: false },
    [prefix + 'ConfigurationPlanResponse']: envelope({ plan: ref(prefix + 'ConfigurationPlan') }),
    [prefix + 'ConfigurationApplyResponse']: envelope({ result: obj({ status: { enum: ['applied', 'no-op'] }, changes: list(ref('ConfigurationChange')), configuration: ref(prefix + 'Configuration') }) }),
  }
}

/** Component schemas for every response. Framework-owned deep structures state their known members. */
const schemas: Record<string, Schema> = {
  Pagination: { oneOf: [
    { const: false },
    obj({ mode: { const: 'page' }, page: int, limit: int, range: obj({ from: int, to: int }), total: obj({ items: int, pages: int }),
      nav: obj({ has, pages: directions({ type: ['integer', 'null'] }) }) }, ['mode', 'page', 'limit', 'range', 'nav']),
    obj({ mode: { const: 'cursor' }, limit: int, total: obj({ items: int }),
      nav: obj({ has, cursors: directions({ type: ['string', 'null'] }) }) }, ['mode', 'limit', 'nav']),
  ] },
  Error: obj({ error: { type: 'object', properties: { code: str, message: str, params: { type: 'object' }, presentation: { type: 'object' }, errorReason: str,
    issues: list({ type: 'object' }), validation: { type: 'object' },
    validationIssues: list(obj({ path: str, code: str, message: str })),
  }, required: ['code', 'message'], additionalProperties: false } }),
  JsonObject: { type: 'object', additionalProperties: true },
  ContentLocale: obj({ code: str, label: str, direction: { enum: ['ltr', 'rtl'] }, flag: str }, ['code', 'label', 'direction']),
  ModelLocalePolicy: managementInputSchemas.modelLocalePolicyReset.properties.expectedPolicy,
  ProjectSummary: obj({ initialized: bool, projectName: str, defaultLocale: str, initializedAt: str, locales: list(ref('ContentLocale')) }, ['initialized', 'locales']),
  ProjectResponse: envelope({ project: ref('ProjectSummary'), capabilities: list(str) }),
  AccessPermission: obj({ id: str, resource: str, action: str, label: { oneOf: [str, { type: 'object', additionalProperties: str }] }, group: str, protected: bool }, ['id', 'resource', 'action', 'label', 'group']),
  AccessPermissionListResponse: envelope({ permissions: list(ref('AccessPermission')) }),
  AccessRole: obj({ id: str, name: str, description: str, permissions: list(str), version: int, createdAt: str, updatedAt: str }),
  AccessUserRoleAssignment: obj({ role: ref('AccessRole'), direct: bool, teams: list(obj({ id: str, name: str })) }, ['role', 'direct', 'teams']),
  AccessTeamReference: obj({ id: str, name: str }, ['id', 'name']),
  AccountProfileResponse: envelope({ profile: obj({ userId: str, email: str, name: str, firstName: str, lastName: str, profile: { type: 'object', additionalProperties: true }, version: int }) }),
  AccessRoleTeamsResponse: envelope(paginated(ref('AccessTeam'))),
  AccessTeamRolesResponse: envelope({ teamId: str, roles: list(ref('AccessRole')) }),
  AccessTeamRolesChangeResponse: envelope({ teamId: str, updated: { const: true } }),
  AccessAssignableTeamRolesResponse: envelope({ roles: list(ref('AccessRole')) }),
  AccessRoleListResponse: envelope({ roles: list(ref('AccessRole')) }),
  AccessRoleResponse: envelope({ role: ref('AccessRole') }),
  AccessRoleDeleteResponse: envelope({ deleted: { const: true }, id: str }),
  AccessRoleMembersResponse: envelope({ members: list(obj({ id: str, name: str, email: str })) }),
  AccessUserRolesResponse: envelope({ userId: str, roles: list(ref('AccessRole')), effectiveRoleAssignments: list(ref('AccessUserRoleAssignment')), permissions: list(str) }),
  AccessBulkChangeResponse: envelope({ updated: bool }),
  AccessUser: obj({ userId: str, email: str, name: str, firstName: str, lastName: str, profile: { type: 'object', additionalProperties: true }, status: { enum: ['active', 'inactive'] }, owner: bool, roles: list(ref('AccessRole')), teamMemberships: list(ref('AccessTeamReference')), effectiveRoleAssignments: list(ref('AccessUserRoleAssignment')), permissions: list(str), version: int, createdAt: str, updatedAt: str }),
  AccessProfileField: { type: 'object', properties: { name: str, path: str, type: str, dataType: str, localized: bool, required: bool, label: str, description: str, defaultValue: json, min: { type: 'number' }, max: { type: 'number' }, minLength: int, maxLength: int, minRows: int, maxRows: int, options: list({ type: 'object', additionalProperties: true }), fields: list({ type: 'object', additionalProperties: true }), blocks: list({ type: 'object', additionalProperties: true }), admin: { type: 'object', additionalProperties: true }, dashboardText: { type: 'object', additionalProperties: true }, rendererModule: str, previousName: str, trackChanges: bool, unique: bool }, required: ['name', 'path', 'type', 'dataType', 'localized', 'required'], additionalProperties: true },
  AccessUserListResponse: envelope({ ...paginated(ref('AccessUser')), profileFields: list(ref('AccessProfileField')) }),
  IdentityDirectoryEntry: obj({ id: str, name: str }),
  IdentityDirectoryResponse: envelope({ users: list(ref('IdentityDirectoryEntry')) }),
  AccessUserResponse: envelope({ user: ref('AccessUser') }),
  AccessTeam: obj({ id: str, name: str, description: str, memberCount: int, version: int, createdAt: str, updatedAt: str }),
  AccessTeamMember: obj({ userId: str, name: str, email: str, status: { enum: ['active', 'inactive'] } }),
  AccessTeamListResponse: envelope(paginated(ref('AccessTeam'))),
  AccessTeamResponse: envelope({ team: ref('AccessTeam') }),
  AccessTeamDeleteResponse: envelope({ deleted: { const: true }, id: str }),
  AccessTeamMembersResponse: envelope(paginated(ref('AccessTeamMember'))),
  AccessTeamCandidatesResponse: envelope({ users: list(ref('AccessTeamMember')) }),
  AccessTeamMembersChangeResponse: envelope({ teamId: str, updated: { const: true } }),
  AccessUserTeamsChangeResponse: envelope({ userId: str, updated: { const: true } }),
  AccessInvitation: obj({ id: str, email: str, roleIds: list(str), teamIds: list(str), status: { enum: ['pending', 'accepted', 'expired', 'revoked'] }, expiresAt: str, createdAt: str, createdBy: { anyOf: [str, { type: 'null' }] }, acceptedAt: { anyOf: [str, { type: 'null' }] } }),
  AccessInvitationListResponse: envelope(paginated(ref('AccessInvitation'))),
  AccessInvitationResponse: envelope({ invitation: ref('AccessInvitation') }),
  AccessInvitationRevokeResponse: envelope({ revoked: { const: true }, id: str }),
  AccessUserSession: obj({ id: str, createdAt: str, expiresAt: str, ipAddress: { anyOf: [str, { type: 'null' }] }, userAgent: { anyOf: [str, { type: 'null' }] } }),
  AccessUserSessionsResponse: envelope({ sessions: list(ref('AccessUserSession')) }),
  AccessUserSessionRevokeResponse: envelope({ revoked: bool, sessionId: str, userId: str }),
  DiagnosticsResponse: envelope({ components: obj({
    process: { const: 'available' },
    database: { enum: ['available', 'unavailable', 'unconfigured', 'unknown'] },
    schema: { enum: ['available', 'incompatible', 'unavailable', 'unknown'], description: 'From reading the project registry; incompatible means a required table or column is missing.' },
    project: { enum: ['initialized', 'uninitialized', 'unknown'] },
    migrations: { type: 'object', description: 'Needs the application migration manifest; state unavailable when it was not supplied.', required: ['state'], properties: { state: { enum: ['up-to-date', 'pending', 'incompatible', 'unavailable'] }, applied: int, pending: int, detail: str }, additionalProperties: false },
    storage: { enum: ['configured', 'unconfigured'], description: 'Wiring only; availability is not probed.' },
    translation: { enum: ['configured', 'unconfigured'], description: 'Wiring only; the provider is never called.' },
    outbox: { type: 'object', description: 'Persisted queue state, not worker health. degraded: terminal failures exist or due deliveries are overdue.', required: ['state'], properties: { state: { enum: ['unconfigured', 'available', 'degraded', 'unavailable'] }, pending: ref('BoundedCount'), claimed: ref('BoundedCount'), accepted: ref('BoundedCount'), skipped: ref('BoundedCount'), rejected: ref('BoundedCount'), exhausted: ref('BoundedCount'), oldestDueSeconds: { type: ['integer', 'null'] } }, additionalProperties: false },
    worker: { type: 'object', description: 'Persistent PostgreSQL Jobs worker heartbeat evidence. This does not verify serverless trigger configuration.', required: ['state'], properties: { state: { enum: ['disabled', 'active', 'stale', 'none', 'unavailable', 'unknown'] }, active: int, stale: int }, additionalProperties: false },
    dispatcher: { const: 'unknown', description: 'Webhook dispatcher availability is not probed.' },
    checks: list(obj({ code: str, severity: { enum: ['info', 'warning', 'error'] }, capability: str, status: { enum: ['healthy', 'disabled', 'misconfigured', 'unavailable', 'degraded', 'unknown'] }, message: str, remediation: str, correlationId: str, location: obj({ file: str, line: int, column: int }, ['file', 'line', 'column']) }, ['code', 'severity', 'capability', 'status', 'message'])),
    authentication: obj({ schema: { enum: ['available', 'incompatible', 'unavailable'] }, administrator: { enum: ['provisioned', 'unprovisioned', 'unknown'] }, recovery: bool }),
  }) }),
  BoundedCount: obj({ count: int, capped: bool }),
  OutboxStatusResponse: envelope({ outbox: obj({ pending: ref('BoundedCount'), claimed: ref('BoundedCount'), accepted: ref('BoundedCount'), skipped: ref('BoundedCount'), rejected: ref('BoundedCount'), exhausted: ref('BoundedCount'), oldestDueSeconds: { type: ['integer', 'null'] } }) }),
  OutboxFailuresResponse: envelope({ failures: list(obj({ eventId: str, target: str, status: { enum: ['rejected', 'exhausted'] }, attempts: int, eventType: { type: ['string', 'null'] }, subject: { type: ['string', 'null'] }, lastOutcome: { type: ['string', 'null'] }, lastErrorCode: { type: ['string', 'null'] }, lastHttpStatus: { type: ['integer', 'null'] }, finishedAt: { type: ['string', 'null'] } })), page: int, limit: int, hasMore: bool }),
  OutboxRetryResponse: envelope({ retried: { const: true }, eventId: str, target: str }),
  RedirectRule: obj({ id: str, scopeId: str, scopeKey: str, scopeName: str, sourcePath: str, destinationPath: str, statusCode: { enum: [301, 302] }, enabled: bool, origin: { enum: ['manual', 'automatic'] }, notes: str, createdAt: str, updatedAt: str }, ['id', 'scopeId', 'scopeKey', 'scopeName', 'sourcePath', 'destinationPath', 'statusCode', 'enabled', 'origin', 'createdAt', 'updatedAt']),
  RedirectScope: obj({ id: str, key: str, name: str, description: str, createdAt: str, updatedAt: str }, ['id', 'key', 'name', 'createdAt', 'updatedAt']),
  RedirectListResponse: envelope(paginated(ref('RedirectRule'))),
  RedirectResponse: envelope({ redirect: ref('RedirectRule') }),
  RedirectDeleteResponse: envelope({ deleted: { const: true }, id: str }),
  RedirectScopesResponse: envelope({ scopes: list(ref('RedirectScope')) }),
  RedirectScopeResponse: envelope({ scope: ref('RedirectScope') }),
  RedirectScopeDeleteResponse: envelope({ deleted: { const: true }, id: str }),
  JobAttempt: obj({ attempt: int, startedAt: str, finishedAt: str, status: str, error: json }, ['attempt', 'startedAt', 'status']),
  JobExecution: obj({ id: str, name: str, status: { enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] }, scheduledAt: str, priority: { type: 'integer', minimum: 0, maximum: 10 }, startedAt: str, completedAt: str, attempts: int, retryAvailable: bool, progress: json, result: json, error: obj({ code: str, message: str }), actor: obj({ type: { enum: ['user', 'system'] }, id: str }, ['type']), attemptHistory: list(ref('JobAttempt')) }, ['id', 'name', 'status', 'scheduledAt', 'attempts']),
  JobsResponse: envelope(paginated(ref('JobExecution'))),
  JobResponse: envelope({ job: ref('JobExecution') }),
  JobActionResponse: envelope({ changed: bool, job: ref('JobExecution') }, ['contractVersion', 'changed']),
  JobSchedule: obj({ id: str, name: str, recurrence: obj({ kind: { enum: ['interval', 'calendar'] }, everyMs: int, cron: str }, ['kind']), everyMs: int, cron: str, timeZone: str, overlap: { enum: ['allow', 'skip'] }, active: bool, nextRunAt: str, lastRunAt: str }, ['id', 'name', 'recurrence', 'timeZone', 'overlap', 'active', 'nextRunAt']),
  SchedulesResponse: envelope({ schedules: list(ref('JobSchedule')) }),
  SchedulingSettingsResponse: envelope({ defaultTimeZone: { type: ['string', 'null'], maxLength: 100 } }),
  EditorialCalendarResponse: envelope({ events: list(obj({ id: str, type: { enum: ['publish', 'unpublish', 'release'] }, title: str, at: str, timeZone: str, status: str, models: list(str), locales: list(str), scheduleId: str, releaseId: str, model: str, documentId: str, documentTitle: str, boundary: { enum: ['start', 'end'] }, version: int }, ['id', 'type', 'title', 'at', 'timeZone', 'status', 'models', 'locales'])) }),
  PublicationSchedule: obj({ id: str, model: str, documentId: str, action: { enum: ['publish', 'unpublish'] }, locales: list(str), startsAt: str, endsAt: str, timeZone: str, expectedVersion: int, includeShared: bool, status: str, createdBy: str, createdAt: str, updatedAt: str, version: int, result: json, failure: json, startExecution: ref('JobExecution'), endExecution: ref('JobExecution') }, ['id', 'model', 'documentId', 'action', 'locales', 'startsAt', 'timeZone', 'expectedVersion', 'includeShared', 'status', 'createdBy', 'createdAt', 'updatedAt', 'version']),
  PublicationSchedulesResponse: envelope(paginated(ref('PublicationSchedule'))),
  PublicationScheduleResponse: envelope({ schedule: ref('PublicationSchedule') }),
  ContentRelease: obj({ id: str, name: str, description: str, status: str, entries: list({ type: 'object', additionalProperties: true }), campaignCount: int, scheduledAt: str, timeZone: str, executionId: str, createdBy: str, failure: json, result: json, history: list({ type: 'object', additionalProperties: true }), version: int, createdAt: str, updatedAt: str, execution: ref('JobExecution') }, ['id', 'name', 'status', 'entries', 'createdBy', 'version', 'createdAt', 'updatedAt']),
  ContentReleasesResponse: envelope(paginated(ref('ContentRelease'))),
  ContentReleaseFinding: obj({ model: str, documentId: str, scope: { enum: ['shared', 'localized'] }, locale: str, field: str, code: str, severity: { enum: ['blocking', 'warning', 'info'] }, message: str }, ['model', 'documentId', 'scope', 'field', 'code', 'severity', 'message']),
  ContentReleaseResponse: envelope({ release: ref('ContentRelease'), review: obj({ ready: bool, issues: list(str), findings: list(ref('ContentReleaseFinding')) }, ['ready', 'issues']) }, ['contractVersion', 'release']),
  ContentReleaseCampaignResponse: envelope({ releaseVersion: int, member: { type: 'object', additionalProperties: true }, baseChanged: bool, history: list({ type: 'object', additionalProperties: true }) }, ['contractVersion', 'releaseVersion']),
  ScheduleResponse: envelope({ schedule: ref('JobSchedule') }),
  ScheduleUpdateResponse: envelope({ changed: bool }),
  ImportExportInspectionResponse: envelope({ format: { enum: ['json', 'csv', 'xlsx'] }, headers: list(str), worksheets: list(str), items: int, preview: list({ type: 'object', additionalProperties: true }) }, ['contractVersion', 'format', 'items', 'preview']),
  ImportExportIssue: obj({ item: int, path: str, code: str, severity: { enum: ['error', 'warning'] }, message: str }, ['item', 'code', 'severity', 'message']),
  ImportValidationResponse: envelope({ total: int, valid: int, invalid: int, warnings: int, creates: int, updates: int, issues: list(ref('ImportExportIssue')), schemaFingerprint: str, reviewId: str }, ['contractVersion', 'total', 'valid', 'invalid', 'warnings', 'creates', 'updates', 'issues', 'schemaFingerprint']),
  ImportResultResponse: envelope({ total: int, processed: int, created: int, updated: int, failed: int, unknown: int, cancelled: bool, items: list({ type: 'object', additionalProperties: true }) }),
  LocalesResponse: envelope({ defaultLocale: str, locales: list(ref('ContentLocale')) }, ['contractVersion', 'locales']),
  LocaleResponse: envelope({ locale: ref('ContentLocale') }),
  LocaleDeleteResponse: envelope({ deleted: str }),
  Lifecycle: { type: 'object', required: ['drafts', 'revisions', 'actions'], properties: { actions: obj(Object.fromEntries(lifecycleActions.map(key => [key, bool])), []), drafts: { oneOf: [{ const: false }, { type: 'object', required: ['autosave'], properties: { autosave: { oneOf: [{ const: false }, { type: 'object', required: ['interval'], properties: { interval: { type: 'integer', minimum: 250, maximum: 60000 }, maxWait: { type: 'integer', minimum: 250, maximum: 2147483647 } }, additionalProperties: false }] } }, additionalProperties: false }] }, revisions: { oneOf: [{ const: false }, { type: 'object', required: ['max'], properties: { max: { type: 'integer', minimum: 0 }, maxAge: { type: 'string', pattern: '^[1-9][0-9]{0,5}d$' } }, additionalProperties: false }] } }, additionalProperties: false },
  ModelSummary: { type: 'object', description: 'Compiled model summary with effective locales and operation capabilities.', properties: { id: str, kind: { enum: ['many', 'single'] }, localization: { enum: ['document', 'field', 'none'] }, localePolicy: ref('ModelLocalePolicy'), effectiveLocales: list(str), publishing: bool, lifecycle: ref('Lifecycle'), contentPublic: bool, capabilities: obj({ find: bool, get: bool, create: bool, update: bool, localizedVariants: bool, publication: bool, revisions: bool, uploads: bool, search: bool }) }, required: ['id', 'kind', 'localization', 'effectiveLocales', 'publishing', 'lifecycle', 'contentPublic', 'capabilities'], additionalProperties: true },
  ModelListResponse: envelope({ models: list(ref('ModelSummary')), total: int }),
  ModelResponse: envelope({ model: { description: 'ModelSummary plus schemaVersion, authoritativeValidation and the recursive compiled field tree. Server validation remains authoritative.', allOf: [ref('ModelSummary'), { type: 'object', properties: { schemaVersion: { const: 1 }, authoritativeValidation: { const: 'server' }, fields: list({ type: 'object', required: ['name', 'path', 'type', 'dataType', 'localized', 'required', 'unique'], additionalProperties: true }) }, required: ['schemaVersion', 'authoritativeValidation', 'fields'] }] } }),
  ModelLocalePolicyResponse: envelope({ policy: ref('ModelLocalePolicy'), effectiveLocales: list(str) }),
  Document: { type: 'object', description: 'Document projection: system fields plus the model fields of the requested locale and stage.', properties: { id: str, createdAt: str, updatedAt: str, locale: str, localeId: str, version: int, status: { enum: ['draft', 'published', 'modified', 'missing'] } }, required: ['id', 'createdAt', 'updatedAt'], additionalProperties: json },
  DocumentResponse: envelope({ document: ref('Document') }),
  DocumentListResponse: envelope(paginated(ref('Document'))),
  MutationResult: obj({ model: str, id: str, locale: str, version: int, createdAt: str, updatedAt: str, status: { enum: ['draft', 'published', 'modified', 'missing'] }, changed: bool }, ['model', 'id']),
  MutationResponse: envelope({ result: ref('MutationResult') }),
  LocalizationResponse: envelope({ workspace: { type: 'object', description: 'Shared values plus one entry per effective locale with status, completeness and issues.', required: ['id', 'shared', 'locales', 'hasSharedChanges'], additionalProperties: true } }),
  QualityResponse: envelope({ issues: list({ type: 'object', required: ['severity'], properties: { severity: { enum: ['blocking', 'warning', 'info'] }, ruleId: str }, additionalProperties: true }) }),
  LifecycleResponse: envelope({ lifecycle: { type: 'object', required: ['id', 'version', 'status', 'locales'], properties: { id: str, version: int, status: { enum: ['draft', 'published', 'modified', 'missing'] }, publishedAt: str, locales: list({ type: 'object', required: ['locale', 'working', 'published', 'status'], additionalProperties: true }) }, additionalProperties: true } }),
  DependenciesResponse: envelope({ direction: { enum: ['incoming', 'outgoing'] }, stage: { enum: ['draft', 'published'] }, entries: list({ type: 'object', required: ['model', 'id', 'path', 'kind', 'sourceModel', 'sourceId', 'stage', 'scope'], additionalProperties: true }), complete: bool, unsupported: bool, hasMore: bool }),
  ImpactResponse: envelope({ impact: { type: 'object', description: 'Read-only analysis. The token is required by trash, restore and (when reported) publication writes and is rechecked transactionally.', required: ['status', 'issues', 'locales', 'sharedImpact', 'dependencies', 'token'], properties: { status: { enum: ['ready', 'warnings', 'blocked', 'unavailable'] }, token: { type: 'string', pattern: '^[a-f0-9]{64}$' }, version: int }, additionalProperties: true } }),
  RevisionsResponse: envelope({ result: obj(paginated(ref('Revision'))) }),
  Revision: { type: 'object', required: ['id', 'model', 'documentId', 'operation', 'version', 'createdAt'], properties: { id: str, model: str, documentId: str, locale: str, operation: str, version: int, changedFields: list(str), snapshot: ref('JsonObject'), createdAt: str }, additionalProperties: true },
  RevisionResponse: envelope({ revision: ref('Revision') }),
  PublishAllResponse: envelope({ result: obj({ version: int, publishedLocales: list(str), sharedChanged: bool }) }),
  TrashResponse: envelope(paginated(obj({ model: str, id: str, title: str, locales: list(str), trashedAt: str, actorId: str, version: int }, ['model', 'id', 'title', 'locales', 'trashedAt']))),
  DocumentTrashResponse: envelope({ model: str, id: str, trashed: bool }),
  TrashRestoreResponse: envelope({ restored: bool, model: str, id: str }),
  LocaleVariantDeleteResponse: envelope({ model: str, id: str, locale: str, deleted: bool }),
  CollectionChangeResponse: envelope({ token: str, records: list({ type: 'object', required: ['id', 'title', 'status'], properties: { id: str, title: str, status: str, reason: str, message: str }, additionalProperties: true }) }, ['contractVersion', 'records']),
  MediaEntry: { type: 'object', required: ['model', 'id', 'filename', 'createdAt', 'kind', 'file'], additionalProperties: true, properties: { model: str, id: str, filename: str, createdAt: str, kind: { enum: ['image', 'video', 'audio', 'file', null] }, file: { type: ['object', 'null'] } } },
  MediaListResponse: envelope({ result: obj(paginated(ref('MediaEntry'))) }),
  MediaFileMetadata: { type: 'object', required: ['filename', 'size', 'contentType', 'createdAt', 'kind'], properties: { filename: str, size: int, contentType: str, createdAt: str, kind: { enum: ['image', 'video', 'audio', 'file'] }, width: int, height: int, duration: { type: 'number' }, format: str }, additionalProperties: true },
  MediaMetadataResponse: envelope({ metadata: ref('MediaFileMetadata') }),
  MediaRenditionsResponse: envelope({ renditions: list(ref('MediaRendition')) }),
  MediaRenditionResponse: envelope({ rendition: ref('MediaRendition') }),
  MediaRendition: obj({ model: str, id: str, renditionId: str, kind: { enum: ['image', 'video', 'audio'] }, recipe: json, file: ref('MediaFileMetadata'), createdAt: str }),
  MediaUsageResponse: envelope({ usage: { type: 'object', required: ['ready', 'total', 'docs'], properties: { ready: bool, total: int, documents: int, working: int, published: int, historical: int, pinned: int, posters: int, docs: list({ type: 'object', additionalProperties: true }) }, additionalProperties: true } }),
  MediaRetirementReview: obj({ model: str, id: str, actor: obj({ type: { enum: ['user', 'system', 'integration'] }, id: str }),
    scope: { const: 'media.permanent-delete' }, expectedVersion: int, expectedSourceVersion: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    status: { enum: ['blocked', 'incomplete', 'history-only', 'unused'] },
    evidence: obj({ referenceIndex: { enum: ['complete', 'incomplete'] }, assetVersion: { enum: ['verified', 'incomplete'] },
      currentSource: { enum: ['verified', 'incomplete'] }, retainedSources: { enum: ['none', 'verified', 'incomplete'] } }),
    impactToken: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
    ['model', 'id', 'actor', 'scope', 'expectedVersion', 'status', 'evidence', 'impactToken']),
  MediaRetirementConfirmation: obj({ confirmed: bool, current: ref('MediaRetirementReview'), reason: { enum: ['changed', 'blocked', 'incomplete'] } }, ['confirmed', 'current']),
  MediaRetirementResponse: envelope({ review: ref('MediaRetirementReview') }),
  MediaRetirementRevalidationResponse: envelope({ result: obj({ unchanged: bool, current: ref('MediaRetirementReview') }) }),
  MediaRetirementConfirmationResponse: envelope({ result: ref('MediaRetirementConfirmation') }),
  MediaUploadResponse: envelope({ model: str, id: str, file: ref('MediaFileMetadata') }),
  MediaUpdateResponse: envelope({ model: str, id: str, updatedAt: str }),
  TagResponse: { oneOf: [envelope(paginated(ref('Tag'))), envelope({ tags: list(ref('Tag')), total: { type: 'integer' },
    assignments: { type: 'object', additionalProperties: list(str) }, changed: { type: 'integer' },
    tracksAssignments: bool, added: { type:'integer' }, unchanged: { type:'integer' }, undone: { type:'integer' },
    undo: obj({ receipt: { type:'string', format:'uuid' }, expiresAt: { type:'string', format:'date-time' } }),
  }, ['contractVersion','tags','total','assignments','changed'])] },
  Tag: obj({ id: str, name: str, color: str, parentId: { type: ['string','null'] },
    description: { type: ['string','null'] }, createdAt: str, updatedAt: str }),
  MediaDeleteResponse: envelope({ model: str, id: str, deleted: bool }),
  ConfigurationChange: { type: 'object', description: 'op is locale.register (locale), locale.update (from, locale), default.set (from, to) or model.policy (model, from, to). Locale targets precede dependents, followed by default and policies.', required: ['op', 'description'], properties: { op: { enum: ['locale.register', 'locale.update', 'default.set', 'model.policy'] }, description: str }, additionalProperties: true },
  ...configurationSchemas(''),
  ...configurationSchemas('Localized'),
  TranslationStatusResponse: envelope({ available: bool, limits: obj({ maxUnitsPerRequest: int, maxCharactersPerRequest: int, maxCharactersPerOperation: int, timeoutMs: int, maxRequestsPerOperation: int, operationTimeoutMs: int }) }, ['contractVersion', 'available']),
  TranslationSuggestion: { type: 'object', description: 'Changes nothing. values holds complete localized values for the proposed fields only; save them with an ordinary guarded update.', required: ['model', 'id', 'sourceLocale', 'targetLocale', 'targetExists', 'fields', 'values', 'usage'], properties: { model: str, id: str, sourceLocale: str, targetLocale: str, version: int, targetExists: { type: 'boolean', description: 'false: create the target variant explicitly first.' }, fields: list({ type: 'object', required: ['field', 'status'], properties: { field: str, status: { enum: ['proposed', 'skipped'] }, reason: { enum: ['existing-target', 'empty-source', 'excluded', 'unsupported', 'no-translatable-text'] }, source: json, current: json, proposed: json }, additionalProperties: false }), values: ref('JsonObject'), usage: obj({ units: int, characters: int, requests: int }) }, additionalProperties: false },
  TranslationResponse: envelope({ suggestion: ref('TranslationSuggestion') }),
  Credential: obj({ id: str, kind: { enum: ['secret', 'publishable'] }, name: str, prefix: { type: ['string', 'null'] }, status: { enum: ['active', 'revoked', 'expired'] }, createdAt: str, expiresAt: { type: ['string', 'null'] }, lastUsedAt: { type: ['string', 'null'] },
    issuer: { oneOf: [obj({ id: str, name: str, email: str }), { type: 'null' }] }, permissions: list({ type: 'string' }),
    models: { oneOf: [{ const: '*' }, list(str)] }, locales: { oneOf: [{ const: '*' }, list(str)] }, contentGrants: list(ref('PublishableModelGrant')), fieldGrants: list(ref('SecretFieldGrant')) },
    ['id', 'kind', 'name', 'prefix', 'status', 'createdAt', 'expiresAt', 'lastUsedAt', 'issuer', 'permissions', 'models', 'locales']),
  PublishableModelGrant: obj({ model: str, locales: { oneOf: [{ const: '*' }, list(str)] }, operations: list({ enum: ['find', 'findOne', 'findById', 'singleton', 'count'] }),
    fields: list(obj({ path: str, read: bool, filter: bool, sort: bool, search: bool })) }),
  SecretFieldGrant: obj({ model: str, fields: list(obj({ path: str, read: bool, write: bool })) }),
  CredentialListResponse: envelope({ credentials: list(ref('Credential')) }),
  CredentialCreateResponse: envelope({ credential: ref('Credential'), secret: { type: 'string', description: 'The complete credential, shown once. Store it in a secret manager; it cannot be read again.' } }),
  CredentialRevokeResponse: envelope({ revoked: { const: true }, id: str }),
  CredentialUpdateResponse: envelope({ credential: ref('Credential') }),
  ApplicationListResponse: envelope({
    remote: obj({ enabled: { const: false }, resource: { type: 'null' }, permissions: { type: 'array', maxItems: 0 } }),
    applications: { type: 'array', maxItems: 0 },
  }),
  OpenApiDocument: { type: 'object', additionalProperties: true },
}

const errorStatuses: Readonly<Record<string, string>> = {
  401: 'No valid credential: no session or x-api-key, an invalid, expired or revoked key, or both a session cookie and a key (ambiguous).',
  429: 'The credential exceeded its rate limit.',
  403: 'A valid actor lacking the required permission, model or locale (credentials), a session without an administrator grant, a non-loopback Host, a cross-origin request, mutations disabled, or production mode.',
  400: 'Invalid input, unknown or duplicate parameter, or an Operation rejection (the error code says which).',
  404: 'Unknown model, document, revision or asset.',
  409: 'Version, policy or updatedAt conflict, or a protected-resource restriction.',
  413: 'Request or upload exceeds its size limit.',
  415: 'Mutation was not application/json.',
  500: 'Unexpected failure. No internal detail is returned.',
  503: 'Database unavailable.',
}

/** OpenAPI 3.1 description of the local Playground Management HTTP API, built from the shared contracts. */
export function managementOpenApi(business?: import('../models/registry.js').ModuleRegistry['management'], apiPath = '/api'): Record<string, unknown> {
  const inputs = Object.fromEntries(Object.entries(managementInputSchemas).map(([name, schema]) => [`${name[0]!.toUpperCase()}${name.slice(1)}Input`, schema]))
  const apiBase = apiPath === '/' ? '' : apiPath.replace(/\/$/, '')
  const paths: Record<string, Record<string, unknown>> = {}
  for (const operation of managementOperations) {
    const parameters: unknown[] = [...operation.path.matchAll(/\{(\w+)\}/g)].map(match => {
      const name = match[1]!
      return { name, in: 'path', required: true, schema: str, ...(operation.pathParameterDescriptions?.[name] ? { description: operation.pathParameterDescriptions[name] } : name === 'model' ? { description: modelParam.description } : name === 'id' ? { description: idParam.description } : {}) }
    })
    for (const parameter of operation.query ?? []) parameters.push({ name: parameter.name, in: 'query', required: parameter.required === true, schema: parameter.schema, ...(parameter.description ? { description: parameter.description } : {}) })
    const conditional = operation.id === 'updateDocument' || operation.id === 'saveSingleton'
    const revision = operation.id === 'getDocument' || operation.id === 'getSingleton'
    if (conditional) parameters.push({ name: 'If-Match', in: 'header', required: false, schema: str,
      description: 'Strong ETag from the matching working document GET. Requires access to read that draft. Weak tags and * do not authorize a write.' })
    const upload = operation.id === 'uploadMediaFile' || operation.id === 'createMediaRendition'
    const status = String(operation.status ?? 200)
    const reviewFields = operation.id === 'validateImport' ? { reviewItems: str }
      : operation.id === 'importContent' || operation.id === 'queueContentImport' ? { reviewId: str } : {}
    const requestBody = operation.multipartBody
      ? { required: true, content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, ...reviewFields, ...(operation.input ? { config: ref(`${operation.input[0]!.toUpperCase()}${operation.input.slice(1)}Input`) } : {}) }, required: ['file', ...(operation.input ? ['config'] : [])], additionalProperties: false } } } }
      : operation.input ? { required: true, content: { 'application/json': { schema: ref(`${operation.input[0]!.toUpperCase()}${operation.input.slice(1)}Input`) } } }
      : upload ? { required: operation.id !== 'createMediaRendition', content: { '*/*': { schema: { type: 'string', contentEncoding: 'binary' } } } } : undefined
    const content = operation.response === 'binary'
      ? { '*/*': { schema: { type: 'string', contentEncoding: 'binary' } } }
      : { 'application/json': { schema: ref(operation.response) },
          ...(operation.path.startsWith('/configuration') && { [routingMediaType]: { schema: ref('Localized' + operation.response) } }) }
    const mutates = operation.method !== 'get' && operation.method !== 'head' && !operation.effect?.startsWith('Read-only.')
    paths[`${apiBase}/admin/management/v1${operation.path}`] = {
      ...paths[`${apiBase}/admin/management/v1${operation.path}`],
      [operation.method]: {
        operationId: operation.id,
        summary: operation.summary,
        description: [operation.effect, operation.access.permission === 'human'
          ? operation.access.humanOnly
            ? 'Requires a signed-in user and the applicable current resource grants. Machine credentials are refused.'
            : 'Requires a signed-in administrator; machine credentials are refused.'
          : operation.access.humanOnly
            ? `Requires a signed-in user with ${operation.access.permission}; machine credentials are refused.`
            : `Credential or grant permission: ${operation.access.permission}${operation.access.model ? '; the model must be included' : ''}${operation.access.allModels ? '; needs a credential with all models' : ''}${operation.access.allLocales ? '; needs a credential with all locales' : ''}${operation.access.locale || operation.access.locales ? '; the locale must be named and included' : ''}${operation.access.draft ? '; reading the working perspective also requires content:draft' : ''}.`].filter(Boolean).join(' '),
        security: operation.access.permission === 'human' || operation.access.humanOnly ? [{ sessionCookie: [] }] : [{ sessionCookie: [] }, { apiKey: [] }],
        'x-permission': operation.access.permission,
        ...(operation.access.draft ? { 'x-draft-permission': 'content:draft' } : {}),
        tags: [operation.path.split('/')[1] ?? 'project'],
        ...(parameters.length ? { parameters } : {}),
        ...(requestBody ? { requestBody } : {}),
        responses: {
          [status]: { description: 'Success.', content, ...(revision ? { headers: {
            ETag: { description: 'Strong edit validator for a versioned working document.', schema: str },
          } } : {}) },
          ...(conditional ? { 412: { description: 'The supplied validator does not match the current document revision.',
            content: { 'application/json': { schema: ref('Error') } } } } : {}),
          ...(operation.id === 'downloadMediaFile' ? { 206: { description: 'Partial content for a Range request.', content }, 416: { description: 'Range not satisfiable.' } } : {}),
          ...Object.fromEntries(Object.keys(errorStatuses).filter(code => mutates || !['413', '415'].includes(code)).map(code => [code, { $ref: `#/components/responses/Error${code}` }])),
        },
        'x-mutates': mutates,
      },
    }
  }
  for (const [name, { input, output, operation }] of business ?? []) {
    const access = operation.access
    const pagination = operation.kind === 'query' && operationPagination(input, output)
    paths[`${apiBase}/admin/management/v1/operations/` + name] = { post: {
      operationId: name, summary: name, 'x-mutates': operation.kind === 'mutation', 'x-operation-kind': operation.kind,
      ...(pagination && { 'x-pagination': pagination }),
      security: access.humanOnly || access.permission === 'human' ? [{ sessionCookie: [] }] : [{ sessionCookie: [] }, { apiKey: [] }],
      ...(operation.rateLimit && { 'x-rate-limit': { limit: operation.rateLimit.limit, windowSeconds: operation.rateLimit.window } }),
      parameters: operation.idempotent ? [{ name: 'Idempotency-Key', in: 'header', required: true,
        schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{16,128}$' } }] : [],
      requestBody: { required: true, content: { 'application/json': { schema: envelope({ input }) } } },
      responses: {
        200: { description: operation.kind === 'mutation' ? 'Committed result.' : 'Query result.', headers: { 'X-Request-Id': { schema: str } }, content: { 'application/json': { schema: operation.kind === 'query' ? envelope({ result: output }) :
          envelope({ result: output, changes: obj({ models: { ...list(str), maxItems: 64, uniqueItems: true }, overflow: bool }) }, ['contractVersion', 'result']) } } },
        ...Object.fromEntries(Object.keys(errorStatuses).map(code => [code, ['409', '429'].includes(code)
          ? { description: errorStatuses[code], headers: { 'Retry-After': { description: 'Minimum wait in seconds when supplied.', schema: int } },
            content: { 'application/json': { schema: ref('Error') } } }
          : { $ref: `#/components/responses/Error${code}` }])),
      },
    } }
  }
  // HEAD mirrors the file download headers without a body.
  const file = paths[`${apiBase}/admin/management/v1/media/{model}/{id}/file`]!
  file.head = { operationId: 'headMediaFile', summary: 'Headers of downloadMediaFile.', parameters: (file.get as { parameters: unknown[] }).parameters, responses: { 200: { description: 'Headers only.' }, 206: { description: 'Headers for a Range request.' }, 404: { description: 'Unknown asset.' } } }
  return {
    openapi: '3.1.0',
    info: {
      title: 'aonida. Management API',
      version: '1',
      description: `Management transport of an aonida application. Callers are signed-in administrators (cookie issued by Aonida at ${apiBase}/auth/sign-in/email) or machine credentials (header x-api-key). A credential is its own actor with explicit permissions, models and locales; it never becomes its issuer and cannot create human sessions. Remote MCP is disabled. Human-only operations reject machine credentials. The server verifies the configured application Host. Mutations require the matching Origin and application/json except for uploads, and respect the installation’s read-only setting. Sending both a session cookie and a key is rejected as ambiguous. Every result and body is versioned by contractVersion 1. Mutations are never retried by clients: an unknown outcome must be inspected before retrying.`,
    },
    servers: [{ url: 'http://127.0.0.1:{port}', variables: { port: { default: '4173' } } }],
    paths,
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'tbd.session_token', description: 'HttpOnly session cookie set by sign-in (with the __Host- prefix in production).' }, apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'A scoped machine credential issued by an administrator. Never accepted in a URL or body.' } },
      schemas: { ...schemas, ...inputs },
      responses: Object.fromEntries(Object.entries(errorStatuses).map(([code, description]) => [`Error${code}`, { description, content: { 'application/json': { schema: ref('Error') } } }])),
    },
  }
}
