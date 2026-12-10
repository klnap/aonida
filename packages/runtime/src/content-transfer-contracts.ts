import type { CompiledField, CompiledModel, CompiledSchema } from './schema.js'
import type { JsonValue } from './types.js'
import type { AccessManagementAPI } from '../../modules/native/iam/access-management.js'
import type { LocalAPI, OperationContext } from '../../modules/native/content/types.js'
import type { OperationMessage } from './errors.js'
import type { RichTextFeatureRegistry } from '../../modules/native/content/rich-text/features.js'
import type { JobDefinition, JobExecution, JobsAPI } from '../../modules/native/jobs/jobs.js'
import type { StorageAdapter } from './storage/types.js'
import type { TransferArtifactDatabaseOperations, TransferArtifactRecord } from '../../modules/native/transfer/persistence.js'

/** Versioned, database-independent interchange envelope. Values remain JSON values; precise numbers stay strings. */
export interface ContentTransferDocument {
  readonly model: string
  readonly id?: string
  readonly state?: 'draft' | 'published'
  readonly shared?: Readonly<Record<string, JsonValue>>
  readonly locales?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
  readonly data?: Readonly<Record<string, JsonValue>>
}
export interface ContentTransferFile {
  readonly format: 'aonida-content'
  readonly version: 1
  readonly documents: readonly ContentTransferDocument[]
}
export interface TransferIssue {
  readonly item: number
  readonly path?: string
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly message: string
}
export interface TransferLimits {
  readonly maxBytes?: number
  readonly maxDocuments?: number
  readonly maxDepth?: number
  readonly maxValueBytes?: number
}
export type TransferMode = 'create' | 'update' | 'upsert'
export interface TransferAuthorization {
  readonly context?: OperationContext
  assertModel(input: { model: string; locale?: string; operation: 'read' | 'create' | 'update' | 'write' }): Promise<void> | void
  assertDocument(input: { model: string; id: string; locale?: string; stage?: 'draft' | 'published'; operation: 'read' | 'update' }): Promise<void> | void
  assertFields(input: { model: string; fields: readonly string[]; values?: Readonly<Record<string, JsonValue>>; locale?: string; operation: 'read' | 'write' }): Promise<void> | void
}
export type TransferFormat = 'json' | 'csv' | 'xlsx'
export interface TransferFieldMapping { readonly column: string; readonly field: string | null }
export interface TransferInspection { readonly format: TransferFormat; readonly headers?: readonly string[]; readonly worksheets?: readonly string[]; readonly items: number; readonly preview: readonly Readonly<Record<string, JsonValue>>[] }
export interface TransferValidationResult {
  readonly total: number
  readonly valid: number
  readonly invalid: number
  readonly warnings: number
  readonly creates: number
  readonly updates: number
  readonly issues: readonly TransferIssue[]
  readonly schemaFingerprint: string
}
export interface ImportOptions {
  readonly mode: TransferMode
  readonly match?: { readonly field: string }
  readonly locale?: string
  readonly context?: OperationContext
  readonly authorization: TransferAuthorization
  readonly locales?: (model: CompiledModel) => Promise<readonly string[]>
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: { readonly processed: number; readonly total: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number }) => void | Promise<void>
}
export interface ImportItemResult { readonly index: number; readonly id?: string; readonly outcome: 'created' | 'updated' | 'failed' | 'unknown' | 'not-processed'; readonly issues: readonly TransferIssue[] }
export interface ImportResult { readonly total: number; readonly processed: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number; readonly cancelled: boolean; readonly items: readonly ImportItemResult[] }
export interface ContentTransferAPI {
  importJson(input: { readonly text: string; readonly options: ImportOptions; readonly limits?: TransferLimits }): Promise<ImportResult>
  exportJson(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly ids?: readonly string[]; readonly fields?: readonly string[]; readonly authorization: TransferAuthorization; readonly maxDocuments?: number }): Promise<ContentTransferFile>
  inspect(input: { readonly bytes: Uint8Array; readonly filename: string; readonly worksheet?: string; readonly limits?: TransferLimits }): Promise<TransferInspection>
  validate(input: { readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly TransferFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: TransferMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: TransferAuthorization; readonly limits?: TransferLimits }): Promise<TransferValidationResult>
  importFile(input: { readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly TransferFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: TransferMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: TransferAuthorization; readonly context?: OperationContext; readonly signal?: AbortSignal; readonly limits?: TransferLimits; readonly onProgress?: ImportOptions['onProgress'] }): Promise<ImportResult>
  exportFile(input: TransferExportInput & { readonly authorization: TransferAuthorization }): Promise<{ readonly bytes: Uint8Array; readonly contentType: string; readonly filename: string; readonly count: number }>
}

