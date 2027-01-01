import type { TrustedActor } from 'aonida/contracts/actor'
import type { EditorialDefinitionDraft, EditorialStepDefinition } from './definitions.js'
import { sameEditorialCandidate, type EditorialReviewCandidate } from './review-state.js'

export type EditorialRunStatus = 'draft' | 'in-review' | 'changes-requested' | 'ready' | 'cancelled'
export interface EditorialRunVote { readonly round: number; readonly stepId: string; readonly userId: string }
export interface EditorialRunEvent {
  readonly requestId: string
  readonly round: number
  /** A submission pins the candidate for every subsequent decision in its round. */
  readonly candidate?: EditorialReviewCandidate
  readonly version: number
  readonly action: 'submit' | 'approve' | 'request-changes' | 'resubmit' | 'reassign' | 'cancel'
  readonly actorId: string
  readonly at: string
  readonly stepId?: string
  readonly reason?: string
  readonly targetUserId?: string
}
export interface EditorialReviewRun {
  readonly id: string
  readonly version: number
  readonly definitionId: string
  readonly definitionVersion: number
  readonly definition: EditorialDefinitionDraft
  readonly candidate: EditorialReviewCandidate
  readonly authors: readonly string[]
  readonly status: EditorialRunStatus
  readonly round: number
  readonly stepIndex: number
  readonly assigneeId?: string
  readonly votes: readonly EditorialRunVote[]
  readonly events: readonly EditorialRunEvent[]
}
export type EditorialReviewAction = 'approve' | 'request-changes' | 'resubmit' | 'reassign' | 'cancel'
export interface EditorialReviewRunView extends EditorialReviewRun {
  readonly candidateCurrent: boolean
  readonly candidateStatus: 'current' | 'stale' | 'unavailable'
  readonly stepUnstaffed: boolean
  readonly permittedActions: readonly EditorialReviewAction[]
}
export type EditorialRunCommand =
  | { readonly action: 'submit'; readonly expectedVersion: number }
  | { readonly action: 'resubmit'; readonly expectedVersion: number; readonly candidate: EditorialReviewCandidate }
  | { readonly action: 'approve'; readonly expectedVersion: number }
  | { readonly action: 'request-changes'; readonly expectedVersion: number; readonly reason?: string | undefined }
  | { readonly action: 'reassign'; readonly expectedVersion: number; readonly targetUserId: string }
  | { readonly action: 'cancel'; readonly expectedVersion: number; readonly reason?: string | undefined }
export interface EditorialRunContext {
  readonly requestId: string
  readonly actor: Pick<TrustedActor, 'type' | 'id'>
  readonly eligibleUserIds: ReadonlySet<string>
  readonly now: string
}
export type EditorialRunResult = { readonly ok: true; readonly run: EditorialReviewRun } | {
  readonly ok: false; readonly error: 'stale' | 'invalid' | 'ineligible' | 'unstaffed' | 'reason-required' | 'complete' | 'candidate-unchanged' | 'dependency-unavailable'
}

const event = (run: EditorialReviewRun, action: EditorialRunEvent['action'], context: EditorialRunContext,
  stepId?: string, reason?: string, targetUserId?: string): EditorialRunEvent => ({
  requestId: context.requestId, version: run.version + 1, round: run.round, action, actorId: context.actor.id, at: context.now,
  ...(stepId && { stepId }), ...(reason && { reason }), ...(targetUserId && { targetUserId }),
})

function eligible(step: EditorialStepDefinition, run: EditorialReviewRun, users: ReadonlySet<string>) {
  return new Set([...users].filter(id => id && (step.authorMayApprove || !run.authors.includes(id))))
}

/** Apply the active step edit policy to a current human and reviewer pool. */
export function canEditEditorialCandidate(run: EditorialReviewRun, actorId: string,
  eligibleUserIds: ReadonlySet<string>): boolean {
  if (!actorId) return false
  if (run.status === 'changes-requested') return run.authors.includes(actorId)
  if (run.status !== 'in-review') return true
  const step = run.definition.steps[run.stepIndex]
  if (!step || step.editPolicy === 'no-edit') return false
  const pool = eligible(step, run, eligibleUserIds)
  return pool.has(actorId) && (step.editPolicy !== 'assigned-reviewer' || run.assigneeId === actorId)
}

