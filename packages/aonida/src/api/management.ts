export type { ManagementConfigurationApplyResponse, ManagementConfigurationPlanResponse, ManagementConfigurationResponse, ManagementModelLocalePolicyResponse, ManagementTranslationResponse } from 'aonida/contracts/management'
import { effectiveModelLocales, modelLocalePolicy } from "@aonida/modules/localization"
import type { LocalizedDashboardText } from "aonida/internal"
import type { CompiledBlock, CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { ContentLocale, ModelLocalePolicy, ProjectLocalizationState } from "aonida/database"
import type { DashboardField } from "aonida/contracts/dashboard"
import type { ContentLocaleInput, TranslationStatus } from "@aonida/modules/localization"
import type { LifecycleMetadata, LocalDocument, LocalizationWorkspace, PublishAllResult, Where } from "../../../modules/content/types.js"
import type { RevisionDocument, RevisionFindResult } from "../../../modules/content/types.js"
import type { Dependency } from "../../../modules/content/integrity.js"
import type { ImpactResult, IntegrityIssue, TrashEntry } from "../../../modules/content/integrity-types.js"
import type { CollectionChangeRecord } from "aonida/contracts/dashboard"
import type { MediaCatalogPage, MediaCatalogQuery, MediaRetirementReview, MediaRetirementRevalidation, MediaUsagePage,
  MediaRetirementConfirmation } from "../../../modules/media/catalog.js"
import type { MediaMetadata } from "../../../modules/media/api.js"
import type { MediaRendition } from "../../../modules/media/rendition.js"
import { OperationError } from "aonida/errors"
import type { AppDiagnostics } from "aonida/internal"
import type { OutboxFailurePage, OutboxStatus } from "aonida/database"
import type { JobExecution, JobSchedule } from "../../../modules/jobs/jobs.js"
import { managementInputSchemas } from "aonida/contracts/management"
import type { ManagementCredentialCreateInput, ManagementCredentialUpdateInput } from '@aonida/modules/auth'
export type { ManagementApplication, ManagementApplicationGrant, ManagementApplicationListResponse, ManagementApplicationRegisterInput, ManagementApplicationRegisterResponse, ManagementApplicationRemoveResponse, ManagementCredential, ManagementCredentialCreateInput, ManagementCredentialCreateResponse, ManagementCredentialListResponse, ManagementCredentialRevokeResponse, ManagementCredentialRotateResponse, ManagementCredentialUpdateInput, ManagementCredentialUpdateResponse } from '@aonida/modules/auth'
export { managementInputSchemas }
import type { ContentFieldAccess, ContentFilterOperator, ContentMediaField } from "aonida/internal"
import type { JsonValue, LocalizationMode, LogicalDataType } from "aonida/models"

export type ManagementText = string | Readonly<Record<string, string>>

/** Supported local Management API operations, not a claim about caller authorization. */
export const managementCapabilities = [
  'tags', 'project.read', 'project.diagnostics', 'schedulingSettings.read', 'schedulingSettings.write', 'models.list', 'models.inspect',
  'locales.list', 'locales.get', 'locales.create', 'locales.update', 'locales.setDefault', 'locales.delete',
  'modelLocales.read', 'modelLocales.update', 'modelLocales.reset',
  'documents.list', 'documents.get', 'documents.create', 'documents.update', 'documents.publish', 'documents.unpublish',
  'documents.singleton.get', 'documents.singleton.save', 'documents.localization', 'documents.quality',
  'documents.publishAll', 'documents.discard', 'documents.createLocale', 'documents.deleteLocale',
  'documents.collectionChanges.preview', 'documents.collectionChanges.execute',
  'documents.lifecycle', 'documents.dependencies', 'documents.impact', 'documents.revisions.list',
  'documents.revisions.get', 'documents.revisions.restore', 'documents.trash.list', 'documents.trash', 'documents.trash.restore',
  'outbox.status', 'outbox.failures', 'outbox.retry', 'credentials.list', 'credentials.create', 'credentials.update', 'credentials.revoke', 'credentials.rotate', 'applications.list', 'applications.register', 'applications.remove',
  'jobs.list', 'jobs.get', 'jobs.cancel', 'jobs.retry', 'schedules.list', 'schedules.create', 'schedules.update', 'schedules.activate', 'schedules.cancel',
  'publicationSchedules.list', 'publicationSchedules.get', 'publicationSchedules.create', 'publicationSchedules.update', 'publicationSchedules.cancel', 'publicationSchedules.retry',
  'editorialCalendar.list',
  'contentReleases.list', 'contentReleases.get', 'contentReleases.create', 'contentReleases.update', 'contentReleases.campaign', 'contentReleases.review', 'contentReleases.publish', 'contentReleases.retry', 'contentReleases.schedule', 'contentReleases.reschedule', 'contentReleases.cancel', 'contentReleases.archive',
  'configuration.export', 'configuration.plan', 'configuration.apply',
  'translation.status', 'translation.field', 'translation.document', 'translation.missing',
  'media.list', 'media.metadata', 'media.file', 'media.usage', 'media.upload', 'media.update', 'media.delete',
  'media.retirement.preview', 'media.retirement.revalidate',
  'redirects.list', 'redirects.create', 'redirects.update', 'redirects.delete',
  'redirects.scopes.list', 'redirects.scopes.create', 'redirects.scopes.update', 'redirects.scopes.delete',
] as const
export type ManagementCapability = typeof managementCapabilities[number]

/** Safe project state for trusted management clients. Contains no infrastructure configuration. */
export interface ManagementProjectSummary {
  readonly initialized: boolean
  readonly projectName?: string
  readonly defaultLocale?: string
  readonly initializedAt?: string
  readonly locales: readonly ContentLocale[]
}

export interface ManagementProjectResponse {
  readonly contractVersion: 1
  readonly project: ManagementProjectSummary
  readonly capabilities: readonly ManagementCapability[]
}
export interface ManagementEditorialCalendarResponse {
  readonly contractVersion: 1
  readonly events: readonly import("aonida/contracts/dashboard").DashboardCalendarEvent[]
}

export interface ManagementAccessRole {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly permissions: readonly string[]
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}
export interface ManagementAccessRoleListResponse { readonly contractVersion: 1; readonly roles: readonly ManagementAccessRole[] }
export interface ManagementAccessRoleResponse { readonly contractVersion: 1; readonly role: ManagementAccessRole }
export interface ManagementAccessRoleDeleteResponse { readonly contractVersion: 1; readonly deleted: true; readonly id: string }
export interface ManagementAccessRoleMembersResponse { readonly contractVersion: 1; readonly members: readonly { readonly id: string; readonly name: string; readonly email: string }[] }
export interface ManagementAccessPermissionListResponse { readonly contractVersion: 1; readonly permissions: readonly import("aonida/models").PermissionDefinition[] }
export interface ManagementAccessUserRolesResponse { readonly contractVersion: 1; readonly userId: string; readonly roles: readonly ManagementAccessRole[]; readonly permissions: readonly string[] }

export interface ManagementAccessRole {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly permissions: readonly string[]
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}
export interface ManagementAccessUser {
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly firstName: string
  readonly lastName: string
  readonly profile: Readonly<Record<string, JsonValue>>
  readonly status: 'active' | 'inactive'
  readonly superAdmin: boolean
  readonly roles: readonly ManagementAccessRole[]
  readonly teamMemberships: readonly ManagementAccessTeamReference[]
  readonly effectiveRoleAssignments: readonly ManagementAccessUserRoleAssignment[]
  readonly permissions: readonly string[]
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}
export interface ManagementAccessTeamReference { readonly id: string; readonly name: string }
export interface ManagementAccessUserRoleAssignment {
  readonly role: ManagementAccessRole
  readonly direct: boolean
  readonly teams: readonly ManagementAccessTeamReference[]
}
export type ManagementAccessUserListResponse = { readonly contractVersion: 1; readonly profileFields: readonly DashboardField[]; } & import('@aonida/sdk/contracts').Paginated<ManagementAccessUser, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementIdentityDirectoryResponse {
  readonly contractVersion: 1
  readonly users: readonly { readonly id: string; readonly name: string }[]
}
export interface ManagementAccessTeam {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly memberCount: number
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}
export interface ManagementAccessTeamMember { readonly userId: string; readonly name: string; readonly email: string; readonly status: 'active' | 'inactive' }
export type ManagementAccessTeamListResponse = { readonly contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<ManagementAccessTeam, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementAccessTeamResponse { readonly contractVersion: 1; readonly team: ManagementAccessTeam }
export interface ManagementAccessTeamDeleteResponse { readonly contractVersion: 1; readonly deleted: true; readonly id: string }
export type ManagementAccessTeamMembersResponse = { readonly contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<ManagementAccessTeamMember, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementAccessTeamCandidatesResponse { readonly contractVersion: 1; readonly users: readonly ManagementAccessTeamMember[] }
export interface ManagementAccessTeamMembersChangeResponse { readonly contractVersion: 1; readonly teamId: string; readonly updated: true }
export interface ManagementAccessTeamRolesResponse { readonly contractVersion: 1; readonly teamId: string; readonly roles: readonly ManagementAccessRole[] }
export interface ManagementAccessAssignableTeamRolesResponse { readonly contractVersion: 1; readonly roles: readonly ManagementAccessRole[] }
export interface ManagementAccessTeamRolesChangeResponse { readonly contractVersion: 1; readonly teamId: string; readonly updated: true }
export type ManagementAccessRoleTeamsResponse = { readonly contractVersion: 1; } & import('@aonida/sdk/contracts').Paginated<ManagementAccessTeam, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementAccessUserTeamsChangeResponse { readonly contractVersion: 1; readonly userId: string; readonly updated: true }
export interface ManagementAccessBulkChangeResponse { readonly contractVersion: 1; readonly updated: true }
export interface ManagementAccessUserResponse { readonly contractVersion: 1; readonly user: ManagementAccessUser }
export interface ManagementAccessRoleListResponse { readonly contractVersion: 1; readonly roles: readonly ManagementAccessRole[] }
export interface ManagementAccessRoleResponse { readonly contractVersion: 1; readonly role: ManagementAccessRole }
export interface ManagementAccessRoleDeleteResponse { readonly contractVersion: 1; readonly deleted: true; readonly id: string }
export interface ManagementAccessRoleMembersResponse { readonly contractVersion: 1; readonly members: readonly { readonly id: string; readonly name: string; readonly email: string }[] }
export interface ManagementAccessPermissionListResponse { readonly contractVersion: 1; readonly permissions: readonly import("aonida/models").PermissionDefinition[] }
export interface ManagementAccessUserRolesResponse { readonly contractVersion: 1; readonly userId: string; readonly roles: readonly ManagementAccessRole[]; readonly effectiveRoleAssignments: readonly ManagementAccessUserRoleAssignment[]; readonly permissions: readonly string[] }

/** Bounded operational evidence. See AppDiagnostics for what each state does and does not prove. */
export interface ManagementDiagnosticsResponse {
  readonly contractVersion: 1
  readonly components: AppDiagnostics & {
    /** Authentication readiness. Never lists users, sessions or secrets. */
    readonly authentication: {
      readonly schema: 'available' | 'incompatible' | 'unavailable'
      readonly administrator: 'provisioned' | 'unprovisioned' | 'unknown'
      readonly recovery: boolean
    }
  }
}

export interface ManagementOutboxStatusResponse { readonly contractVersion: 1; readonly outbox: OutboxStatus }
export interface ManagementOutboxFailuresResponse extends OutboxFailurePage { readonly contractVersion: 1 }
export interface ManagementOutboxRetryResponse { readonly contractVersion: 1; readonly retried: true; readonly eventId: string; readonly target: string }
export type ManagementJobsResponse = { readonly contractVersion: 1 } & import('@aonida/sdk/contracts').Paginated<JobExecution, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementJobResponse { readonly contractVersion: 1; readonly job: JobExecution }
export interface ManagementSchedulesResponse { readonly contractVersion: 1; readonly schedules: readonly JobSchedule[] }
export type ManagementPublicationSchedulesResponse = { readonly contractVersion: 1 } & import('@aonida/sdk/contracts').Paginated<import("../../../modules/content/publication/publication-scheduling.js").PublicationSchedule, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementPublicationScheduleResponse { readonly contractVersion: 1; readonly schedule: import("../../../modules/content/publication/publication-scheduling.js").PublicationSchedule }
export type ManagementContentReleasesResponse = { readonly contractVersion: 1 } & import('@aonida/sdk/contracts').Paginated<import("../../../modules/content/publication/content-releases.js").ContentRelease, import('@aonida/sdk/contracts').PaginationInput>
export interface ManagementContentReleaseResponse { readonly contractVersion: 1; readonly release: import("../../../modules/content/publication/content-releases.js").ContentRelease; readonly review?: { readonly ready: boolean; readonly issues: readonly string[]; readonly findings?: readonly import("../../../modules/content/publication/content-releases.js").ContentReleaseFinding[] } }
export interface ManagementContentReleaseCampaignResponse { readonly contractVersion: 1; readonly releaseVersion: number; readonly member?: import('../../../modules/content/publication/persistence.js').CampaignMember; readonly baseChanged?: boolean; readonly history?: readonly { readonly version: number; readonly author: string }[] }

export interface ManagementLocalesResponse {
  readonly contractVersion: 1
  readonly defaultLocale?: string
  readonly locales: readonly ContentLocale[]
}

export interface ManagementLocaleResponse {
  readonly contractVersion: 1
  readonly locale: ContentLocale
}

export interface ManagementLocaleDeleteResponse {
  readonly contractVersion: 1
  readonly deleted: string
}

export type ManagementLocaleCreateInput = ContentLocaleInput
export type ManagementLocaleUpdateInput = Omit<ContentLocaleInput, 'code'>

export interface ManagementDefaultLocaleInput {
  readonly code: string
}

export interface ManagementModelCapabilities {
  /** Capability metadata describes the compiled model; it does not grant caller access. */
  readonly find: true
  readonly get: true
  readonly create: boolean
  readonly update: true
  readonly localizedVariants: boolean
  readonly publication: boolean
  readonly revisions: boolean
  readonly uploads: boolean
  readonly search: boolean
}

export interface ManagementModelSummary {
  readonly id: string
  readonly label?: ManagementText
  readonly description?: ManagementText
  readonly kind: 'many' | 'single'
  readonly localization: LocalizationMode
  readonly localePolicy?: ModelLocalePolicy
  readonly effectiveLocales: readonly string[]
  readonly publishing: boolean
  readonly lifecycle: import('../models/lifecycle.js').CompiledLifecycle
  readonly contentPublic: boolean
  readonly capabilities: ManagementModelCapabilities
}

export interface ManagementModelListResponse {
  readonly contractVersion: 1
  readonly models: readonly ManagementModelSummary[]
  readonly total: number
}

export interface ManagementFieldSchema {
  readonly name: string
  readonly path: string
  readonly type: string
  readonly dataType: LogicalDataType
  readonly resultType?: import("../models/types.js").ComputationResultType
  readonly expression?: import("../models/types.js").ComputationExpression
  readonly label?: ManagementText
  readonly description?: ManagementText
  readonly placeholder?: LocalizedDashboardText
  readonly prefix?: LocalizedDashboardText
  readonly suffix?: LocalizedDashboardText
  readonly pattern?: string
  readonly defaultFrom?: string
  readonly localized: boolean
  readonly required: boolean
  readonly unique: boolean
  readonly readOnly?: true
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly precision?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly minRows?: number
  readonly maxRows?: number
  readonly source?: string
  readonly alpha?: boolean
  readonly palette?: readonly string[]
  readonly language?: 'javascript' | 'json' | 'text'
  readonly minSelections?: number
  readonly maxSelections?: number
  readonly itemType?: 'string' | 'number' | 'boolean'
  readonly valueType?: 'string' | 'number' | 'boolean'
  readonly minItems?: number
  readonly maxItems?: number
  readonly uniqueItems?: boolean
  readonly unit?: 'seconds' | 'minutes' | 'hours'
  readonly scale?: number
  readonly roundingMode?: import("../models/exact-number.js").DecimalRoundingMode
  readonly minValue?: string
  readonly maxValue?: string
  readonly currencies?: readonly string[]
  readonly options?: readonly { readonly value: string; readonly label: ManagementText }[]
  readonly optionsFrom?: import("../models/types.js").DynamicOptionsSource
  readonly relationTo?: string
  readonly nativeUserDirectory?: true
  readonly filter?: import("../models/types.js").RelationshipFilter
  readonly targets?: readonly string[]
  readonly variants?: readonly { readonly id: string; readonly label: LocalizedDashboardText; readonly valueType: 'string' | 'number' | 'boolean' }[]
  readonly allowedHosts?: readonly string[]
  readonly cardinality?: 'one' | 'many'
  readonly richTextFeatures?: readonly string[]
  readonly excludedRichTextFeatures?: readonly string[]
  readonly content?: {
    readonly public: boolean
    readonly filter?: readonly ContentFilterOperator[]
    readonly sort?: boolean
    readonly search?: boolean
    readonly media?: readonly ContentMediaField[]
  }
  readonly fields?: readonly ManagementFieldSchema[]
  readonly blocks?: readonly {
    readonly id: string
    readonly label?: ManagementText
    readonly description?: ManagementText
    readonly fields: readonly ManagementFieldSchema[]
  }[]
  readonly columns?: readonly ManagementFieldSchema[]
  readonly allowedColumnTypes?: readonly import("../models/types.js").TableColumnType[]
  readonly maxColumns?: number
}

/** Compiled schema description. AppServices validators remain authoritative for writes. */
export interface ManagementModelSchema extends ManagementModelSummary {
  readonly schemaVersion: 1
  readonly authoritativeValidation: 'server'
  readonly fields: readonly ManagementFieldSchema[]
}

export interface ManagementModelResponse {
  readonly contractVersion: 1
  readonly model: ManagementModelSchema
}

export interface ManagementModelLocalePolicyUpdateInput {
  readonly policy: ModelLocalePolicy
  readonly expectedPolicy: ModelLocalePolicy
}

export interface ManagementDocumentCreateInput {
  readonly locale?: string
  readonly data: Readonly<Record<string, JsonValue>>
}

export interface ManagementDocumentUpdateInput {
  readonly locale?: string
  readonly scope?: 'shared' | 'localized'
  readonly data: Readonly<Record<string, JsonValue>>
  /** Required when the model uses versioned publication; absent for unversioned content. */
  readonly expectedVersion?: number
  readonly selectionMappingKeys?: readonly string[]
  readonly selectionMappings?: readonly { readonly key: string; readonly threadId: string; readonly selection: { readonly start: { readonly blockId: string; readonly offset: number }; readonly end: { readonly blockId: string; readonly offset: number }; readonly quote: string; readonly before: string; readonly after: string } | null }[]
}

export interface ManagementDocumentLifecycleInput {
  readonly locale?: string
  readonly expectedVersion: number
  readonly includeShared?: boolean
  readonly impactToken?: string
}

export interface ManagementDocumentCreateLocaleInput {
  readonly locale: string
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedVersion?: number
}

export interface ManagementDocumentListResponse {
  readonly contractVersion: 1
  readonly results: readonly ManagementDocumentListItem[]
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
}

export interface ManagementDocumentListQuery {
  readonly pagination?: import('@aonida/sdk/contracts').Pagination
  readonly locale?: string
  readonly stage?: 'draft' | 'published'
  /** Top-level schema field names; the transport caps this list at 50. */
  readonly fields?: readonly string[]
  readonly where?: Where
  readonly sort?: readonly string[]
}

export interface ManagementDocumentListItem {
  readonly id: string
  readonly localeId?: string
  readonly locale?: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly version?: number
  readonly status?: LocalDocument['status']
  readonly [field: string]: JsonValue | undefined
}

export interface ManagementDocumentResponse {
  readonly contractVersion: 1
  readonly document: LocalDocument
}

export interface ManagementDocumentLifecycleResponse {
  readonly contractVersion: 1
  readonly lifecycle: LifecycleMetadata
}

export interface ManagementDocumentDependenciesResponse {
  readonly contractVersion: 1
  readonly direction: 'incoming' | 'outgoing'
  readonly stage: 'draft' | 'published'
  readonly entries: readonly Dependency[]
  readonly complete: boolean
  readonly unsupported: boolean
  readonly hasMore: boolean
}

export interface ManagementDocumentImpactResponse {
  readonly contractVersion: 1
  readonly impact: ImpactResult
}

export interface ManagementDocumentRevisionsResponse {
  readonly contractVersion: 1
  readonly result: RevisionFindResult
}

export interface ManagementDocumentRevisionResponse {
  readonly contractVersion: 1
  readonly revision: RevisionDocument
}

export interface ManagementTrashResponse {
  readonly contractVersion: 1
  readonly results: readonly TrashEntry[]
  readonly pagination: import('@aonida/sdk/contracts').PaginationResult<import('@aonida/sdk/contracts').PaginationInput>
}

export interface ManagementTrashRestoreResponse {
  readonly contractVersion: 1
  readonly restored: boolean
  readonly model: string
  readonly id: string
}

export interface ManagementMediaListQuery extends MediaCatalogQuery {}

export interface ManagementMediaListResponse {
  readonly contractVersion: 1
  readonly result: MediaCatalogPage
}

export interface ManagementMediaMetadataResponse {
  readonly contractVersion: 1
  readonly metadata: Omit<MediaMetadata, 'key'>
}

export interface ManagementMediaRenditionsResponse {
  readonly contractVersion: 1
  readonly renditions: readonly MediaRendition[]
}

export interface ManagementMediaRenditionResponse {
  readonly contractVersion: 1
  readonly rendition: MediaRendition
}

export interface ManagementMediaUsageResponse {
  readonly contractVersion: 1
  readonly usage: MediaUsagePage
}

export interface ManagementMediaRetirementResponse {
  readonly contractVersion: 1
  readonly review: MediaRetirementReview
}

export interface ManagementMediaRetirementRevalidationResponse {
  readonly contractVersion: 1
  readonly result: MediaRetirementRevalidation
}
export interface ManagementMediaRetirementConfirmationResponse {
  readonly contractVersion: 1
  readonly result: MediaRetirementConfirmation
}

export interface ManagementMediaUploadResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly file: Omit<MediaMetadata, 'key'>
}

export interface ManagementMediaUpdateInput {
  readonly data: Readonly<Record<string, JsonValue>>
  readonly expectedUpdatedAt: string
}

export interface ManagementMediaUpdateResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly updatedAt: string
}

type ManagementInputMap = {
  localeCreate: ContentLocaleInput
  localeUpdate: ManagementLocaleUpdateInput
  defaultLocale: ManagementDefaultLocaleInput
  modelLocalePolicyUpdate: ManagementModelLocalePolicyUpdateInput
  modelLocalePolicyReset: { readonly expectedPolicy: ModelLocalePolicy }
  documentCreate: ManagementDocumentCreateInput
  documentCreateLocale: ManagementDocumentCreateLocaleInput
  documentUpdate: ManagementDocumentUpdateInput & { readonly scope?: 'shared' | 'localized' }
  documentPublish: ManagementDocumentLifecycleInput
  documentUnpublish: { readonly locale?: string; readonly expectedVersion: number; readonly impactToken?: string }
  documentPublishAll: { readonly expectedVersion: number; readonly confirmShared?: boolean; readonly impactToken?: string }
  revisionRestore: Omit<ManagementDocumentLifecycleInput, 'impactToken'>
  documentTrash: { readonly expectedVersion?: number; readonly impactToken: string }
  trashRestore: { readonly trashedAt: string; readonly expectedVersion?: number; readonly impactToken: string }
  documentDeleteLocale: { readonly expectedVersion?: number }
  mediaUpdate: ManagementMediaUpdateInput
  tags: import('../contracts/dashboard/tags.js').TagCommand
  mediaDelete: Record<string, never>
  mediaRetirementRevalidate: Omit<import('../../../modules/media/catalog.js').MediaRetirementRevalidationInput, 'model' | 'id'>
  mediaRetirementConfirm: Omit<import('../../../modules/media/catalog.js').MediaRetirementConfirmationInput, 'model' | 'id'>
  collectionChange: ManagementCollectionChangeInput
  redirectCreate: Omit<import("../database/types.js").RedirectRecordInput, 'origin' | 'scopeId'> & { readonly scopeKey: string }
  redirectUpdate: Omit<import("../database/types.js").RedirectRecordInput, 'origin' | 'scopeId'> & { readonly expectedUpdatedAt: string }
  redirectScopeCreate: import("../database/types.js").RedirectScopeInput
  redirectScopeUpdate: Omit<import("../database/types.js").RedirectScopeInput, 'key'> & { readonly expectedUpdatedAt: string }
  configurationPlan: ManagementConfigurationPlanInput
  outboxRetry: { readonly eventId: string; readonly target: string }
  jobAction: Record<string, never>
  jobScheduleCreate: { readonly name: string; readonly input: unknown; readonly everyMs?: number; readonly cron?: string; readonly timeZone?: string; readonly overlap?: 'allow' | 'skip' }
  jobScheduleUpdate: { readonly input?: unknown; readonly everyMs?: number; readonly cron?: string; readonly timeZone?: string; readonly overlap?: 'allow' | 'skip' }
  schedulingSettingsUpdate: { readonly defaultTimeZone: string }
  jobScheduleActive: { readonly active: boolean }
  publicationScheduleCreate: import("../../../modules/content/publication/publication-scheduling.js").PublicationScheduleInput
  publicationScheduleUpdate: { readonly expectedVersion: number; readonly startsAt?: string; readonly endsAt?: string | null }
  publicationScheduleAction: { readonly expectedVersion: number }
  contentReleaseCreate: import("../../../modules/content/publication/content-releases.js").ContentReleaseInput
  contentReleaseUpdate: import("../../../modules/content/publication/content-releases.js").ContentReleaseInput & { readonly expectedVersion: number }
  contentReleaseAction: { readonly expectedVersion: number }
  contentReleaseCampaign: import('../../../modules/content/publication/campaign.js').CampaignCommand
  contentReleaseSchedule: { readonly expectedVersion: number; readonly at: string; readonly timeZone: string }
  credentialCreate: ManagementCredentialCreateInput
  credentialUpdate: ManagementCredentialUpdateInput
  roleCreate: { readonly name: string; readonly description?: string; readonly permissions: readonly string[] }
  roleUpdate: { readonly name: string; readonly description?: string; readonly permissions: readonly string[]; readonly expectedVersion: number }
  roleAssignments: { readonly roleIds: readonly string[] }
  userUpdate: { readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>> }
  accountProfileUpdate: { readonly expectedVersion: number; readonly firstName: string; readonly lastName: string; readonly profile: Readonly<Record<string, JsonValue>> }
  userStatus: { readonly expectedVersion: number; readonly status: 'active' | 'inactive' }
  teamCreate: { readonly name: string; readonly description?: string }
  teamUpdate: { readonly name: string; readonly description: string; readonly expectedVersion: number }
  teamMembershipChange: { readonly addUserIds: readonly string[]; readonly removeUserIds: readonly string[] }
  teamRoleChange: { readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[] }
  userTeamMembershipChange: { readonly addTeamIds: readonly string[]; readonly removeTeamIds: readonly string[] }
  bulkUserRoleChange: { readonly userIds: readonly string[]; readonly addRoleIds: readonly string[]; readonly removeRoleIds: readonly string[] }
  bulkUserMembershipChange: { readonly add: readonly { readonly userId: string; readonly teamId: string }[]; readonly remove: readonly { readonly userId: string; readonly teamId: string }[] }
  invitationCreate: { readonly email: string; readonly roleIds?: readonly string[]; readonly teamIds?: readonly string[]; readonly expiresInDays: number }
  invitationAccept: { readonly token: string; readonly firstName: string; readonly lastName: string; readonly password: string }
  translation: ManagementTranslationInput
  configurationApply: ManagementConfigurationApplyInput
  importContent: { readonly worksheet?: string; readonly mode: 'create' | 'update' | 'upsert'; readonly mapping?: readonly { readonly column: string; readonly field: string | null }[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null' }
  exportContent: { readonly format: 'json' | 'csv' | 'xlsx'; readonly scope: 'all' | 'filtered' | 'selected'; readonly ids?: readonly string[]; readonly locale?: string; readonly locales?: readonly string[]; readonly stage?: 'draft' | 'published'; readonly publication?: 'draft' | 'published' | 'modified'; readonly translation?: import("../../../modules/content/types.js").TranslationFilter; readonly fields?: readonly string[]; readonly where?: import("../../../modules/content/types.js").Where; readonly sort?: readonly string[] }
}
export type ManagementInputName = keyof ManagementInputMap

/** Shared transport request schemas. The HTTP adapter validates against these same definitions. */
const _schemasCoverEveryInput: Readonly<Record<ManagementInputName, unknown>> = managementInputSchemas
void _schemasCoverEveryInput

/** Validate request wrappers shared by HTTP and developer clients; model field validation stays in Framework. */
export function validateManagementInput<K extends ManagementInputName>(name: K, input: unknown): ManagementInputMap[K] {
  const issues: string[] = []
  validateContractValue(managementInputSchemas[name], input, '$', 0, { issues, visited: 0 })
  if (issues.length) throw new OperationError('INVALID_OPERATION', `Invalid ${name} input: ${issues.slice(0, 8).join('; ')}`)
  return input as ManagementInputMap[K]
}

function validateContractValue(schema: unknown, value: unknown, path: string, depth: number, state: { issues: string[]; visited: number }): void {
  state.visited++
  if (state.visited > 10_000 || depth > 32) { state.issues.push(`${path} exceeds the contract complexity limit`); return }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return
  const rule = schema as Record<string, unknown>
  if (Array.isArray(rule.oneOf)) {
    let matches = 0
    for (const candidate of rule.oneOf) {
      const branch = { issues: [] as string[], visited: state.visited }
      validateContractValue(candidate, value, path, depth + 1, branch)
      state.visited = Math.max(state.visited, branch.visited)
      if (!branch.issues.length) matches++
    }
    if (matches !== 1) state.issues.push(`${path} must match exactly one supported shape`)
    return
  }
  if (Array.isArray(rule.anyOf)) {
    const matches = rule.anyOf.some(candidate => {
      const branch = { issues: [] as string[], visited: state.visited }
      validateContractValue(candidate, value, path, depth + 1, branch)
      state.visited = Math.max(state.visited, branch.visited)
      return branch.issues.length === 0
    })
    if (!matches) state.issues.push(`${path} has an unsupported value`)
    return
  }
  const type = rule.type
  if (type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) { state.issues.push(`${path} must be an object`); return }
    const record = value as Record<string, unknown>
    const properties = rule.properties && typeof rule.properties === 'object' ? rule.properties as Record<string, unknown> : {}
    if (Array.isArray(rule.required)) for (const key of rule.required) if (typeof key === 'string' && !Object.hasOwn(record, key)) state.issues.push(`${path}.${key} is required`)
    if (typeof rule.minProperties === 'number' && Object.keys(record).length < rule.minProperties) state.issues.push(`${path} must contain at least ${rule.minProperties} property`)
    if (typeof rule.maxProperties === 'number' && Object.keys(record).length > rule.maxProperties) state.issues.push(`${path} may contain at most ${rule.maxProperties} properties`)
    for (const [key, child] of Object.entries(record)) {
      const childSchema = Object.hasOwn(properties, key) ? properties[key] : undefined
      if (childSchema === undefined && rule.additionalProperties === false) state.issues.push(`${path}.${key} is not allowed`)
      else if (childSchema !== undefined) validateContractValue(childSchema, child, `${path}.${key}`, depth + 1, state)
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) { state.issues.push(`${path} must be an array`); return }
    if (typeof rule.minItems === 'number' && value.length < rule.minItems) state.issues.push(`${path} must contain at least ${rule.minItems} item`)
    if (typeof rule.maxItems === 'number' && value.length > rule.maxItems) state.issues.push(`${path} may contain at most ${rule.maxItems} items`)
    if (rule.uniqueItems === true && new Set(value).size !== value.length) state.issues.push(`${path} cannot contain duplicates`)
    if (rule.items !== undefined) value.forEach((item, index) => validateContractValue(rule.items, item, `${path}[${index}]`, depth + 1, state))
    return
  }
  if (type === 'null') {
    if (value !== null) state.issues.push(`${path} must be null`)
    return
  }
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) { state.issues.push(`${path} must be a finite number`); return }
  } else if (type === 'string') {
    if (typeof value !== 'string') { state.issues.push(`${path} must be text`); return }
    if (typeof rule.minLength === 'number' && value.length < rule.minLength) state.issues.push(`${path} is too short`)
    if (typeof rule.maxLength === 'number' && value.length > rule.maxLength) state.issues.push(`${path} is too long`)
    if (typeof rule.pattern === 'string' && !new RegExp(rule.pattern).test(value)) state.issues.push(`${path} has an invalid format`)
    if (rule.format === 'date-time' && !Number.isFinite(Date.parse(value))) state.issues.push(`${path} must be a valid date-time`)
  } else if (type === 'integer') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) { state.issues.push(`${path} must be an integer`); return }
    if (typeof rule.minimum === 'number' && value < rule.minimum) state.issues.push(`${path} is below its minimum`)
  } else if (type === 'boolean' && typeof value !== 'boolean') state.issues.push(`${path} must be a boolean`)
  if (Array.isArray(rule.enum) && !rule.enum.includes(value)) state.issues.push(`${path} has an unsupported value`)
  if (Object.hasOwn(rule, 'const') && rule.const !== value) state.issues.push(`${path} has an unsupported value`)
}

