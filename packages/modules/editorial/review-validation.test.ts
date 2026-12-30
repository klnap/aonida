import { compileAppSchema } from 'aonida'
import { expect, test } from 'vite-plus/test'
import type { AccessUserState } from '../auth/persistence.js'
import { reviewValidator } from './review-validation.js'
import { resolveReviewerPool } from '../auth/reviewer-pools.js'

const validateReviewDefinition = reviewValidator(resolveReviewerPool)

const fields = [{ name: 'title', type: 'text' }] as const
const { models } = compileAppSchema({ models: [
  { id: 'articles', localization: 'none', fields, lifecycle: { drafts: true } },
  { id: 'products', localization: 'none', fields, lifecycle: { drafts: true } },
  { id: 'contacts', localization: 'none', fields, lifecycle: { drafts: false } },
  { id: 'notes', localization: 'none', fields, lifecycle: { drafts: true, actions: { publish: false } } },
] })
const draft = {
  id: 'release', name: 'Release', expectedVersion: 1, modelIds: ['articles', 'products'],
  steps: [{ id: 'check', name: 'Check', reviewers: [{ type: 'user', id: 'reviewer' }],
    approvalThreshold: 1, editPolicy: 'no-edit', authorMayApprove: false, returnTo: 'draft',
    rejectionReason: 'required', tasks: { enabled: false, notifications: false } }],
}

function access(permission = 'editorial:participate') {
  const role = { id: 'editors', name: 'Editors', permissions: [permission], description: '', createdAt: '', updatedAt: '', version: 1 }
  return {
    async getUserAuthorization(id: string): Promise<AccessUserState | null> {
      return id === 'reviewer' ? {
        userId: id, status: 'active', superAdmin: false, roles: [role], teamMemberships: [],
        effectiveRoleAssignments: [{ role, direct: true, teams: [] }],
      } : null
    },
    async listUsers(): Promise<never> { throw new Error('private membership details') },
  }
}

test('allows eligible article and product models only within the application scope', async () => {
  expect(await validateReviewDefinition(draft, models, access())).toEqual([])
  expect(await validateReviewDefinition(draft, models, access(), new Set(['articles']))).toEqual([
    expect.objectContaining({ path: 'modelIds.1', code: 'ineligible' }),
  ])
  for (const id of ['contacts', 'notes', 'removed']) {
    expect(await validateReviewDefinition({ ...draft, modelIds: [id] }, models, access())).toEqual([
      expect.objectContaining({ path: 'modelIds.0', code: 'ineligible' }),
    ])
  }
})

test('requires the issued participation grant and hides Auth failures', async () => {
  const unresolved = [{ path: 'steps.0.reviewers.0', code: 'unresolved',
    message: 'Reviewer pool is unavailable or has no eligible reviewers.' }]
  expect(await validateReviewDefinition(draft, models, access('editorial:administer'))).toEqual(unresolved)
  const steps = draft.steps.map(step => ({ ...step, reviewers: [{ type: 'team', id: 'private-team' }] }))
  expect(await validateReviewDefinition({ ...draft, steps }, models, access())).toEqual(unresolved)
})
