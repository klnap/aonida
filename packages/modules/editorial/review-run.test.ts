import { expect, test } from 'vite-plus/test'
import type { EditorialDefinitionDraft } from './definitions.js'
import { canEditEditorialCandidate, transitionEditorialRun, type EditorialReviewRun } from './review-run.js'

const definition: EditorialDefinitionDraft = {
  id: 'news', name: 'News', expectedVersion: 2, modelIds: ['articles'],
  steps: [
    { id: 'verify', name: 'Verify', reviewers: [], approvalThreshold: 2, editPolicy: 'no-edit', authorMayApprove: false,
      returnTo: 'draft', rejectionReason: 'required', tasks: { enabled: false, notifications: false } },
    { id: 'ready', name: 'Ready', reviewers: [], approvalThreshold: 1, editPolicy: 'no-edit', authorMayApprove: false,
      returnTo: 'verify', rejectionReason: 'required', tasks: { enabled: false, notifications: false } },
  ],
}
const run: EditorialReviewRun = {
  id: 'run-1', version: 1, definitionId: 'news', definitionVersion: 2, definition,
  candidate: { model: 'articles', documentId: 'article-1', version: 4, locale: 'pl', source: { kind: 'draft' } },
  authors: ['author'], status: 'draft', round: 0, stepIndex: 0, votes: [], events: [],
}
const context = (id: string, eligibleUserIds = new Set(['reviewer-1', 'reviewer-2', 'publisher'])) => ({
  actor: { type: 'user', id } as const, eligibleUserIds, requestId: 'test-request', now: '2026-12-31T12:00:00.000Z',
})
const command = (action: Parameters<typeof transitionEditorialRun>[1]['action'], expectedVersion: number, extra = {}) =>
  ({ action, expectedVersion, ...extra }) as Parameters<typeof transitionEditorialRun>[1]

test('requires distinct eligible human votes and advances a step exactly once', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  expect(submitted).toMatchObject({ ok: true, run: { status: 'in-review', round: 1, stepIndex: 0 } })
  if (!submitted.ok) return
  const first = transitionEditorialRun(submitted.run, command('approve', 2), context('reviewer-1'))
  expect(first).toMatchObject({ ok: true, run: { status: 'in-review', stepIndex: 0, votes: [{ userId: 'reviewer-1' }] } })
  if (!first.ok) return
  expect(transitionEditorialRun(first.run, command('approve', 3), context('reviewer-1'))).toEqual({ ok: false, error: 'complete' })
  const second = transitionEditorialRun(first.run, command('approve', 3), context('reviewer-2'))
  expect(second).toMatchObject({ ok: true, run: { status: 'in-review', stepIndex: 1, events: [{ action: 'submit' }, {}, { action: 'approve', stepId: 'verify' }] } })
})

test('completes Verification, Correction, resubmission, Verification, and Ready with exact round history', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const verifiedOnce = transitionEditorialRun(submitted.run, command('approve', 2), context('reviewer-1'))
  if (!verifiedOnce.ok) throw new Error('Expected the first verification vote.')
  const verified = transitionEditorialRun(verifiedOnce.run, command('approve', 3), context('reviewer-2'))
  if (!verified.ok) throw new Error('Expected Verification to complete.')
  const correction = transitionEditorialRun(verified.run,
    command('request-changes', 4, { reason: 'Correct the title.' }), context('reviewer-1'))
  if (!correction.ok) throw new Error('Expected Correction.')
  const resubmitted = transitionEditorialRun(correction.run, {
    action: 'resubmit', expectedVersion: 5,
    candidate: { ...correction.run.candidate, version: correction.run.candidate.version + 1,
      contentDigest: 'a'.repeat(64) },
  }, context('author'))
  if (!resubmitted.ok) throw new Error('Expected a new review round.')
  const reverifiedOnce = transitionEditorialRun(resubmitted.run, command('approve', 6), context('reviewer-1'))
  if (!reverifiedOnce.ok) throw new Error('Expected the first verification vote in round two.')
  const reverified = transitionEditorialRun(reverifiedOnce.run, command('approve', 7), context('reviewer-2'))
  if (!reverified.ok) throw new Error('Expected Verification in round two to complete.')
  const ready = transitionEditorialRun(reverified.run, command('approve', 8), context('publisher'))
  expect(ready).toMatchObject({ ok: true, run: { version: 9, status: 'ready', round: 2, stepIndex: 2,
    votes: [
      { round: 2, stepId: 'verify', userId: 'reviewer-1' },
      { round: 2, stepId: 'verify', userId: 'reviewer-2' },
      { round: 2, stepId: 'ready', userId: 'publisher' },
    ],
    events: [
      { action: 'submit', actorId: 'author', round: 1 },
      { action: 'approve', actorId: 'reviewer-1', stepId: 'verify', round: 1 },
      { action: 'approve', actorId: 'reviewer-2', stepId: 'verify', round: 1 },
      { action: 'request-changes', actorId: 'reviewer-1', reason: 'Correct the title.', round: 1 },
      { action: 'resubmit', actorId: 'author', round: 2 },
      { action: 'approve', actorId: 'reviewer-1', stepId: 'verify', round: 2 },
      { action: 'approve', actorId: 'reviewer-2', stepId: 'verify', round: 2 },
      { action: 'approve', actorId: 'publisher', stepId: 'ready', round: 2 },
    ] } })
})