export interface ManagementDocumentMutationResult {
  readonly model: string
  readonly id: string
  readonly locale?: string
  readonly version?: number
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly status?: LocalDocument['status']
  readonly changed?: boolean
}

export interface ManagementDocumentMutationResponse {
  readonly contractVersion: 1
  readonly result: ManagementDocumentMutationResult
}

export interface ManagementDocumentLocalizationResponse {
  readonly contractVersion: 1
  readonly workspace: LocalizationWorkspace
}

export interface ManagementDocumentQualityResponse {
  readonly contractVersion: 1
  readonly issues: readonly IntegrityIssue[]
}

export interface ManagementPublishAllResponse {
  readonly contractVersion: 1
  readonly result: PublishAllResult
}

export interface ManagementDocumentTrashResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly trashed: boolean
}

export interface ManagementLocaleVariantDeleteResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly locale: string | undefined
  readonly deleted: boolean
}

export interface ManagementMediaDeleteResponse {
  readonly contractVersion: 1
  readonly model: string
  readonly id: string
  readonly deleted: boolean
}

export interface ManagementConfigurationPlanInput {
  /** Portable configuration (format version 1). Framework validates its structure and meaning. */
  readonly configuration: Readonly<Record<string, JsonValue>>
}

export interface ManagementConfigurationApplyInput {
  /** A plan produced by the plan operation for this project. It is untrusted and recomputed. */
  readonly plan: Readonly<Record<string, JsonValue>>
}