export interface TransferExportInput {
  readonly model: string
  readonly format: TransferFormat
  readonly locale?: string
  readonly locales?: readonly string[]
  readonly stage?: 'draft' | 'published'
  readonly publication?: 'draft' | 'published' | 'modified'
  readonly translation?: import('../../modules/native/content/types.js').TranslationFilter
  readonly ids?: readonly string[]
  readonly where?: import('../../modules/native/content/types.js').Where
  readonly sort?: readonly string[]
  readonly fields?: readonly string[]
  readonly maxDocuments?: number
}

export interface TransferJobOptions {
  readonly storage: readonly StorageAdapter[]
  readonly artifacts: TransferArtifactDatabaseOperations
  readonly databaseJobs: NonNullable<import('./database/types.js').DatabaseAdapter['jobs']>
  readonly jobs: () => JobsAPI
  readonly authorize: (ownerId: string, model: string, locale: string | undefined, stage: 'draft' | 'published', operation: 'import' | 'export', queryFields?: readonly string[]) => Promise<TransferAuthorization>
  readonly onCleanupError?: (error: unknown) => void
}

export interface ContentTransferBackgroundAPI {
  enqueueImport(input: {
    readonly ownerId: string
    readonly bytes: Uint8Array
    readonly filename: string
    readonly model: string
    readonly worksheet?: string
    readonly mapping?: readonly TransferFieldMapping[]
    readonly idColumn?: string
    readonly localeColumn?: string
    readonly locale?: string
    readonly mode: TransferMode
    readonly matchField?: string
    readonly emptyCell?: 'omit' | 'empty-string' | 'null'
    readonly authorization: TransferAuthorization
  }): Promise<JobExecution>
  enqueueExport(input: { readonly ownerId: string; readonly request: TransferExportInput; readonly authorization: TransferAuthorization }): Promise<JobExecution>
  get(input: { readonly jobId: string; readonly ownerId: string }): Promise<JobExecution | null>
  cancel(input: { readonly jobId: string; readonly ownerId: string }): Promise<boolean>
  download(input: { readonly jobId: string; readonly ownerId: string }): Promise<{ readonly body: ReadableStream<Uint8Array>; readonly size: number; readonly filename: string; readonly contentType: string } | null>
  getOutput(input: { readonly jobId: string; readonly ownerId: string }): Promise<TransferArtifactRecord | null>
  cleanupExpired(now?: Date, limit?: number): Promise<number>
}

export interface ContentTransferOptions {
  readonly richText?: Pick<RichTextFeatureRegistry, 'resolve'>
  readonly validateCustomField?: (field: CompiledField, value: JsonValue, path: string) => OperationMessage | undefined
  readonly locales?: (model: CompiledModel) => Promise<readonly string[]>
}

/** Native Transfer is composed when its module contributes an implementation. */
export type InitializeContentTransfer = (dependencies: {
  readonly api: LocalAPI
  readonly schema: CompiledSchema
  readonly accessManagement: Pick<AccessManagementAPI, 'resolveUser'>
  readonly options: ContentTransferOptions
  readonly background?: Omit<TransferJobOptions, 'authorize'>
}) => {
  readonly api: ContentTransferAPI
  readonly background?: { readonly api: ContentTransferBackgroundAPI; readonly jobs: readonly JobDefinition[] }
}