test('requires reasons and returns to the explicit configured step before a new round', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const requested = transitionEditorialRun(submitted.run, command('request-changes', 2), context('reviewer-1'))
  expect(requested).toEqual({ ok: false, error: 'reason-required' })
  const returned = transitionEditorialRun(submitted.run, command('request-changes', 2, { reason: 'Correct the title.' }), context('reviewer-1'))
  if (!returned.ok) throw new Error('Expected changes request.')
  expect(returned.run).toMatchObject({ status: 'changes-requested', stepIndex: 0 })
  const unchanged = { ...returned.run.candidate, contentDigest:'b'.repeat(64) }
  expect(transitionEditorialRun({ ...returned.run, candidate:unchanged }, {
    action:'resubmit', expectedVersion:3, candidate:{ ...unchanged, version:unchanged.version + 1 },
  }, context('author'))).toEqual({ ok:false, error:'candidate-unchanged' })
  expect(transitionEditorialRun(returned.run, { action:'resubmit', expectedVersion:3, candidate:{ ...returned.run.candidate, version:5,
    contentDigest:'a'.repeat(64) } }, context('author')))
    .toMatchObject({ ok: true, run: { status: 'in-review', round: 2, stepIndex: 0, votes: [] } })
})

test('rechecks staffing and authorization, and pins definition and candidate snapshots', () => {
  expect(transitionEditorialRun(run, command('submit', 1), context('author', new Set(['reviewer-1']))))
    .toEqual({ ok: false, error: 'unstaffed' })
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  expect(transitionEditorialRun(submitted.run, command('approve', 2), context('unknown')))
    .toEqual({ ok: false, error: 'ineligible' })
  expect(submitted.run.definition).toEqual(definition)
  expect(submitted.run.events[0]).toMatchObject({ action: 'submit', actorId: 'author' })
})

test('author approval still requires membership in the configured reviewer pool', () => {
  const authorApprover = { ...run, definition: { ...definition,
    steps: [{ ...definition.steps[0]!, authorMayApprove: true }] } }
  const submitted = transitionEditorialRun(authorApprover, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  expect(transitionEditorialRun(submitted.run, command('approve', 2), context('author')))
    .toEqual({ ok: false, error: 'ineligible' })
  const listedAuthor = transitionEditorialRun(submitted.run, command('approve', 2),
    context('author', new Set(['author', 'reviewer-1', 'reviewer-2'])))
  expect(listedAuthor).toMatchObject({ ok: true, run: { status: 'in-review', votes: [{ userId: 'author' }] } })
})

test('reassignment changes only the assignee and never transfers a vote', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const reassigned = transitionEditorialRun(submitted.run,
    command('reassign', 2, { targetUserId: 'reviewer-2' }), context('reviewer-1'))
  expect(reassigned).toMatchObject({ ok: true, run: { version: 3, assigneeId: 'reviewer-2', votes: [],
    events: [{ action: 'submit' }, { action: 'reassign', actorId: 'reviewer-1', targetUserId: 'reviewer-2' }] } })
  if (!reassigned.ok) return
  const firstVote = transitionEditorialRun(reassigned.run, command('approve', 3), context('reviewer-1'))
  expect(firstVote).toMatchObject({ ok: true, run: { assigneeId: 'reviewer-2', votes: [{ userId: 'reviewer-1' }] } })
})