export interface ManagementTranslationStatusResponse extends TranslationStatus {
  readonly contractVersion: 1
}

export interface ManagementTranslationInput {
  readonly sourceLocale: string
  readonly targetLocale: string
  /** Required for the field operation only. */
  readonly field?: string
  /** Optional top-level selection for document and missing-only operations. */
  readonly fields?: readonly string[]
  /** Replace meaningful existing target content. Never accepted by the missing-content operation. */
  readonly overwrite?: boolean
}

export interface ManagementCollectionChangeInput {
  /** Distinct logical document IDs. Framework enforces the batch limit and validates the change. */
  readonly ids: readonly string[]
  readonly change: Readonly<Record<string, JsonValue>>
  readonly token?: string
  readonly confirmShared?: boolean
}

export interface ManagementCollectionChangeResponse {
  readonly contractVersion: 1
  readonly token?: string
  readonly records: readonly CollectionChangeRecord[]
}

// The original JSON responses are closed. Expose routing only with configuration access.
export const routingMediaType = 'application/vnd.aonida.localization+json'

export function managementLocale<T extends { group?: string | null; fallback?: string | null }>(
  { group: _group, fallback: _fallback, ...locale }: T,
) {
  return locale
}

export function managementProjectSummary(project: ProjectLocalizationState): ManagementProjectSummary {
  return {
    initialized: project.initialized,
    ...(project.projectName === undefined ? {} : { projectName: project.projectName }),
    ...(project.defaultLocale === undefined ? {} : { defaultLocale: project.defaultLocale }),
    ...(project.initializedAt === undefined ? {} : { initializedAt: project.initializedAt }),
    locales: project.locales.map(managementLocale),
  }
}

