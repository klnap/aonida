import type { EditorialStepDefinition } from './definitions.js'

export type EditorialReviewSource =
  | { readonly kind: 'draft' }
  | { readonly kind: 'revision'; readonly id: string; readonly ids?: never }
  | { readonly kind: 'revision'; readonly id?: never; readonly ids: Readonly<Record<string, string>> }
  | { readonly kind: 'campaign'; readonly id: string; readonly version: number }

export interface EditorialReviewCandidate {
  readonly model: string
  readonly documentId: string
  readonly version: number
  /** `null` identifies the shared or unlocalized scope. */
  readonly locale: string | null
  /** Explicit set of localized candidates covered by a joint review. */
  readonly locales?: readonly string[]
  readonly source: EditorialReviewSource
  /** Hash of the exact localized/shared candidate data resolved by Content. */
  readonly contentDigest?: string
  /** Server-resolved effective byte versions by reference path. Null means resolution failed. */
  readonly mediaVersions?: Readonly<Record<string, string | null>>
}

export type EditorialReviewStatus = 'draft' | 'in-review' | 'changes-requested' | 'approved'

export interface EditorialReviewState {
  readonly runVersion: number
  readonly round: number
  readonly status: EditorialReviewStatus
  readonly candidate?: EditorialReviewCandidate
}

export type EditorialReviewCommand =
  | { readonly action: 'submit' | 'resubmit'; readonly expectedRunVersion: number; readonly candidate: EditorialReviewCandidate }
  | { readonly action: 'approve'; readonly expectedRunVersion: number; readonly candidate: EditorialReviewCandidate }
  | { readonly action: 'request-changes'; readonly expectedRunVersion: number; readonly candidate: EditorialReviewCandidate; readonly reason?: string }

type EditorialReviewTransitionPolicy = Pick<EditorialStepDefinition, 'rejectionReason'>

export type EditorialReviewTransitionError =
  | 'stale-state'
  | 'invalid-candidate'
  | 'invalid-transition'
  | 'dependency-unavailable'
  | 'candidate-mismatch'
  | 'candidate-unchanged'
  | 'reason-required'
  | 'invalid-reason'

export type EditorialReviewTransitionResult =
  | { readonly ok: true; readonly state: EditorialReviewState }
  | { readonly ok: false; readonly error: EditorialReviewTransitionError }

function validCandidate(candidate: EditorialReviewCandidate): boolean {
  if (!candidate || typeof candidate !== 'object' || !candidate.source || typeof candidate.source !== 'object')
    return false
  const media = candidate.mediaVersions
  if (media !== undefined && (!media || typeof media !== 'object' || Array.isArray(media) ||
    !Object.entries(media).every(([path, version]) => path.trim() &&
      (version === null || typeof version === 'string' && version.trim())))) return false
  return Boolean(typeof candidate.model === 'string' && candidate.model.trim() &&
    typeof candidate.documentId === 'string' && candidate.documentId.trim() &&
    (candidate.contentDigest === undefined || /^[a-f0-9]{64}$/.test(candidate.contentDigest)) &&
    Number.isSafeInteger(candidate.version) && candidate.version > 0 &&
    (candidate.locale === null || typeof candidate.locale === 'string' && candidate.locale.trim()) &&
    (candidate.locales === undefined || candidate.locale === null && candidate.locales.length > 0 &&
      candidate.locales.every(locale => typeof locale === 'string' && locale.trim()) &&
      new Set(candidate.locales).size === candidate.locales.length &&
      candidate.locales.every((locale, index) => index === 0 || candidate.locales![index - 1]! < locale)) &&
    (candidate.source.kind === 'draft' || candidate.source.kind === 'revision' &&
      (typeof candidate.source.id === 'string' && candidate.source.id.trim() && candidate.source.ids === undefined ||
        candidate.source.id === undefined && Boolean(candidate.source.ids) && Object.keys(candidate.source.ids!).length > 0 &&
        Object.entries(candidate.source.ids!).every(([locale, id]) => locale.trim() && typeof id === 'string' && id.trim()) &&
        candidate.locales !== undefined && Object.keys(candidate.source.ids!).length === candidate.locales.length &&
        candidate.locales.every(locale => Object.hasOwn(candidate.source.kind === 'revision' ? candidate.source.ids! : {}, locale))) ||
      candidate.source.kind === 'campaign' && typeof candidate.source.id === 'string' && candidate.source.id.trim() &&
      Number.isSafeInteger(candidate.source.version) && candidate.source.version > 0))
}

export function sameEditorialCandidate(left: EditorialReviewCandidate, right: EditorialReviewCandidate): boolean {
  if (left.model !== right.model || left.documentId !== right.documentId || left.locale !== right.locale ||
    left.source.kind !== right.source.kind) return false
  if (left.contentDigest !== right.contentDigest) return false
  const leftLocales = left.locales ?? []
  const rightLocales = right.locales ?? []
  if (leftLocales.length !== rightLocales.length || leftLocales.some((locale, index) => locale !== rightLocales[index])) return false
  if (left.contentDigest === undefined && left.version !== right.version) return false
  if (left.source.kind !== 'draft' && left.version !== right.version) return false
  const versions = Object.entries(left.mediaVersions ?? {})
  if (versions.length !== Object.keys(right.mediaVersions ?? {}).length ||
    versions.some(([path, version]) => !Object.hasOwn(right.mediaVersions ?? {}, path) ||
      right.mediaVersions?.[path] !== version)) return false
  if (left.source.kind === 'draft') return true
  if (left.source.kind === 'revision' && right.source.kind === 'revision') {
    if (left.source.id !== right.source.id) return false
    const leftIds = left.source.ids ?? {}, rightIds = right.source.ids ?? {}
    const locales = Object.keys(leftIds).sort()
    return locales.length === Object.keys(rightIds).length && locales.every(locale => leftIds[locale] === rightIds[locale])
  }
  return left.source.kind === right.source.kind && left.source.id === right.source.id &&
    (left.source.kind !== 'campaign' || right.source.kind === 'campaign' && left.source.version === right.source.version)
}