test('reassignment remains possible below quorum without reducing the vote threshold', () => {
  const threeRequired = { ...run, definition: { ...definition, steps: [{ ...definition.steps[0]!, approvalThreshold: 3 }] } }
  const submitted = transitionEditorialRun(threeRequired, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const understaffed = new Set(['reviewer-1', 'reviewer-2'])
  const reassigned = transitionEditorialRun(submitted.run,
    command('reassign', 2, { targetUserId: 'reviewer-2' }), context('reviewer-1', understaffed))
  expect(reassigned).toMatchObject({ ok: true, run: { version: 3, assigneeId: 'reviewer-2', votes: [],
    events: [{ action: 'submit' }, { action: 'reassign', actorId: 'reviewer-1', targetUserId: 'reviewer-2' }] } })
  expect(transitionEditorialRun(submitted.run, command('approve', 2), context('reviewer-1', understaffed)))
    .toEqual({ ok: false, error: 'unstaffed' })
})

test('a material edit after Ready starts a fresh review round and keeps the prior timeline', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const firstVote = transitionEditorialRun(submitted.run, command('approve', 2), context('reviewer-1'))
  if (!firstVote.ok) throw new Error('Expected the first review vote.')
  const secondVote = transitionEditorialRun(firstVote.run, command('approve', 3), context('reviewer-2'))
  if (!secondVote.ok) throw new Error('Expected the first step to advance.')
  const ready = transitionEditorialRun(secondVote.run, command('approve', 4), context('reviewer-1'))
  if (!ready.ok) throw new Error('Expected review to reach Ready.')
  expect(ready.run.status).toBe('ready')

  const resubmitted = transitionEditorialRun(ready.run, {
    action: 'resubmit', expectedVersion: 5,
    candidate: { ...ready.run.candidate, version: 5, contentDigest: 'a'.repeat(64) },
  }, context('author'))
  expect(resubmitted).toMatchObject({ ok: true, run: { status: 'in-review', round: 2, stepIndex: 0, votes: [],
    events: [{ action: 'submit' }, { action: 'approve' }, { action: 'approve' }, { action: 'approve' }, { action: 'resubmit' }] } })
})

test('uses expected versions to reject concurrent commands and retains audit after cancellation', () => {
  const submitted = transitionEditorialRun(run, command('submit', 1), context('author'))
  if (!submitted.ok) throw new Error('Expected submission.')
  const cancelled = transitionEditorialRun(submitted.run, command('cancel', 2, { reason: 'Withdrawn.' }), context('reviewer-1'))
  expect(cancelled).toMatchObject({ ok: true, run: { status: 'cancelled', events: [{ action: 'submit' }, { action: 'cancel', reason: 'Withdrawn.' }] } })
  expect(transitionEditorialRun(submitted.run, command('approve', 1), context('reviewer-2'))).toEqual({ ok: false, error: 'stale' })
})


test('enforces no-edit, assigned-reviewer and any-reviewer policies by active step', () => {
  const noEdit = { ...run, status: 'in-review' as const, round: 1 }
  expect(canEditEditorialCandidate(noEdit, 'author', new Set(['reviewer-1']))).toBe(false)
  expect(canEditEditorialCandidate(noEdit, 'reviewer-1', new Set(['reviewer-1']))).toBe(false)

  const assignedDefinition = { ...definition, steps: [{ ...definition.steps[0]!, editPolicy: 'assigned-reviewer' as const }] }
  const assigned = { ...run, definition: assignedDefinition, status: 'in-review' as const, round: 1, assigneeId: 'reviewer-1' }
  expect(canEditEditorialCandidate(assigned, 'reviewer-1', new Set(['reviewer-1', 'reviewer-2']))).toBe(true)
  expect(canEditEditorialCandidate(assigned, 'reviewer-2', new Set(['reviewer-1', 'reviewer-2']))).toBe(false)
  expect(canEditEditorialCandidate(assigned, 'reviewer-1', new Set(['reviewer-2']))).toBe(false)

  const anyDefinition = { ...definition, steps: [{ ...definition.steps[0]!, editPolicy: 'any-reviewer' as const }] }
  const any = { ...run, definition: anyDefinition, status: 'in-review' as const, round: 1 }
  expect(canEditEditorialCandidate(any, 'reviewer-2', new Set(['reviewer-1', 'reviewer-2']))).toBe(true)
  expect(canEditEditorialCandidate(any, 'author', new Set(['reviewer-1', 'reviewer-2']))).toBe(false)
  const changesRequested = { ...any, status: 'changes-requested' as const }
  expect(canEditEditorialCandidate(changesRequested, 'author', new Set())).toBe(true)
  expect(canEditEditorialCandidate(changesRequested, 'reviewer-2', new Set(['reviewer-2']))).toBe(false)
})
