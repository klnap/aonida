import type {
  EditorialDefinitionDraft,
  EditorialReviewerSelector,
  EditorialResolvedReviewerPool,
  EditorialValidationContext,
  EditorialValidationIssue,
} from './definitions.js'

const stableId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const referenceId = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/
const plainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
const boundedText = (value: unknown, maximum: number, allowEmpty = false): value is string =>
  typeof value === 'string' && value.length <= maximum && (allowEmpty || !!value.trim())
const knownKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key))

/** Validate untrusted draft data against current compiled capabilities and server-resolved reviewers. */
export async function validateEditorialDraft(input: unknown, context: EditorialValidationContext): Promise<readonly EditorialValidationIssue[]> {
  const issues: EditorialValidationIssue[] = []
  const issue = (path: string, code: EditorialValidationIssue['code'], message: string) => issues.push({ path, code, message })
  if (!plainObject(input) || !knownKeys(input, ['id', 'name', 'description', 'expectedVersion', 'modelIds', 'languageReview', 'steps'])) {
    return [{ path: '', code: 'invalid', message: 'Provide a plain editorial definition object with only supported fields.' }]
  }
  const draft = input as unknown as EditorialDefinitionDraft
  if (!boundedText(draft.id, 80) || !stableId.test(draft.id)) issue('id', 'invalid', 'Use a stable lowercase definition ID.')
  if (!boundedText(draft.name, 120)) issue('name', 'missing', 'Enter a definition name of at most 120 characters.')
  if (draft.description !== undefined && !boundedText(draft.description, 2000, true)) issue('description', 'invalid', 'Description must be at most 2000 characters.')
  if (!Number.isSafeInteger(draft.expectedVersion) || draft.expectedVersion < 1) issue('expectedVersion', 'invalid', 'Expected version must be a positive integer.')

  const modelIds = Array.isArray(draft.modelIds) ? draft.modelIds : []
  if (!Array.isArray(draft.modelIds)) issue('modelIds', 'invalid', 'Model bindings must be a list.')
  else if (modelIds.length > 100) issue('modelIds', 'invalid', 'A definition can bind at most 100 content models.')
  const seenModels = new Set<string>()
  let localized = false
  for (const [index, rawId] of (modelIds.length <= 100 ? modelIds : []).entries()) {
    const path = `modelIds.${index}`
    if (!boundedText(rawId, 120) || !referenceId.test(rawId)) { issue(path, 'invalid', 'Model reference is invalid.'); continue }
    if (seenModels.has(rawId)) { issue(path, 'duplicate', 'A model can be bound only once.'); continue }
    seenModels.add(rawId)
    const model = context.models.get(rawId)
    if (!model || (context.allowedModelIds && !context.allowedModelIds.has(rawId))) { issue(path, 'ineligible', 'This model is unavailable for editorial review.'); continue }
    if (model.lifecycle.drafts === false || !model.publishing ||
      ['create', 'update', 'publish'].some(action => model.lifecycle.actions?.[action as 'create' | 'update' | 'publish'] === false)) {
      issue(path, 'ineligible', 'This model must already support drafts, create and update, and the publish action.')
    }
    localized ||= model.localization !== 'none'
  }
  if (draft.languageReview !== undefined && draft.languageReview !== 'independent' && draft.languageReview !== 'joint') {
    issue('languageReview', 'invalid', 'Choose independent or joint language review.')
  } else if (localized && draft.languageReview === undefined) {
    issue('languageReview', 'missing', 'Choose independent or joint language review for localized models.')
  }

  if (!Array.isArray(draft.steps) || draft.steps.length === 0 || draft.steps.length > 30) {
    issue('steps', 'missing', 'Add between one and 30 review steps.')
    return issues
  }
  const pools = new Map<string, EditorialResolvedReviewerPool | undefined>()
  const stepIds = new Set<string>()
  const stepValues = draft.steps
  for (const [index, rawStep] of stepValues.entries()) {
    const path = `steps.${index}`
    if (!plainObject(rawStep) || !knownKeys(rawStep, ['id', 'name', 'reviewers', 'approvalThreshold', 'editPolicy', 'authorMayApprove', 'returnTo', 'rejectionReason', 'deadlineHours', 'tasks'])) {
      issue(path, 'invalid', 'Step must be an object with only supported fields.')
      continue
    }
    const step = rawStep as unknown as EditorialDefinitionDraft['steps'][number]
    if (!boundedText(step.id, 80) || !stableId.test(step.id) || step.id === 'draft' || step.id === 'ready') issue(`${path}.id`, 'invalid', 'Use a stable lowercase step ID other than draft or ready.')
    else if (stepIds.has(step.id)) issue(`${path}.id`, 'duplicate', 'Step IDs must be unique.')
    else stepIds.add(step.id)
    if (!boundedText(step.name, 120)) issue(`${path}.name`, 'missing', 'Enter a step name of at most 120 characters.')
    if (!['no-edit', 'assigned-reviewer', 'any-reviewer'].includes(step.editPolicy)) issue(`${path}.editPolicy`, 'invalid', 'Choose a supported review edit policy.')
    if (typeof step.authorMayApprove !== 'boolean') issue(`${path}.authorMayApprove`, 'invalid', 'Choose whether authors may approve.')
    if (step.rejectionReason !== 'required' && step.rejectionReason !== 'optional') issue(`${path}.rejectionReason`, 'invalid', 'Choose whether rejection reasons are required.')
    if (step.deadlineHours !== undefined && (!Number.isSafeInteger(step.deadlineHours) || step.deadlineHours < 1 || step.deadlineHours > 8760)) {
      issue(`${path}.deadlineHours`, 'invalid', 'Deadline must be between one hour and one year.')
    }
    if (!plainObject(step.tasks) || !knownKeys(step.tasks, ['enabled', 'notifications']) || typeof step.tasks.enabled !== 'boolean' || typeof step.tasks.notifications !== 'boolean') {
      issue(`${path}.tasks`, 'invalid', 'Set task and notification policy explicitly.')
    }
    if (typeof step.returnTo !== 'string' || (step.returnTo !== 'draft' && !stableId.test(step.returnTo))) {
      issue(`${path}.returnTo`, 'edge', 'Choose draft or a valid earlier step as the return target.')
    } else if (step.returnTo !== 'draft') {
      const target = stepValues.findIndex(candidate => plainObject(candidate) && candidate.id === step.returnTo)
      if (target < 0 || target >= index) issue(`${path}.returnTo`, 'edge', 'Return targets must refer to an earlier step or draft.')
    }

    if (!Array.isArray(step.reviewers) || step.reviewers.length === 0 || step.reviewers.length > 100) {
      issue(`${path}.reviewers`, 'missing', 'Select at least one reviewer pool.')
      continue
    }
    const selectorKeys = new Set<string>()
    const principalKeys = new Set<string>()
    for (const [reviewerIndex, rawSelector] of step.reviewers.entries()) {
      const reviewerPath = `${path}.reviewers.${reviewerIndex}`
      if (!plainObject(rawSelector) || !knownKeys(rawSelector, ['type', 'id']) ||
        (rawSelector.type !== 'user' && rawSelector.type !== 'team' && rawSelector.type !== 'role') ||
        !boundedText(rawSelector.id, 160) || !referenceId.test(rawSelector.id)) {
        issue(reviewerPath, 'invalid', 'Reviewer selector is invalid.')
        continue
      }
      const selector = rawSelector as EditorialReviewerSelector
      const selectorKey = `${selector.type}:${selector.id}`
      if (selectorKeys.has(selectorKey)) issue(reviewerPath, 'duplicate', 'Reviewer selectors must be unique.')
      selectorKeys.add(selectorKey)
      if (!pools.has(selectorKey)) {
        try { pools.set(selectorKey, await context.resolveReviewerPool(selector)) }
        catch { pools.set(selectorKey, undefined) }
      }
      const pool = pools.get(selectorKey)
      if (!pool || !Array.isArray(pool.principalKeys) || pool.principalKeys.length === 0 || pool.principalKeys.some(key => typeof key !== 'string' || !key)) {
        issue(reviewerPath, 'unresolved', 'Reviewer pool is unavailable or has no eligible reviewers.')
      } else {
        for (const key of pool.principalKeys) principalKeys.add(key)
      }
    }
    if (!Number.isSafeInteger(step.approvalThreshold) || step.approvalThreshold < 1) {
      issue(`${path}.approvalThreshold`, 'threshold', 'Approval threshold must be a positive integer.')
    } else if (principalKeys.size > 0 && step.approvalThreshold > principalKeys.size) {
      issue(`${path}.approvalThreshold`, 'threshold', 'Approval threshold exceeds the eligible reviewer count.')
    }
  }
  return issues
}