function sameScope(left: EditorialReviewCandidate, right: EditorialReviewCandidate): boolean {
  return left.model === right.model && left.documentId === right.documentId && left.locale === right.locale &&
    JSON.stringify(left.locales ?? []) === JSON.stringify(right.locales ?? [])
}

function snapshot(candidate: EditorialReviewCandidate): EditorialReviewCandidate {
  return Object.freeze({
    ...candidate,
    ...(candidate.mediaVersions && { mediaVersions: Object.freeze({ ...candidate.mediaVersions }) }),
    source: Object.freeze({ ...candidate.source }),
  })
}

/** Apply one optimistic, scope-bound transition without mutating its current state. */
export function transitionEditorialReview(
  current: EditorialReviewState,
  command: EditorialReviewCommand,
  policy: EditorialReviewTransitionPolicy,
): EditorialReviewTransitionResult {
  if (!Number.isSafeInteger(command.expectedRunVersion) || command.expectedRunVersion !== current.runVersion ||
    current.runVersion < 0 || current.runVersion === Number.MAX_SAFE_INTEGER)
    return { ok: false, error: 'stale-state' }
  if (!validCandidate(command.candidate)) return { ok: false, error: 'invalid-candidate' }

  if (Object.values(command.candidate.mediaVersions ?? {}).includes(null))
    return { ok: false, error: 'dependency-unavailable' }

  if (command.action === 'submit' || command.action === 'resubmit') {
    const initial = command.action === 'submit' && current.status === 'draft' && current.candidate === undefined
    const returning = command.action === 'resubmit' && current.status === 'changes-requested' && current.candidate !== undefined
    if (!initial && !returning) return { ok: false, error: 'invalid-transition' }
    if (returning && current.candidate) {
      if (!sameScope(current.candidate, command.candidate)) return { ok: false, error: 'candidate-mismatch' }
      if (sameEditorialCandidate(current.candidate, command.candidate)) return { ok: false, error: 'candidate-unchanged' }
    }
    return {
      ok: true,
      state: {
        runVersion: current.runVersion + 1,
        round: current.round + 1,
        status: 'in-review',
        candidate: snapshot(command.candidate),
      },
    }
  }

  if (command.action !== 'approve' && command.action !== 'request-changes') return { ok: false, error: 'invalid-transition' }
  if (current.status !== 'in-review' || !current.candidate)
    return { ok: false, error: 'invalid-transition' }
  if (!sameEditorialCandidate(current.candidate, command.candidate))
    return { ok: false, error: 'candidate-mismatch' }
  if (command.action === 'request-changes') {
    if (command.reason !== undefined && (typeof command.reason !== 'string' || !command.reason.trim())) return { ok: false, error: 'invalid-reason' }
    if (policy.rejectionReason === 'required' && !command.reason?.trim())
      return { ok: false, error: 'reason-required' }
  }
  return {
    ok: true,
    state: {
      ...current,
      runVersion: current.runVersion + 1,
      status: command.action === 'approve' ? 'approved' : 'changes-requested',
    },
  }
}

/** Resolved inside the publishing transaction. Never accept review evidence from a caller. */
export interface RequiredPublicationReview {
  readonly candidate: EditorialReviewCandidate
  readonly definitionId: string
  readonly definitionVersion: number
  readonly decision: {
    readonly definitionId: string
    readonly definitionVersion: number
    readonly state: EditorialReviewState
  } | null
}

/**
 * Check only review eligibility, after current publication grants have been checked.
 * An explicit unbound result differs from a missing binding lookup. The server
 * supplies one requirement per affected scope, including shared content.
 */
export function publicationReviewBlocker(
  binding: { readonly kind: 'unbound' } | { readonly kind: 'required'; readonly scopes: readonly RequiredPublicationReview[] } | null,
): 'review-unavailable' | 'review-required' | undefined {
  if (binding?.kind === 'unbound') return undefined
  if (binding?.kind !== 'required' || !binding.scopes.length) return 'review-unavailable'
  for (const { candidate, definitionId, definitionVersion, decision } of binding.scopes) {
    if (!definitionId.trim() || !Number.isSafeInteger(definitionVersion) || definitionVersion < 1 ||
      !validCandidate(candidate) || Object.values(candidate.mediaVersions ?? {}).includes(null))
      return 'review-unavailable'
    if (!decision || decision.definitionId !== definitionId || decision.definitionVersion !== definitionVersion ||
      decision.state.status !== 'approved' || !decision.state.candidate || !validCandidate(decision.state.candidate) ||
      !sameEditorialCandidate(decision.state.candidate, candidate)) return 'review-required'
  }
  return undefined
}