export function managementProjectResponse(project: ProjectLocalizationState): ManagementProjectResponse {
  return { contractVersion: 1, project: managementProjectSummary(project), capabilities: managementCapabilities }
}

export function managementLocalesResponse(project: ProjectLocalizationState): ManagementLocalesResponse {
  return {
    contractVersion: 1,
    ...(project.defaultLocale === undefined ? {} : { defaultLocale: project.defaultLocale }),
    locales: project.locales.map(managementLocale),
  }
}

export function managementModelSummaries(schema: CompiledSchema, project: ProjectLocalizationState): readonly ManagementModelSummary[] {
  return schema.models.map(model => managementModelSummary(model, project))
}

export function managementModelSchema(schema: CompiledSchema, project: ProjectLocalizationState, id: string): ManagementModelSchema | undefined {
  const model = schema.models.find(candidate => candidate.id === id)
  if (!model) return undefined
  return {
    ...managementModelSummary(model, project),
    schemaVersion: 1,
    authoritativeValidation: 'server',
    fields: model.fields.map(managementField),
  }
}

function managementModelSummary(model: CompiledModel, project: ProjectLocalizationState): ManagementModelSummary {
  const localized = model.localization !== 'none'
  return {
    id: model.id,
    ...(model.label === undefined ? {} : { label: model.label }),
    ...(model.description === undefined ? {} : { description: model.description }),
    kind: model.singleton ? 'single' : 'many',
    localization: model.localization,
    ...(localized ? { localePolicy: modelLocalePolicy(model.id, project) } : {}),
    effectiveLocales: localized ? [...effectiveModelLocales(model, project)] : [],
    publishing: model.publishing,
    lifecycle: model.lifecycle,
    contentPublic: model.contentPublic,
    capabilities: {
      find: true,
      get: true,
      create: !model.singleton && !model.upload,
      update: true,
      localizedVariants: localized,
      publication: model.publishing,
      revisions: Boolean(model.lifecycle.revisions),
      uploads: Boolean(model.upload),
      search: Boolean(model.search),
    },
  }
}