/** Pure state transition. The caller must lock and persist the run, event and vote atomically. */
export function transitionEditorialRun(run: EditorialReviewRun, command: EditorialRunCommand,
  context: EditorialRunContext): EditorialRunResult {
  if (!Number.isSafeInteger(command.expectedVersion) || command.expectedVersion !== run.version)
    return { ok: false, error: 'stale' }
  if (context.actor.type !== 'user' || !context.actor.id || !Number.isFinite(Date.parse(context.now)))
    return { ok: false, error: 'ineligible' }
  if (run.version < 0 || run.status !== 'draft' && run.version < 1 || run.definitionVersion < 1 || !run.definition.steps.length ||
    !run.definition.steps.every(step => step.approvalThreshold > 0) || run.stepIndex < 0 ||
    run.stepIndex > run.definition.steps.length) return { ok: false, error: 'invalid' }
  const step = run.definition.steps[run.stepIndex]
  const nextVersion = run.version + 1
  const addEvent = (action: EditorialRunEvent['action'], stepId?: string, reason?: string, target?: string) =>
    [...run.events, event(run, action, context, stepId, reason, target)]

  if (command.action === 'submit' || command.action === 'resubmit') {
    const initial = command.action === 'submit' && run.status === 'draft'
    const returning = command.action === 'resubmit' && run.status === 'changes-requested'
    const changedDuringReview = command.action === 'resubmit' && (run.status === 'in-review' || run.status === 'ready')
    if (!initial && !returning && !changedDuringReview) return { ok: false, error: 'invalid' }
    if (Object.values(command.action === 'resubmit' ? command.candidate.mediaVersions ?? {} : run.candidate.mediaVersions ?? {}).includes(null))
      return { ok: false, error: 'dependency-unavailable' }
    if ((returning || changedDuringReview) && !run.authors.includes(context.actor.id)) return { ok: false, error: 'ineligible' }
    if (returning || changedDuringReview) {
      if (command.action !== 'resubmit') return { ok: false, error: 'invalid' }
      const source = command.candidate.source
      const priorSource = run.candidate.source
      let sameSource = source.kind === 'draft' && priorSource.kind === 'draft'
      if (source.kind === 'revision' && priorSource.kind === 'revision') {
        const sourceIds = source.ids ?? {}, priorIds = priorSource.ids ?? {}
        const locales = Object.keys(sourceIds).sort()
        sameSource = source.id === priorSource.id && locales.length === Object.keys(priorIds).length &&
          locales.every(locale => sourceIds[locale] === priorIds[locale])
      }
      if (source.kind === 'campaign' && priorSource.kind === 'campaign')
        sameSource = source.id === priorSource.id && source.version === priorSource.version
      if (command.candidate.model !== run.candidate.model || command.candidate.documentId !== run.candidate.documentId ||
        command.candidate.locale !== run.candidate.locale || JSON.stringify(command.candidate.locales ?? []) !== JSON.stringify(run.candidate.locales ?? []) ||
        !sameSource) return { ok: false, error: 'invalid' }
      if (sameEditorialCandidate(command.candidate, run.candidate)) return { ok: false, error: 'candidate-unchanged' }
    }
    const first = command.action === 'submit' || changedDuringReview ? 0 : run.stepIndex
    if (!Number.isSafeInteger(first) || first < 0 || first >= run.definition.steps.length) return { ok: false, error: 'invalid' }
    const firstStep = run.definition.steps[first]
    if (!firstStep || eligible(firstStep, run, context.eligibleUserIds).size < firstStep.approvalThreshold)
      return { ok: false, error: 'unstaffed' }
    const candidate = command.action === 'resubmit' ? command.candidate : run.candidate
    const round = run.round + 1
    const submission = { ...event(run, command.action, context, firstStep.id), round, candidate }
    const next = { ...run, candidate, version: nextVersion, status: 'in-review' as const, round,
      stepIndex: first, votes: [], events: [...run.events, submission] }
    return { ok: true, run: next }
  }
  if (command.action === 'cancel') {
    if (run.status === 'ready' || run.status === 'cancelled' ||
      !run.authors.includes(context.actor.id) && (!step || !eligible(step, run, context.eligibleUserIds).has(context.actor.id)))
      return { ok: false, error: 'ineligible' }
    return { ok: true, run: { ...run, version: nextVersion, status: 'cancelled',
      events: addEvent('cancel', step?.id, command.reason?.trim()) } }
  }
  if (run.status !== 'in-review' || !step) return { ok: false, error: 'invalid' }
  const pool = eligible(step, run, context.eligibleUserIds)

  if (command.action === 'reassign') {
    if (!pool.has(context.actor.id) || !pool.has(command.targetUserId) || command.targetUserId === context.actor.id)
      return { ok: false, error: 'ineligible' }
    return { ok: true, run: { ...run, version: nextVersion, assigneeId: command.targetUserId,
      events: addEvent('reassign', step.id, undefined, command.targetUserId) } }
  }
  if (pool.size < step.approvalThreshold) return { ok: false, error: 'unstaffed' }
  if (!pool.has(context.actor.id)) return { ok: false, error: 'ineligible' }
  const counted = new Set(run.votes.filter(vote => vote.round === run.round && vote.stepId === step.id && pool.has(vote.userId)).map(vote => vote.userId))
  if (counted.has(context.actor.id)) return { ok: false, error: 'complete' }
  if (command.action === 'request-changes') {
    if (step.rejectionReason === 'required' && !command.reason?.trim()) return { ok: false, error: 'reason-required' }
    const target = command.reason?.trim() || undefined
    const returnIndex = step.returnTo === 'draft' ? 0 : run.definition.steps.findIndex(item => item.id === step.returnTo)
    if (returnIndex < 0) return { ok: false, error: 'invalid' }
    return { ok: true, run: { ...run, version: nextVersion, status: 'changes-requested',
      stepIndex: returnIndex, votes: [...run.votes, { round: run.round, stepId: step.id, userId: context.actor.id }],
      events: addEvent('request-changes', step.id, target) } }
  }
  if (counted.size + 1 < step.approvalThreshold) return { ok: true, run: { ...run, version: nextVersion,
    votes: [...run.votes, { round: run.round, stepId: step.id, userId: context.actor.id }],
    events: addEvent('approve', step.id) } }
  const index = run.stepIndex + 1
  return { ok: true, run: { ...run, version: nextVersion, status: index === run.definition.steps.length ? 'ready' : 'in-review',
    stepIndex: index, votes: [...run.votes, { round: run.round, stepId: step.id, userId: context.actor.id }],
    events: addEvent('approve', step.id) } }
}
