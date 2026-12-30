import { expect, test } from 'vite-plus/test'
import type { CompiledModel } from 'aonida/models/schema'
import type { EditorialDefinitionDraft, EditorialReviewerSelector } from './definitions.js'
import { validateEditorialDraft } from './validation.js'

const model = (id: string, localization: CompiledModel['localization'] = 'none', eligible = true) => ({
  id, localization, publishing: eligible, lifecycle: { drafts: eligible, actions: { publish: true } },
}) as CompiledModel
const draft = (overrides: Partial<EditorialDefinitionDraft> = {}): EditorialDefinitionDraft => ({
  id: 'editorial-review', name: 'Editorial review', expectedVersion: 1,
  modelIds: ['articles'], languageReview: 'joint',
  steps: [{ id: 'copy-edit', name: 'Copy edit', reviewers: [{ type: 'team', id: 'editors' }],
    approvalThreshold: 2, editPolicy: 'assigned-reviewer', authorMayApprove: false,
    returnTo: 'draft', rejectionReason: 'required', tasks: { enabled: true, notifications: false } }],
  ...overrides,
})
const context = (models = [model('articles', 'none')], pools: Record<string, readonly string[]> = { 'team:editors': ['user:a', 'user:b'] }) => ({
  models: new Map(models.map(item => [item.id, item])),
  resolveReviewerPool: (selector: EditorialReviewerSelector) => {
    const principalKeys = pools[`${selector.type}:${selector.id}`]
    return principalKeys ? { principalKeys } : undefined
  },
})

test('accepts a complete definition with a server-resolved eligible reviewer pool', async () => {
  expect(await validateEditorialDraft(draft(), context())).toEqual([])
})

test('rejects models without configured draft and publish capabilities and reports localization choice', async () => {
  const { languageReview: _languageReview, ...withoutLanguageReview } = draft({ modelIds: ['articles', 'legacy'] })
  const issues = await validateEditorialDraft(withoutLanguageReview,
    context([model('articles', 'field'), model('legacy', 'none', false)]))
  expect(issues).toContainEqual({ path: 'modelIds.1', code: 'ineligible',
    message: 'This model must already support drafts, create and update, and the publish action.' })
  expect(issues).toContainEqual({ path: 'languageReview', code: 'missing',
    message: 'Choose independent or joint language review for localized models.' })
})

test('rejects missing reviewer pools, impossible thresholds, duplicate IDs and invalid return edges', async () => {
  const firstStep = draft().steps[0]!
  const value = draft({ steps: [
    { ...firstStep, id: 'first', reviewers: [{ type: 'user', id: 'removed' }, { type: 'role', id: 'reviewer' }], approvalThreshold: 2 },
    { ...firstStep, id: 'first', returnTo: 'later' },
  ] })
  const issues = await validateEditorialDraft(value, context([model('articles')], { 'role:reviewer': ['user:only'] }))
  expect(issues.map(({ path, code }) => [path, code])).toEqual(expect.arrayContaining([
    ['steps.0.reviewers.0', 'unresolved'], ['steps.1.id', 'duplicate'],
    ['steps.0.approvalThreshold', 'threshold'], ['steps.1.returnTo', 'edge'],
  ]))
})

test('rejects unknown fields and does not expose reviewer pool membership in diagnostics', async () => {
  const unknown = { ...draft(), privateField: 'sensitive' }
  expect(await validateEditorialDraft(unknown, context())).toEqual([{
    path: '', code: 'invalid', message: 'Provide a plain review definition object with only supported fields.',
  }])
  const issues = await validateEditorialDraft(draft(), context([model('articles')], {}))
  expect(JSON.stringify(issues)).not.toContain('user:')
  expect(issues[0]?.message).toBe('Reviewer pool is unavailable or has no eligible reviewers.')
})

test('allows unbound drafts and real UUID or numeric model references', async () => {
  expect(await validateEditorialDraft(draft({ modelIds: [] }), context())).toEqual([])
  const uuid = '3b4e23a4-4c57-49f4-a92c-482836fab235'
  const selector = { type: 'user' as const, id: uuid }
  const value = draft({ modelIds: [uuid], steps: [{ ...draft().steps[0]!, reviewers: [selector], approvalThreshold: 1 }] })
  expect(await validateEditorialDraft(value, context([model(uuid)], { [`user:${uuid}`]: [uuid] }))).toEqual([])
})

test('allows base64url model and reviewer references beginning with underscore or hyphen', async () => {
  const value = draft({ modelIds: ['-model'], steps: [{ ...draft().steps[0]!,
    reviewers: [{ type: 'user', id: '_reviewer' }], approvalThreshold: 1 }] })
  expect(await validateEditorialDraft(value,
    context([model('-model')], { 'user:_reviewer': ['_reviewer'] }))).toEqual([])
})

test('rejects reserved step IDs, empty pools, and excessive bindings without walking them', async () => {
  const steps = [{ ...draft().steps[0]!, id: 'ready' }]
  const excessive = draft({ modelIds: Array.from({ length: 101 }, (_, index) => `model-${index}`), steps })
  const issues = await validateEditorialDraft(excessive, context([model('articles')], { 'team:editors': [] }))
  expect(issues.map(({ path, code }) => [path, code])).toEqual(expect.arrayContaining([
    ['modelIds', 'invalid'], ['steps.0.id', 'invalid'], ['steps.0.reviewers.0', 'unresolved'],
  ]))
  expect(issues.filter(item => item.path.startsWith('modelIds.'))).toHaveLength(0)
})

test('resolves a repeated selector once per draft check and rechecks access on the next call', async () => {
  let calls = 0
  const reviewerContext = {
    ...context(),
    async resolveReviewerPool() {
      if (++calls > 1) throw new Error('private-directory-response')
      return { principalKeys: ['one', 'two'] }
    },
  }
  const first = draft().steps[0]!
  const value = draft({ steps: [first, { ...first, id: 'final', returnTo: first.id }] })
  expect(await validateEditorialDraft(value, reviewerContext)).toEqual([])
  expect(calls).toBe(1)
  const issues = await validateEditorialDraft(value, reviewerContext)
  expect(calls).toBe(2)
  expect(issues.map(issue => issue.path)).toEqual(['steps.0.reviewers.0', 'steps.1.reviewers.0'])
  expect(JSON.stringify(issues)).not.toContain('private-directory-response')
})