function managementField(field: CompiledField): ManagementFieldSchema {
  return {
    name: field.name,
    path: field.path,
    type: field.type,
    dataType: field.dataType,
    ...(field.resultType ? { resultType: field.resultType } : {}),
    ...(field.expression ? { expression: field.expression } : {}),
    ...(field.label === undefined ? {} : { label: field.label }),
    ...(field.description === undefined ? {} : { description: field.description }),
    ...(field.placeholder === undefined ? {} : { placeholder: field.placeholder }),
    ...(field.prefix === undefined ? {} : { prefix: field.prefix }),
    ...(field.suffix === undefined ? {} : { suffix: field.suffix }),
    ...(field.pattern === undefined ? {} : { pattern: field.pattern }),
    ...(field.defaultFrom === undefined ? {} : { defaultFrom: field.defaultFrom }),
    localized: field.localized,
    required: field.required, ...(field.nullable !== undefined && { nullable: field.nullable }),
    unique: field.unique,
    ...(field.readOnly ? { readOnly: true } : {}),
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
    ...(field.step === undefined ? {} : { step: field.step }),
    ...(field.precision === undefined ? {} : { precision: field.precision }),
    ...(field.minLength === undefined ? {} : { minLength: field.minLength }),
    ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
    ...(field.minRows === undefined ? {} : { minRows: field.minRows }),
    ...(field.maxRows === undefined ? {} : { maxRows: field.maxRows }),
    ...(field.source === undefined ? {} : { source: field.source }),
    ...(field.alpha === undefined ? {} : { alpha: field.alpha }),
    ...(field.palette === undefined ? {} : { palette: [...field.palette] }),
    ...(field.language === undefined ? {} : { language: field.language }),
    ...(field.minSelections === undefined ? {} : { minSelections: field.minSelections }),
    ...(field.maxSelections === undefined ? {} : { maxSelections: field.maxSelections }),
    ...('itemType' in field && field.itemType !== undefined ? { itemType: field.itemType } : {}),
    ...('valueType' in field && field.valueType !== undefined ? { valueType: field.valueType } : {}),
    ...(field.minItems === undefined ? {} : { minItems: field.minItems }),
    ...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
    ...(field.uniqueItems === undefined ? {} : { uniqueItems: field.uniqueItems }),
    ...('unit' in field && field.unit !== undefined ? { unit: field.unit } : {}),
    ...('scale' in field && field.scale !== undefined ? { scale: field.scale } : {}),
    ...('roundingMode' in field && field.roundingMode !== undefined ? { roundingMode: field.roundingMode } : {}),
    ...('minValue' in field && field.minValue !== undefined ? { minValue: field.minValue } : {}),
    ...('maxValue' in field && field.maxValue !== undefined ? { maxValue: field.maxValue } : {}),
    ...('currencies' in field && field.currencies !== undefined ? { currencies: [...field.currencies] } : {}),
    ...(field.options ? { options: field.options.map(option => ({ value: option.value, label: option.label })) } : {}),
    ...(field.optionsFrom ? { optionsFrom: field.optionsFrom } : {}),
    ...(field.relationTo ? { relationTo: field.relationTo, cardinality: field.hasMany ? 'many' : 'one' } : {}),
    ...(field.nativeUserDirectory ? { nativeUserDirectory: true as const } : {}),
    ...(field.filter ? { filter: { ...field.filter } } : {}),
    ...(field.targets ? { targets: [...field.targets], cardinality: field.hasMany ? 'many' : 'one' } : {}),
    ...(field.variants ? { variants: field.variants.map(variant => ({ ...variant })) } : {}),
    ...(field.allowedHosts ? { allowedHosts: [...field.allowedHosts] } : {}),
    ...(field.richTextFeatures ? { richTextFeatures: [...field.richTextFeatures] } : {}),
    ...(field.excludedRichTextFeatures ? { excludedRichTextFeatures: [...field.excludedRichTextFeatures] } : {}),
    ...(field.content ? { content: managementContentAccess(field.content) } : {}),
    ...(field.fields ? { fields: field.fields.map(managementField) } : {}),
    ...(field.blocks ? { blocks: field.blocks.map(managementBlock) } : {}),
    ...(field.columns ? { columns: field.columns.map(managementField) } : {}),
    ...(field.allowedColumnTypes ? { allowedColumnTypes: [...field.allowedColumnTypes] } : {}),
    ...(field.type === 'table' ? { maxColumns: field.maxColumns ?? 100, maxRows: field.maxRows ?? 1000 } : {}),
  }
}

function managementBlock(block: CompiledBlock) {
  return {
    id: block.id,
    ...(block.label === undefined ? {} : { label: block.label }),
    ...(block.description === undefined ? {} : { description: block.description }),
    fields: block.fields.map(managementField),
  }
}

function managementContentAccess(content: ContentFieldAccess) {
  return {
    public: content.public,
    ...(content.filter ? { filter: [...content.filter] } : {}),
    ...(content.sort === undefined ? {} : { sort: content.sort }),
    ...(content.search === undefined ? {} : { search: content.search }),
    ...(content.media ? { media: [...content.media] } : {}),
  }
}

