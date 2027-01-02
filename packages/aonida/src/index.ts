export type { EncryptionConfig } from './encryption.js'
export type { ValidationContext } from './models/validation.js'
export * from './framework.js'
export type { ApplicationCache, CacheWriteOptions, RememberOptions } from './providers/cache/application.js'
export { redisCache } from './providers/cache/redis.js'
export { sqliteCache } from './providers/cache/sqlite.js'
export { memoryCache } from './providers/cache/memory.js'
export { postgresCache, preparePostgresCache } from './providers/cache/postgres.js'
export type { ContentCacheOptions, ContentCacheProvider, ContentCacheStore, ContentCacheStats } from '../../modules/content/public/cache.js'
export * from './api/index.js'
export { sanityStorage } from '@aonida/storage-sanity'
export { localStorage } from '@aonida/storage-local'
export type { LocalStorageOptions } from '@aonida/storage-local'
export { deeplTranslationProvider } from '@aonida/translation-deepl'
export type { DeepLTranslationOptions } from '@aonida/translation-deepl'
export { importExportModule, executeImport, exportContent, parseImportExportJson, parseImportExportCsv, serializeImportExportJson, serializeImportExportCsv } from '@aonida/modules/content-transfer'
export { redirectsModule } from '@aonida/modules/redirects'
import { inspectReferences } from '@aonida/modules/content'
import { createReviewsModule } from '../../modules/editorial/module.js'
import { bindEditorialStore } from '../../modules/editorial/postgres/definitions.js'
import { nativeModule, ownerExecution } from './database/postgres/owner-stores.js'
import { retainPermissionNamespace } from '../../modules/auth/permission-owners.js'
import { resolveReviewerPool } from '../../modules/auth/reviewer-pools.js'

const reviewsNamespace = 'editorial'
export const editorialWorkflowsModule: ReturnType<typeof createReviewsModule> = nativeModule(createReviewsModule(ownerExecution, resolveReviewerPool, inspectReferences), bindEditorialStore, reviewsNamespace)
retainPermissionNamespace(editorialWorkflowsModule, reviewsNamespace)
/** @deprecated Register editorialWorkflowsModule instead. */
export const reviewsModule: typeof editorialWorkflowsModule = editorialWorkflowsModule
/** @deprecated Register editorialWorkflowsModule instead. */
export const editorialModule: typeof editorialWorkflowsModule = editorialWorkflowsModule

export { Config, prepareContentCache } from './application/config.js'
export { translationGlossary } from './models/translation-glossary.js'
export type { AppConfig } from './application/config.js'
export type { IdentityProvider } from '../../modules/auth/authentication.js'
export type { SignInMethod } from '../../modules/auth/interactive-sign-in.js'
export type { AuthenticationEmailConfig, AuthenticationEmailCopy, AuthenticationEmailDataByKind, AuthenticationEmailInput, AuthenticationEmailKind, AuthenticationEmailTemplateInput } from '@aonida/modules/auth/email'
export { createApp } from './application/instance.js'
export { createRequestHost } from './application/request-host.js'
export { Event, Operation } from './application/instance.js'
export type { AppInstance as App, AppAPI, AppAuth, AppContext, AppEvent, AppEventContext as EventContext, AppImportExport, AppLocale, InputParser } from './application/instance.js'
export { where, whereFor } from './application/document-api.js'
export type { ModelPredicate, ModelPredicateBuilder } from './application/document-api.js'


export { Workflow, Step, WorkflowRetry } from '../../modules/workflows/contracts.js'
export type { Steps, RunId, WorkflowSnapshot, WorkflowDefinition, Workflows } from '../../modules/workflows/contracts.js'

export type { ModuleResolver, ModuleServiceContext } from './models/types.js'
export { occurrences, isOpenAt } from './models/calendar.js'
export type { Tags } from './application/tags.js'
export * from './application/facades.js'
