import type { CompiledField, CompiledModel, CompiledSchema } from "aonida/models/schema"
import type { JsonValue } from 'aonida/models'
import type { AccessManagementAPI } from "../auth/access-management.js"
import type { LocalAPI, OperationContext } from "../content/types.js"
import type { OperationMessage } from "aonida/errors"
import type { RichTextFeatureRegistry } from "../content/rich-text/features.js"
import type { JobDefinition, JobExecution, JobsAPI } from "../jobs/jobs.js"
import type { StorageAdapter } from "aonida/storage"
import type { ImportExportArtifactDatabaseOperations, ImportExportArtifactRecord } from "./persistence.js"

/** Versioned, database-independent interchange envelope. Values remain JSON values; precise numbers stay strings. */
export interface ImportExportDocument {
  readonly model: string
  readonly id?: string
  readonly state?: 'draft' | 'published'
  readonly shared?: Readonly<Record<string, JsonValue>>
  readonly locales?: Readonly<Record<string, Readonly<Record<string, JsonValue>>>>
  readonly data?: Readonly<Record<string, JsonValue>>
}
export interface ImportExportFile {
  readonly format: 'aonida-content'
  readonly version: 1
  readonly documents: readonly ImportExportDocument[]
}
export interface ImportExportIssue {
  readonly item: number
  readonly path?: string
  readonly code: string
  readonly severity: 'error' | 'warning'
  readonly message: string
}
export interface ImportExportLimits {
  readonly maxBytes?: number
  readonly maxDocuments?: number
  readonly maxDepth?: number
  readonly maxValueBytes?: number
}
export type ImportMode = 'create' | 'update' | 'upsert'
export interface ImportExportAuthorization {
  readonly context?: OperationContext
  assertModel(input: { model: string; locale?: string; operation: 'read' | 'create' | 'update' | 'write' }): Promise<void> | void
  assertDocument(input: { model: string; id: string; locale?: string; stage?: 'draft' | 'published'; operation: 'read' | 'update' }): Promise<void> | void
  assertFields(input: { model: string; fields: readonly string[]; values?: Readonly<Record<string, JsonValue>>; locale?: string; operation: 'read' | 'write' }): Promise<void> | void
}
export type ImportExportFormat = 'json' | 'csv' | 'xlsx'
export interface ImportFieldMapping { readonly column: string; readonly field: string | null }
export interface ImportExportInspection { readonly format: ImportExportFormat; readonly headers?: readonly string[]; readonly worksheets?: readonly string[]; readonly items: number; readonly preview: readonly Readonly<Record<string, JsonValue>>[] }
/** Server-side preconditions. Never accept this structure from a browser. */
export interface ImportReview {
  readonly binding: string
  readonly targets: readonly string[]
  readonly items?: readonly number[] | undefined
}
export interface ImportValidationResult {
  readonly reviewId?: string
  readonly total: number
  readonly valid: number
  readonly invalid: number
  readonly warnings: number
  readonly creates: number
  readonly updates: number
  readonly issues: readonly ImportExportIssue[]
  readonly schemaFingerprint: string
}
export interface ImportOptions {
  readonly mode: ImportMode
  readonly match?: { readonly field: string }
  readonly locale?: string
  readonly context?: OperationContext
  readonly authorization: ImportExportAuthorization
  readonly locales?: (model: CompiledModel) => Promise<readonly string[]>
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: { readonly processed: number; readonly total: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number }) => void | Promise<void>
}
export interface ImportItemResult { readonly index: number; readonly sourceRows?: readonly number[]; readonly id?: string; readonly outcome: 'created' | 'updated' | 'failed' | 'unknown' | 'not-processed'; readonly issues: readonly ImportExportIssue[] }
export interface ImportResult { readonly total: number; readonly processed: number; readonly created: number; readonly updated: number; readonly failed: number; readonly unknown: number; readonly cancelled: boolean; readonly items: readonly ImportItemResult[] }
export interface ImportExportAPI {
  importJson(input: { readonly text: string; readonly options: ImportOptions; readonly limits?: ImportExportLimits }): Promise<ImportResult>
  exportJson(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly ids?: readonly string[]; readonly fields?: readonly string[]; readonly authorization: ImportExportAuthorization; readonly maxDocuments?: number }): Promise<ImportExportFile>
  inspect(input: { readonly bytes: Uint8Array; readonly filename: string; readonly worksheet?: string; readonly limits?: ImportExportLimits }): Promise<ImportExportInspection>
  validate(input: { readonly items?: readonly number[]; readonly captureReview?: (review: ImportReview) => void; readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly ImportFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: ImportMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: ImportExportAuthorization; readonly limits?: ImportExportLimits }): Promise<ImportValidationResult>
  importFile(input: { readonly review?: ImportReview; readonly bytes: Uint8Array; readonly filename: string; readonly model: string; readonly worksheet?: string; readonly mapping?: readonly ImportFieldMapping[]; readonly idColumn?: string; readonly localeColumn?: string; readonly locale?: string; readonly mode: ImportMode; readonly matchField?: string; readonly emptyCell?: 'omit' | 'empty-string' | 'null'; readonly authorization: ImportExportAuthorization; readonly context?: OperationContext; readonly signal?: AbortSignal; readonly limits?: ImportExportLimits; readonly onProgress?: ImportOptions['onProgress'] }): Promise<ImportResult>
  exportFile(input: ExportInput & { readonly authorization: ImportExportAuthorization }): Promise<{ readonly bytes: Uint8Array; readonly contentType: string; readonly filename: string; readonly count: number }>
}

