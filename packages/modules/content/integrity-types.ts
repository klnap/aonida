import type { FieldIssue } from "aonida/errors"
import type { OperationContext } from './types.js'
import type { Dependency } from './integrity.js'

export interface IntegrityTarget {
  readonly model: string
  readonly id: string
  readonly locale?: string
}

export type IntegrityOperation = 'publish' | 'publish-all' | 'unpublish' | 'trash' | 'restore' | 'purge'
export interface ImpactInput extends IntegrityTarget {
  readonly operation: IntegrityOperation
  readonly includeShared?: boolean
  /** Evaluate publication with this retained revision as the selected locale source. */
  readonly revisionId?: string
  /** Use this retained revision as the one shared-field source for a release's other locales. */
  readonly sharedRevisionId?: string
  readonly context?: OperationContext
}
export interface IntegrityIssue extends FieldIssue {
  readonly severity: 'blocking' | 'warning' | 'info'
  readonly ruleId?: string
}
export interface ImpactResult {
  readonly permanentDeletion?: {
    readonly revisions: number
    readonly checkpoints: number
    readonly comments: number
    readonly threads: number
    readonly historicalReferences?: number
  }
  readonly version?: number
  readonly status: 'ready' | 'warnings' | 'blocked' | 'unavailable'
  readonly issues: readonly IntegrityIssue[]
  readonly locales: readonly string[]
  readonly sharedImpact: boolean
  readonly dependencies: readonly Dependency[]
  readonly token: string
}

export interface TrashEntry {
  readonly model: string
  readonly id: string
  readonly title: string
  readonly locales: readonly string[]
  readonly trashedAt: string
  readonly actorId?: string
  readonly version?: number
  readonly recordCapabilities?: { readonly update: boolean; readonly delete: boolean; readonly restore: boolean; readonly publish: boolean; readonly unpublish: boolean }
}

export interface RestoreTrashInput extends IntegrityTarget {
  readonly trashedAt: string
  readonly expectedVersion?: number
  readonly impactToken?: string
  readonly context?: OperationContext
}

export type PurgeTrashInput = Omit<RestoreTrashInput, 'locale' | 'impactToken'> & { readonly impactToken: string }

export interface PurgeTrashResult {
  readonly deleted: true
  readonly model: string
  readonly id: string
  readonly operationId: string
}
