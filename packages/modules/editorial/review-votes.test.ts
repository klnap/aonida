import { expect, test } from 'vite-plus/test'
import { evaluateEditorialVote } from './review-votes.js'

const vote = { runId: 'draft-1', round: 2, stepId: 'verify', userId: 'anna' }
const ballot = {
  runId: vote.runId, round: vote.round,
  step: { id: vote.stepId, approvalThreshold: 2, authorMayApprove: false },
  authorIds: new Set(['author']),
  eligibleUserIds: new Set(['anna', 'jo', 'pat', 'author']),
  votes: [vote],
}
const jo = { type: 'user', id: 'jo' } as const

test('counts distinct currently eligible humans in the exact run, round and step', () => {
  const votes = [{ ...vote, round: 1 }, { ...vote, stepId: 'legal' }, { ...vote, runId: 'draft-2' },
    { ...vote, userId: 'author' }, { ...vote, userId: 'disabled' }]
  expect(evaluateEditorialVote({ ...ballot, votes }, jo)).toEqual({
    status: 'accepted', vote: { ...vote, userId: 'jo' }, thresholdReached: false,
  })
  expect(evaluateEditorialVote({ ...ballot, votes: [...votes, vote, vote] }, jo))
    .toMatchObject({ status: 'accepted', thresholdReached: true })
  expect(evaluateEditorialVote(ballot, { ...jo, id: 'anna' })).toEqual({ status: 'duplicate' })
  expect(evaluateEditorialVote({ ...ballot, votes: [vote, { ...vote, userId: 'pat' }] }, jo))
    .toEqual({ status: 'complete' })
})

test('rechecks revoked grants and staffing without transferring old votes', () => {
  expect(evaluateEditorialVote({ ...ballot, eligibleUserIds: new Set(['jo', 'author']) }, jo))
    .toEqual({ status: 'unstaffed' })
  expect(evaluateEditorialVote({ ...ballot, eligibleUserIds: new Set(['jo', 'pat']) }, jo))
    .toMatchObject({ status: 'accepted', thresholdReached: false })
  expect(evaluateEditorialVote({ ...ballot, eligibleUserIds: new Set(['anna']) }, jo))
    .toEqual({ status: 'ineligible' })
})

test('credentials cannot act as reviewers and author approval follows the pinned step', () => {
  for (const type of ['machine', 'delegated'] as const)
    expect(evaluateEditorialVote(ballot, { ...jo, type })).toEqual({ status: 'ineligible' })
  const author = { ...jo, id: 'author' }
  expect(evaluateEditorialVote(ballot, author)).toEqual({ status: 'ineligible' })
  expect(evaluateEditorialVote({ ...ballot, step: { ...ballot.step, authorMayApprove: true } }, author))
    .toMatchObject({ status: 'accepted', thresholdReached: true })
})
