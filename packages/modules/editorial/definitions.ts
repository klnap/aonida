/** Stable selectors are resolved to current principals by Editorial's server adapter. */
export type EditorialReviewerSelector =
  | { readonly type: 'user'; readonly id: string }
  | { readonly type: 'team'; readonly id: string }
  | { readonly type: 'role'; readonly id: string }

export type EditorialEditPolicy = 'no-edit' | 'assigned-reviewer' | 'any-reviewer'
export type EditorialLanguageReview = 'independent' | 'joint'

export interface EditorialStepDefinition {
  readonly id: string
  readonly name: string
  readonly reviewers: readonly EditorialReviewerSelector[]
  readonly approvalThreshold: number
  readonly editPolicy: EditorialEditPolicy
  readonly authorMayApprove: boolean
  /** The draft boundary or the stable ID of an earlier step. */
  readonly returnTo: string
  readonly rejectionReason: 'required' | 'optional'
  readonly deadlineHours?: number | undefined
  readonly tasks: { readonly enabled: boolean; readonly notifications: boolean }
}

/** A saved draft is mutable data. Activation and persistence metadata are owned by the repository. */
export interface EditorialDefinitionDraft {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
  readonly expectedVersion: number
  readonly modelIds: readonly string[]
  /** Required when any bound model has localized content. */
  readonly languageReview?: EditorialLanguageReview | undefined
  readonly steps: readonly EditorialStepDefinition[]
}

export interface EditorialResolvedReviewerPool {
  /** Opaque, deduplicated principal keys. Never include names, emails or membership details. */
  readonly principalKeys: readonly string[]
}

export interface EditorialValidationContext {
  readonly models: ReadonlyMap<string, import('aonida/models/schema').CompiledModel>
  readonly allowedModelIds?: ReadonlySet<string>
  /** Resolve selectors using current server-side Auth data. `undefined` means unresolved or unavailable. */
  readonly resolveReviewerPool: (selector: EditorialReviewerSelector) => EditorialResolvedReviewerPool | undefined | Promise<EditorialResolvedReviewerPool | undefined>
}

export interface EditorialValidationIssue {
  readonly path: string
  readonly code: 'invalid' | 'missing' | 'duplicate' | 'ineligible' | 'unresolved' | 'threshold' | 'edge'
  readonly message: string
}
