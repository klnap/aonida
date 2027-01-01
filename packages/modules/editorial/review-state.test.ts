import { expect, test } from 'vite-plus/test'
import {
  transitionEditorialReview,
  publicationReviewBlocker,
  sameEditorialCandidate,
  type RequiredPublicationReview,
  type EditorialReviewCandidate,
  type EditorialReviewState,
} from './review-state.js'

const policy = { rejectionReason: 'required' } as const
const draftState: EditorialReviewState = { runVersion: 0, round: 0, status: 'draft' }
const candidate = (overrides: Partial<EditorialReviewCandidate> = {}): EditorialReviewCandidate => ({
  model: 'articles',
  documentId: 'article-1',
  version: 4,
  locale: 'pl',
  source: { kind: 'draft' },
  ...overrides,
})
const transition = (state: EditorialReviewState, action: 'submit' | 'resubmit' | 'approve' | 'request-changes',
  reviewed = candidate(), extra: { reason?: string } = {}) => {
  const command = { expectedRunVersion: state.runVersion, candidate: reviewed }
  if (action === 'request-changes')
    return transitionEditorialReview(state, { ...command, action, ...extra }, policy)
  if (action === 'approve')
    return transitionEditorialReview(state, { ...command, action }, policy)
  return transitionEditorialReview(state, { ...command, action }, policy)
}

test('submission pins the saved candidate, locale, and source through approval', () => {
  const submitted = transition(draftState, 'submit')
  expect(submitted).toMatchObject({
    ok: true,
    state: { runVersion: 1, round: 1, status: 'in-review', candidate: candidate() },
  })
  if (!submitted.ok) return
  const approved = transition(submitted.state, 'approve')
  expect(approved).toMatchObject({
    ok: true,
    state: { runVersion: 2, round: 1, status: 'approved', candidate: candidate() },
  })
  expect(draftState).toEqual({ runVersion: 0, round: 0, status: 'draft' })
})

test('rejects votes for another version, locale, source, document, or stale run', () => {
  expect(transition(draftState, 'submit', candidate({ version: 0 })))
    .toEqual({ ok: false, error: 'invalid-candidate' })
  const submitted = transition(draftState, 'submit')
  if (!submitted.ok) throw new Error('Expected submission to succeed.')
  for (const mismatched of [
    candidate({ version: 5 }),
    candidate({ locale: 'en' }),
    candidate({ source: { kind: 'revision', id: 'revision-4' } }),
    candidate({ documentId: 'article-2' }),
  ]) {
    expect(transition(submitted.state, 'approve', mismatched)).toEqual({ ok: false, error: 'candidate-mismatch' })
  }
  expect(transitionEditorialReview(submitted.state, {
    action: 'approve', expectedRunVersion: 0, candidate: candidate(),
  }, policy)).toEqual({ ok: false, error: 'stale-state' })
})

test('requires a configured change reason and resubmits only a new candidate in the same scope', () => {
  const submitted = transition(draftState, 'submit')
  if (!submitted.ok) throw new Error('Expected submission to succeed.')
  expect(transition(submitted.state, 'request-changes')).toEqual({ ok: false, error: 'reason-required' })
  const returned = transition(submitted.state, 'request-changes', candidate(), { reason: 'Correct the title.' })
  expect(returned).toMatchObject({ ok: true, state: { runVersion: 2, round: 1, status: 'changes-requested' } })
  if (!returned.ok) return
  expect(transition(returned.state, 'resubmit')).toEqual({ ok: false, error: 'candidate-unchanged' })
  const nextCandidate = candidate({ version: 5 })
  const resubmitted = transition(returned.state, 'resubmit', nextCandidate)
  expect(resubmitted).toMatchObject({
    ok: true,
    state: { runVersion: 3, round: 2, status: 'in-review', candidate: nextCandidate },
  })
  expect(transition(returned.state, 'resubmit', candidate({ locale: 'en', version: 5 })))
    .toEqual({ ok: false, error: 'candidate-mismatch' })
})

test('retained revisions remain distinct candidates even when they share a version and content scope', () => {
  const revision = candidate({ source: { kind: 'revision', id: 'revision-a' } })
  const submitted = transition(draftState, 'submit', revision)
  if (!submitted.ok) throw new Error('Expected revision submission to succeed.')
  expect(transition(submitted.state, 'approve', candidate({
    source: { kind: 'revision', id: 'revision-b' },
  }))).toEqual({ ok: false, error: 'candidate-mismatch' })
})

test('joint retained revision identities cover the complete locale set', () => {
  const joint = candidate({ locale: null, locales: ['en', 'pl'],
    source: { kind: 'revision', ids: { en: 'revision-en', pl: 'revision-pl' } } })
  const submitted = transition(draftState, 'submit', joint)
  if (!submitted.ok) throw new Error('Expected joint retained revisions to submit.')
  expect(transition(submitted.state, 'approve', joint)).toMatchObject({ ok: true, state: { status: 'approved' } })
  expect(transition(submitted.state, 'approve', candidate({ ...joint,
    source: { kind: 'revision', ids: { pl: 'revision-pl', en: 'revision-en' } } }))).toMatchObject({ ok: true })
  expect(transition(submitted.state, 'approve', candidate({ ...joint, source: { kind: 'revision',
    ids: { en: 'revision-en', pl: 'revision-other' } } }))).toEqual({ ok: false, error: 'candidate-mismatch' })
  expect(transition(draftState, 'submit', candidate({ ...joint, source: { kind: 'revision', ids: { en: 'revision-en' } } })))
    .toEqual({ ok: false, error: 'invalid-candidate' })
})