export interface ExportInput {
  readonly model: string
  readonly format: ImportExportFormat
  readonly locale?: string
  readonly locales?: readonly string[]
  readonly stage?: 'draft' | 'published'
  readonly publication?: 'draft' | 'published' | 'modified'
  readonly translation?: import("../content/types.js").TranslationFilter
  readonly ids?: readonly string[]
  readonly where?: import("../content/types.js").Where
  readonly sort?: readonly string[]
  readonly fields?: readonly string[]
  readonly maxDocuments?: number
}

export type TransferGrant = Pick<NonNullable<OperationContext['authorization']>, 'roles' | 'permissions' | 'superAdmin'>

export interface TransferJobOptions {
  readonly storage: StorageAdapter
  readonly artifacts: ImportExportArtifactDatabaseOperations
  readonly databaseJobs: NonNullable<import("aonida/database").DatabaseAdapter['jobs']>
  readonly jobs: () => JobsAPI
  readonly authorize: (ownerId: string, model: string, locale: string | undefined, stage: 'draft' | 'published', operation: 'import' | 'export', grant: TransferGrant, queryFields?: readonly string[]) => Promise<ImportExportAuthorization>
  readonly onCleanupError?: (error: unknown) => void
}

export interface ImportExportBackgroundAPI {
  enqueueImport(input: {
    readonly review?: ImportReview
    readonly ownerId: string
    readonly bytes: Uint8Array
    readonly filename: string
    readonly model: string
    readonly worksheet?: string
    readonly mapping?: readonly ImportFieldMapping[]
    readonly idColumn?: string
    readonly localeColumn?: string
    readonly locale?: string
    readonly mode: ImportMode
    readonly matchField?: string
    readonly emptyCell?: 'omit' | 'empty-string' | 'null'
    readonly authorization: ImportExportAuthorization
  }): Promise<JobExecution>
  enqueueExport(input: { readonly ownerId: string; readonly request: ExportInput; readonly authorization: ImportExportAuthorization }): Promise<JobExecution>
  get(input: { readonly jobId: string; readonly ownerId: string }): Promise<JobExecution | null>
  cancel(input: { readonly jobId: string; readonly ownerId: string }): Promise<boolean>
  download(input: { readonly jobId: string; readonly ownerId: string }): Promise<{ readonly body: ReadableStream<Uint8Array>; readonly size: number; readonly count?: number; readonly filename: string; readonly contentType: string } | null>
  getOutput(input: { readonly jobId: string; readonly ownerId: string }): Promise<ImportExportArtifactRecord | null>
  cleanupExpired(now?: Date, limit?: number): Promise<number>
}

export interface ImportExportOptions {
  readonly richText?: Pick<RichTextFeatureRegistry, 'resolve'>
  readonly validateCustomField?: (field: CompiledField, value: JsonValue, path: string) => OperationMessage | undefined
  readonly locales?: (model: CompiledModel) => Promise<readonly string[]>
}

/** Native Transfer is composed when its module contributes an implementation. */
export type InitializeImportExport = (dependencies: {
  readonly api: LocalAPI
  readonly schema: CompiledSchema
  readonly accessManagement: Pick<AccessManagementAPI, 'resolveUser' | 'operationContext'>
  readonly options: ImportExportOptions
  readonly background?: Omit<TransferJobOptions, 'authorize' | 'storage'> & { readonly storage?: StorageAdapter }
}) => {
  readonly api: ImportExportAPI
  readonly background?: { readonly api: ImportExportBackgroundAPI; readonly jobs: readonly JobDefinition[] }
}
