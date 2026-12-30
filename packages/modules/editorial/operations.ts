import type { DatabaseTransaction } from 'aonida/database'
import { OperationError, ValidationError } from 'aonida/errors'
import { Operation, type AppContext } from 'aonida/internal'
import type { CompiledModel } from 'aonida/models/schema'
import { z } from 'zod'
import type { EditorialDefinitionDraft, EditorialValidationIssue } from './definitions.js'
import { cloneDraft, type EditorialStore, type EditorialWrite } from './persistence.js'
import type { reviewValidator } from './review-validation.js'

export type ReviewExecution = (ctx: AppContext, owner: string, operation: string) => {
  readonly database: DatabaseTransaction
  readonly models: readonly CompiledModel[]
  readonly options?: Readonly<Record<string, unknown>> | undefined
}

const access = { permission: 'editorial:administer', humanOnly: true } as const
const id = z.string().max(80).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
const name = z.string().max(120).regex(/\S/)
const revision = z.strictObject({ id, expectedVersion: z.number().int().positive() })
const languageReview = z.enum(['independent', 'joint'])
const bindings = {
  modelIds: z.array(z.string().max(120)).max(100),
  languageReview: languageReview.optional(),
}
const bindingUpdate = {
  modelIds: bindings.modelIds,
  languageReview: languageReview.nullable().optional(),
}
const draft = revision.extend({
  name, description: z.string().max(2000).optional(), ...bindings,
  steps: z.array(z.strictObject({
    id, name, reviewers: z.array(z.strictObject({
      type: z.enum(['user', 'role', 'team']), id: z.string().max(160),
    })).max(100),
    approvalThreshold: z.number().int(), editPolicy: z.enum(['no-edit', 'assigned-reviewer', 'any-reviewer']),
    authorMayApprove: z.boolean(), returnTo: id, rejectionReason: z.enum(['required', 'optional']),
    deadlineHours: z.number().int().optional(),
    tasks: z.strictObject({ enabled: z.boolean(), notifications: z.boolean() }),
  })).max(30),
})

function conflict(): never {
  throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the review definition and check its version.')
}

export function reviewOperations(execution: ReviewExecution, lookup: (connection: object) => EditorialStore | undefined, validateReviewDefinition: ReturnType<typeof reviewValidator>) {
  function service(ctx: AppContext, method: string) {
    const { database, models, options } = execution(ctx, 'reviews', `reviews.${method}`)
    const actor = ctx.actor
    if (actor.type !== 'user' || !actor.id || (!actor.superAdmin && !actor.permissions.includes(access.permission)))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Review administration requires an authorized user.')
    const store = lookup(database)
    if (!store) throw new OperationError('INVALID_OPERATION', 'Review storage is unavailable.')

    async function validate(input: EditorialDefinitionDraft) {
      const directory = database.accessControl
      if (!directory?.listUsers) throw new OperationError('INVALID_OPERATION', 'Reviewer directory is unavailable.')
      const allowed = options?.allowedModelIds
      if (allowed !== undefined && (!Array.isArray(allowed) || !allowed.every(value => typeof value === 'string')))
        throw new OperationError('INVALID_CONFIG', 'Invalid review model restrictions.')
      const issues: EditorialValidationIssue[] = [...await validateReviewDefinition(input, models, {
        listUsers: query => directory.listUsers!(query),
        getUserAuthorization: user => directory.getUserAuthorization(user),
      }, allowed === undefined ? undefined : new Set(allowed))]
      if (!issues.length) {
        for (const [index, model] of input.modelIds.entries()) {
          const bound = await store!.forModel(model)
          if (bound && bound.draft.id !== input.id)
            issues.push({ path: `modelIds.${index}`, code: 'duplicate', message: 'Another process already governs this model.' })
        }
      }
      return issues
    }

    async function current(input: z.infer<typeof revision>) {
      const record = await store!.read(input.id)
      if (!record || record.archived || record.current.draft.expectedVersion !== input.expectedVersion) conflict()
      return record
    }

    async function write(command: Exclude<EditorialWrite, { action: 'activate' | 'archive' }> | (z.infer<typeof revision> & { action: 'archive' })) {
      if (command.action !== 'archive') {
        const candidate = command.action === 'clone'
          ? cloneDraft((await current(command)).current.draft, command)
          : command.draft
        const validationIssues = await validate(candidate)
        if (validationIssues.length) throw new ValidationError('Invalid review definition.', { validationIssues })
      }
      return await store!.write(command, actor.id) ?? conflict()
    }
    return { store, validate, current, write }
  }

  return {
    list: Operation.query({ access, input: z.strictObject({ after: id.optional() }),
      run: ({ ctx, input }) => service(ctx, 'list').store.list(input.after) }),
    read: Operation.query({ access, input: z.strictObject({ id }),
      run: ({ ctx, input }) => service(ctx, 'read').store.read(input.id) }),
    validate: Operation.query({ access, input: draft,
      run: ({ ctx, input }) => service(ctx, 'validate').validate(input) }),
    create: Operation.mutation({ access, input: draft.extend({ expectedVersion: z.literal(1) }),
      run: ({ ctx, input }) => service(ctx, 'create').write({ action: 'create', draft: input }) }),
    saveDraft: Operation.mutation({ access, input: draft, async run({ ctx, input }) {
      const api = service(ctx, 'saveDraft')
      await api.current(input)
      return api.write({ action: 'save', draft: input })
    } }),
    clone: Operation.mutation({ access, input: revision.extend({ newId: id, name }),
      run: ({ ctx, input }) => service(ctx, 'clone').write({ ...input, action: 'clone' }) }),
    setBindings: Operation.mutation({ access, input: revision.extend(bindingUpdate), async run({ ctx, input }) {
      const api = service(ctx, 'setBindings')
      const { current } = await api.current(input)
      const { languageReview: _previous, ...rest } = current.draft
      const nextLanguageReview = input.languageReview === null
        ? undefined : input.languageReview ?? current.draft.languageReview
      return api.write({ action: 'save', draft: { ...rest, ...input, languageReview: nextLanguageReview } })
    } }),
    archive: Operation.mutation({ access, input: revision, async run({ ctx, input }) {
      const api = service(ctx, 'archive')
      const record = await api.current(input)
      if (record.current.draft.modelIds.length || record.active?.draft.modelIds.length)
        throw new OperationError('BUSINESS_CONFLICT', 'Reconcile model bindings before archiving this review definition.')
      return api.write({ ...input, action: 'archive' })
    } }),
    activate: Operation.mutation({ access, input: revision, async run({ ctx, input }) {
      await service(ctx, 'activate').current(input)
      throw new OperationError('INVALID_OPERATION', 'Review activation requires publication enforcement.')
    } }),
  }
}