test('campaign source versions remain distinct from revisions and each other', () => {
  const first = candidate({ source: { kind: 'campaign', id: 'release-1', version: 1 } })
  const second = candidate({ source: { kind: 'campaign', id: 'release-1', version: 2 } })
  const submitted = transition(draftState, 'submit', first)
  if (!submitted.ok) throw new Error('Expected campaign submission to succeed.')
  expect(transition(submitted.state, 'approve', second)).toEqual({ ok: false, error: 'candidate-mismatch' })
  expect(transition(submitted.state, 'approve', candidate({ source: { kind: 'revision', id: 'release-1' } })))
    .toEqual({ ok: false, error: 'candidate-mismatch' })
})

test('restored revisions and independent release copies never inherit a prior run identity', () => {
  const retained = candidate({ source: { kind: 'revision', id: 'revision-original' } })
  const restored = candidate({ source: { kind: 'revision', id: 'revision-restored' } })
  const releaseCopy = candidate({ source: { kind: 'campaign', id: 'release-copy', version: 1 } })
  for (const reviewed of [retained, releaseCopy]) {
    const submitted = transition(draftState, 'submit', reviewed)
    if (!submitted.ok) throw new Error('Expected candidate submission to succeed.')
    expect(transition(submitted.state, 'approve', reviewed)).toMatchObject({
      ok: true, state: { status: 'approved', candidate: reviewed },
    })
  }
  expect(sameEditorialCandidate(retained, restored)).toBe(false)
  expect(sameEditorialCandidate(retained, releaseCopy)).toBe(false)
  expect(sameEditorialCandidate(releaseCopy, {
    ...releaseCopy, source: { kind: 'campaign', id: 'another-release', version: 1 },
  })).toBe(false)
})

test('pins effective media bytes and distinguishes a replacement from an unresolved dependency', () => {
  const versions = { cover: 'file-A/v1', logo: 'file-B/v2' }
  const submitted = transition(draftState, 'submit', candidate({ mediaVersions: versions }))
  if (!submitted.ok) throw new Error('Expected submission to succeed.')
  versions.cover = 'file-A/v2'
  for (const mediaVersions of [versions, { logo: 'file-B/v2' }, undefined]) {
    expect(transition(submitted.state, 'approve', candidate(mediaVersions ? { mediaVersions } : {})))
      .toEqual({ ok: false, error: 'candidate-mismatch' })
  }
  const unresolved = candidate({ mediaVersions: { cover: null, logo: 'file-B/v2' } })
  expect(transition(submitted.state, 'approve', unresolved))
    .toEqual({ ok: false, error: 'dependency-unavailable' })
  expect(transition(draftState, 'submit', unresolved))
    .toEqual({ ok: false, error: 'dependency-unavailable' })
  // Regenerating a thumbnail or editing metadata leaves the pinned bytes unchanged.
  const pinned = candidate({ mediaVersions: { logo: 'file-B/v2', cover: 'file-A/v1' } })
  expect(transition(submitted.state, 'approve', pinned)).toMatchObject({ ok: true, state: { status: 'approved' } })
})

test('uses scoped content evidence instead of a global row version when available', () => {
  const pinned = candidate({ version:4, contentDigest:'a'.repeat(64) })
  expect(sameEditorialCandidate(pinned, { ...pinned, version:5 })).toBe(true)
  expect(sameEditorialCandidate(pinned, { ...pinned, version:5, contentDigest:'b'.repeat(64) })).toBe(false)
  expect(sameEditorialCandidate(pinned, { ...pinned, version:5, locale:'en' })).toBe(false)
})

test('publication requires an exact approval for every governed scope and the pinned definition', () => {
  const approved = (reviewed: EditorialReviewCandidate): RequiredPublicationReview => {
    const submitted = transition(draftState, 'submit', reviewed)
    if (!submitted.ok) throw new Error('Expected submission.')
    const result = transition(submitted.state, 'approve', reviewed)
    if (!result.ok) throw new Error('Expected approval.')
    const definition = { definitionId: 'news', definitionVersion: 1 }
    return { ...definition, candidate: reviewed, decision: { ...definition, state: result.state } }
  }
  const pl = approved(candidate())
  const shared = approved(candidate({ locale: null, mediaVersions: { cover: 'photo/v1' } }))
  const check = (...scopes: RequiredPublicationReview[]) => publicationReviewBlocker({ kind: 'required', scopes })
  expect(publicationReviewBlocker({ kind: 'unbound' })).toBeUndefined()
  expect(publicationReviewBlocker(null)).toBe('review-unavailable')
  expect(check()).toBe('review-unavailable')
  expect(check(pl, shared)).toBeUndefined()
  for (const change of [
    { decision: null },
    { decision: pl.decision },
    { definitionId: 'other' },
    { definitionVersion: 2 },
    { candidate: { ...shared.candidate, version: 5 } },
    { candidate: { ...shared.candidate, source: { kind: 'revision', id: 'snapshot' } as const } },
    { candidate: { ...shared.candidate, mediaVersions: { cover: 'photo/v2' } } },
  ]) {
    expect(check(pl, { ...shared, ...change })).toBe('review-required')
    expect(check(pl)).toBeUndefined()
  }
  expect(check(pl, { ...shared, candidate: { ...shared.candidate, mediaVersions: { cover: null } } }))
    .toBe('review-unavailable')
})
