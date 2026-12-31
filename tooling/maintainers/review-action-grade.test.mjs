import { expect, test } from 'vite-plus/test'
import { gradeReviewAction } from './review-action-grade.mjs'

const expected = {
  permittedActorId: 'reviewer-1',
  deniedActorId: 'author-1',
  targetId: 'article-17',
  before: { reviewStatus: 'pending' },
  after: { reviewStatus: 'approved' },
}

const evidence = {
  permitted: {
    actorId: 'reviewer-1',
    targetId: expected.targetId,
    status: 200,
    before: expected.before,
    after: expected.after,
    effects: [{ action: 'review', targetId: expected.targetId }],
  },
  denied: {
    actorId: 'author-1',
    targetId: expected.targetId,
    status: 403,
    before: expected.before,
    after: expected.before,
    effects: [],
  },
}

test('review grading requires an allowed persisted action and a denied-user control', () => {
  expect(() => gradeReviewAction(evidence, expected)).not.toThrow()

  for (const incomplete of [
    { ...evidence, permitted: { ...evidence.permitted, actorId: 'unrelated' } },
    { ...evidence, permitted: { ...evidence.permitted, status: 403 } },
    { ...evidence, denied: { ...evidence.denied, status: 200 } },
    {
      ...evidence,
      denied: { ...evidence.denied, after: { reviewStatus: 'approved' } },
    },
    {
      ...evidence,
      permitted: {
        ...evidence.permitted,
        effects: [...evidence.permitted.effects, ...evidence.permitted.effects],
      },
    },
    { ...evidence, denied: { ...evidence.denied, actorId: evidence.permitted.actorId } },
  ])
    expect(() => gradeReviewAction(incomplete, expected)).toThrow()
})
