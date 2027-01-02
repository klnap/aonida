import type { DatabaseTransaction } from 'aonida/database'
import { OperationError, ValidationError } from 'aonida/errors'
import { Operation, type AppContext, isRoleSupportedField, permissionSegment, roleCanReadRelationshipTargets, roleHasEveryFieldGrant } from 'aonida/internal'
import type { CompiledModel } from 'aonida/models/schema'
import { z } from 'zod'
import { createHash, randomUUID } from 'node:crypto'
import type { EditorialDefinitionDraft, EditorialValidationIssue } from './definitions.js'
import { cloneDraft, type EditorialStore, type EditorialWrite } from './persistence.js'
import type { reviewValidator } from './review-validation.js'
import { canEditEditorialCandidate, transitionEditorialRun, type EditorialReviewRun, type EditorialReviewRunView, type EditorialRunCommand } from './review-run.js'
import { campaignCandidate } from './release-review.js'
import { reviewMediaVersion } from './review-media.js'
import { sameEditorialCandidate, type EditorialReviewCandidate } from './review-state.js'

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

export function reviewOperations(execution: ReviewExecution, lookup: (connection: object) => EditorialStore | undefined,
  validateReviewDefinition: ReturnType<typeof reviewValidator>, resolvePool: Parameters<typeof reviewValidator>[0],
  inspectReferences: typeof import('@aonida/modules/content').inspectReferences) {
  const uploads = (models: readonly CompiledModel[]) => new Set(models.filter(model => model.upload).map(model => model.id))
  const referenceFree = new Set(['table', 'taskList', 'media'])
  const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stable(item)])) : value

  function candidateModel(ctx: AppContext, models: readonly CompiledModel[],
    input: Pick<EditorialReviewCandidate, 'model' | 'locale' | 'locales'>): CompiledModel {
    const model = models.find(item => item.id === input.model)
    const actor = ctx.actor
    const scopes = input.locales ?? [input.locale]
    const fields = model?.fields.filter(field => scopes.some(locale => locale !== null) || !field.localized)
    if (!model || !fields || actor.type !== 'user' || !actor.superAdmin && (
      !actor.permissions.includes(`model.${permissionSegment(model.id)}:read`) ||
      !fields.every(isRoleSupportedField) || !roleHasEveryFieldGrant(model.id, fields, actor.permissions, 'read') ||
      !roleCanReadRelationshipTargets(fields, models, actor.permissions)
    )) throw new OperationError('RECORD_ACCESS_DENIED', 'Review candidate unavailable.')
    return model
  }

  async function resolveCandidate(ctx: AppContext, database: DatabaseTransaction, models: readonly CompiledModel[], input: Pick<EditorialReviewCandidate, 'model' | 'documentId' | 'locale' | 'locales' | 'source'>,
    requireEditPermission = false): Promise<EditorialReviewCandidate> {
    const model = candidateModel(ctx, models, input)
    if (input.source.kind === 'campaign') {
      const deny = (): never => { throw new OperationError('RECORD_ACCESS_DENIED', 'Review candidate unavailable.') }
      const actor = ctx.actor
      if (actor.type !== 'user' || !actor.superAdmin && (!actor.permissions.includes('documents:write') ||
        !actor.permissions.includes('documents:read') || model.access)) return deny()
      const release = await database.contentReleases?.get(input.source.id)
      if (!release || release.status !== 'draft') return deny()
      const members = await database.contentReleases?.campaign?.readHeads?.(release.id, release.version)
      if (!members) return deny()
      const selected = members.filter(item => item.model === model.id && item.documentId === input.documentId &&
        (item.scope === 'shared' || (input.locales ?? [input.locale]).some(language => language === (item.locale || null))))
      if (!selected.length) return deny()
      for (const member of selected) {
        const action = member.snapshot.releaseOnly ? 'create' : 'update'
        if (!actor.superAdmin && (!actor.permissions.includes(`model.${permissionSegment(model.id)}:${action}`) ||
          member.snapshot.source === 'revision' && !actor.permissions.includes('revisions:read'))) return deny()
        for (const media of member.snapshot.mediaSources ?? []) {
          const info = await ctx.app.media.inspect({ model: media.model, id: media.id })
          if (!info || info.sourceVersion !== media.sourceVersion || info.warnings.some(w => w.code === 'source-changed')) return deny()
        }
      }
      return campaignCandidate(selected, input.model, input.documentId, input.locale, input.locales)
    }
    const revisionSource = input.source.kind === 'revision' ? input.source : undefined
    const scopes = input.locales ?? [input.locale]
    const revisionIds = revisionSource?.ids
    if (revisionIds && (scopes.length < 2 || scopes.some(locale => locale === null || !revisionIds[locale]) ||
      Object.keys(revisionIds).length !== scopes.length))
      throw new OperationError('INVALID_LOCALIZATION', 'Joint retained revisions require one revision ID for each selected locale.')
    if (input.source.kind === 'revision' && scopes.length > 1 && !revisionIds)
      throw new OperationError('INVALID_LOCALIZATION', 'Joint retained revisions require explicit per-locale revision IDs.')
    const valuesByLocale: { locale: string | null; values: Readonly<Record<string, unknown>> }[] = []
    const mediaVersions: Record<string, string | null> = {}
    let version = 0
    for (const locale of scopes) {
      if (requireEditPermission) await ctx.documents.assertRecordAccess({ operation: 'update', model: input.model, id: input.documentId,
        ...(locale ? { locale } : {}), stage: 'draft' })
      let data: Readonly<Record<string, unknown>> | undefined
      let candidateVersion: number | undefined
      if (input.source.kind === 'draft') {
        const current = await ctx.documents.findById({ model: input.model, id: input.documentId,
          ...(locale ? { locale } : {}), stage: 'draft' })
        if (current) { data = current; candidateVersion = current.version }
      } else if (input.source.kind === 'revision') {
        const revisionId = revisionSource?.ids?.[locale ?? ''] ?? revisionSource?.id
        const revision = revisionId && await ctx.documents.findRevision({ model: input.model, id: input.documentId, revisionId })
        if (revision && revision.documentId === input.documentId && (revision.locale ?? null) === locale) {
          data = revision.snapshot; candidateVersion = revision.version
        }
      }
      if (!data || !Number.isSafeInteger(candidateVersion) || candidateVersion! < 1)
        throw new OperationError('RECORD_ACCESS_DENIED', 'Review candidate unavailable.')
      version = Math.max(version, candidateVersion!)
      const scopedModel = { ...model, fields: model.fields.filter(field => !field.localized || locale !== null) }
      const analysis = inspectReferences(scopedModel, data, uploads(models), referenceFree)
      if (analysis.unsupported.length || analysis.invalid.length)
        throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'Review candidate references cannot be verified.')
      for (const reference of analysis.references.filter(item => item.kind === 'media')) {
        mediaVersions[`${locale ?? ''}:${reference.path}`] = await reviewMediaVersion(ctx.app.media, reference,
          revisionSource ? { model: input.model, documentId: input.documentId, locale,
            id: revisionSource.ids?.[locale ?? ''] ?? revisionSource.id! } : undefined)
      }
      valuesByLocale.push({ locale, values: Object.fromEntries(scopedModel.fields.map(field => [field.name, data[field.name]])) })
    }
    if (version < 1) throw new OperationError('RECORD_ACCESS_DENIED', 'Review candidate unavailable.')
    const contentDigest = createHash('sha256').update(JSON.stringify(stable(valuesByLocale))).digest('hex')
    return {
      model: input.model,
      documentId: input.documentId,
      version,
      locale: input.locale,
      ...(input.locales ? { locales: [...input.locales] } : {}),
      source: revisionSource
        ? revisionSource.ids
          ? { kind: 'revision', ids: Object.fromEntries(scopes.map(locale => [locale!, revisionSource.ids![locale!]!])) }
          : { kind: 'revision', id: revisionSource.id! }
        : { kind: 'draft' },
      contentDigest,
      mediaVersions,
    }
  }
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

  const actorIds = (pools: readonly Awaited<ReturnType<typeof resolvePool>>[]) =>
    pools.flatMap(pool => pool?.principalKeys.map(userId => `user:${userId}`) ?? [])

  // The submitter controls correction and cancellation. Contributors only affect voting eligibility.
  async function excludeContributors(database: DatabaseTransaction, candidate: EditorialReviewCandidate, pool: Set<string>) {
    if (candidate.source.kind === 'campaign') {
      const release = await database.contentReleases?.get(candidate.source.id)
      const members = release && await database.contentReleases?.campaign?.readHeads?.(release.id, release.version)
      if (!members) return new Set<string>()
      for (const member of members) if (member.model === candidate.model && member.documentId === candidate.documentId)
        pool.delete('user:' + member.author.replace(/^user:/, ''))
    }
    const locales = new Set(candidate.locales ?? [candidate.locale])
    const paths = new Set<string>()
    for (let offset = 0; pool.size; offset += 100) {
      const history = await database.listOperationRecords({ resourceType: 'document', resourceModel: candidate.model,
        resourceId: candidate.documentId, limit: 100, offset })
      for (const record of history.docs) {
        if (!record.versionAfter || record.versionAfter > candidate.version) continue
        for (const change of record.changes) {
          if (!change || typeof change !== 'object' || !('path' in change) || !('scope' in change) || !Array.isArray(change.path)) continue
          const scope = change.scope
          if (!scope || typeof scope !== 'object' || !('stage' in scope) || !('shared' in scope) || scope.stage !== 'draft') continue
          if (!scope.shared && !locales.has(record.locale ?? null)) continue
          const key = JSON.stringify([scope.shared ? null : record.locale, change.path])
          if (paths.has(key)) continue
          paths.add(key)
          if (record.actorType === 'user' && record.actorId) pool.delete(`user:${record.actorId.replace(/^user:/, '')}`)
        }
      }
      if (offset + history.docs.length >= history.totalDocs) break
      if (history.docs.length !== 100) return new Set<string>()
    }
    return pool
  }

  function runService(ctx: AppContext, method: string) {
    const { database, models, options } = execution(ctx, 'reviews', `reviews.${method}`)
    const actor = ctx.actor
    if (actor.type !== 'user' || !actor.id || (!actor.superAdmin && !actor.permissions.includes('editorial:participate')))
      throw new OperationError('RECORD_ACCESS_DENIED', 'Review participation requires an authorized user.')
    const store = lookup(database)
    if (!store || !database.accessControl?.listUsers) throw new OperationError('INVALID_OPERATION', 'Review storage is unavailable.')
    const eligible = async (run: EditorialReviewRun) => {
      const step = run.definition.steps[run.stepIndex]
      if (!step) return new Set<string>()
      const users = await Promise.all(step.reviewers.map(selector => resolvePool(database.accessControl as Parameters<typeof resolvePool>[0], selector, 'editorial:participate')))
      const pool = new Set(actorIds(users))
      return step.authorMayApprove ? pool : excludeContributors(database, run.candidate, pool)
    }
    const allowed = options?.allowedModelIds
    const accepts = (id: string) => allowed === undefined || Array.isArray(allowed) && allowed.includes(id)
    return { actor, database, store, models, accessControl: database.accessControl, eligible, accepts }
  }

  async function canReadCandidate(ctx: AppContext, database: DatabaseTransaction, models: readonly CompiledModel[], candidate: EditorialReviewCandidate): Promise<boolean> {
    const locales = candidate.locales ?? [candidate.locale]
    try {
      candidateModel(ctx, models, candidate)
      if (candidate.source.kind === 'campaign') {
        await resolveCandidate(ctx, database, models, candidate)
        return true
      }
      for (const locale of locales) {
        if (candidate.source.kind === 'draft') {
          const current = await ctx.documents.findById({ model: candidate.model, id: candidate.documentId,
            ...(locale ? { locale } : {}), stage: 'draft' })
          if (!current) return false
        } else if (candidate.source.kind === 'revision') {
          const revisionId = candidate.source.ids?.[locale ?? ''] ?? candidate.source.id
          const revision = revisionId && await ctx.documents.findRevision({ model: candidate.model, id: candidate.documentId, revisionId })
          if (!revision || revision.documentId !== candidate.documentId || (revision.locale ?? null) !== locale) return false
        } else return false
      }
      return true
    } catch (error) {
      if (error instanceof OperationError && ['RECORD_ACCESS_DENIED', 'REVISION_NOT_FOUND'].includes(error.code)) return false
      throw error
    }
  }

  const toolbarScope = z.strictObject({
    model: z.string().min(1).max(120), documentId: z.string().min(1).max(160), locale: z.string().min(1).max(80).nullable(),
  })
  const toolbarAccess = { permission: 'editorial:participate', humanOnly: true } as const
  return {
    authorizeEdit: Operation.query({ access: { permission: 'documents:write', humanOnly: true },
      input: z.strictObject({ model: z.string().min(1).max(120), documentId: z.string().min(1).max(160), locale: z.string().min(1).max(80).nullable() }),
      output: z.boolean(), async run({ ctx, input }) {
        const { database } = execution(ctx, 'reviews', 'reviews.authorizeEdit')
        const actor = ctx.actor
        if (actor.type !== 'user' || !actor.id) return false
        const store = lookup(database)
        if (!store) throw new OperationError('INVALID_OPERATION', 'Review storage is unavailable.')
        for (const runId of await store.draftRunIds(input.model, input.documentId, input.locale)) {
          const run = await store.readRun(runId)
          if (!run) return false
          if (run.status !== 'in-review') {
            if (!canEditEditorialCandidate(run, actor.id, new Set())) return false
            continue
          }
          const step = run.definition.steps[run.stepIndex]
          if (!step || step.editPolicy === 'no-edit') return false
          if (!database.accessControl?.listUsers) return false
          const pools = await Promise.all(step.reviewers.map(selector => resolvePool(
            database.accessControl as Parameters<typeof resolvePool>[0], selector, 'editorial:participate')))
          if (!canEditEditorialCandidate(run, actor.id, new Set(actorIds(pools)))) return false
        }
        return true
      } }),
    toolbar: Operation.query({ access: toolbarAccess, management: true, input: toolbarScope,
      output: z.strictObject({
        submit: z.boolean(), joint: z.boolean(), run: z.strictObject({
          id: z.string(), version: z.number(), status: z.string(), round: z.number(), step: z.string().optional(),
          candidateStatus: z.string(), stepUnstaffed: z.boolean(), permittedActions: z.array(z.string()),
        }).optional(),
      }),
      async run({ ctx, input }) {
        const api = runService(ctx, 'toolbar')
        const hidden = { submit: false, joint: false }
        if (!api.accepts(input.model) || !await canReadCandidate(ctx, api.database, api.models, { ...input, source: { kind: 'draft' }, version: 1 })) return hidden
        const bound = await api.store.forModel(input.model)
        const id = await api.store.latestDraftRun(input.model, input.documentId, input.locale)
        const joint = bound?.action === 'activate' && bound.draft.languageReview === 'joint' && input.locale !== null
        const submit = bound?.action === 'activate'
        if (!id) return { submit, joint }
        const view = await ctx.app.api.execute('reviews.getRun', { id }) as EditorialReviewRunView | null
        if (!view) return hidden
        return { submit: submit && view.status === 'cancelled', joint, run: {
          id, version: view.version, status: view.status, round: view.round,
          step: view.definition.steps[view.stepIndex]?.name, candidateStatus: view.candidateStatus,
          stepUnstaffed: view.stepUnstaffed, permittedActions: [...view.permittedActions],
        } }
      } }),
    decide: Operation.mutation({ access: toolbarAccess, management: true,
      input: z.discriminatedUnion('action', [
        toolbarScope.extend({ action: z.literal('submit'), id: z.uuid(), locales: z.array(z.string().min(1).max(80)).min(1).max(32).optional() }),
        z.strictObject({ action: z.enum(['approve', 'request-changes', 'cancel', 'resubmit', 'reassign']),
          id: z.string().min(1).max(120), expectedVersion: z.number().int().positive(),
          reason: z.string().max(2000).optional(), targetUserId: z.string().min(1).max(160).optional() }),
      ]), output: z.strictObject({ id: z.string(), version: z.number() }),
      async run({ ctx, input }) {
        const { action, ...command } = input
        const result = await (action === 'submit'
          ? ctx.app.api.execute('reviews.startRun', { ...command, source: { kind: 'draft' } })
          : ctx.app.api.execute('reviews.actOnRun', input)) as EditorialReviewRun
        return { id: result.id, version: result.version }
      } }),
    getRun: Operation.query({ access: { permission: 'editorial:participate', humanOnly: true },
      input: z.strictObject({ id: z.string().min(1).max(120) }), async run({ ctx, input }) {
        const api = runService(ctx, 'getRun')
        const run = await api.store.readRun(input.id)
        if (!run || !api.accepts(run.candidate.model)) return null
        const users = await Promise.all(run.definition.steps.map(step => Promise.all(step.reviewers.map(selector =>
          resolvePool(api.accessControl as Parameters<typeof resolvePool>[0], selector, 'editorial:participate')))))
        const canRead = run.authors.includes(api.actor.id) || actorIds(users.flat()).includes(api.actor.id)
        if (!canRead || !await canReadCandidate(ctx, api.database, api.models, run.candidate)) return null
        let candidateStatus: EditorialReviewRunView['candidateStatus'] = 'unavailable'
        try {
          const current = await resolveCandidate(ctx, api.database, api.models, run.candidate)
          candidateStatus = Object.values(current.mediaVersions ?? {}).includes(null) ? 'unavailable'
            : sameEditorialCandidate(run.candidate, current) ? 'current' : 'stale'
        }
        catch (error) {
          if (!(error instanceof OperationError) || !['RECORD_ACCESS_DENIED', 'UNSUPPORTED_DATABASE_CAPABILITY'].includes(error.code)) throw error
        }
        const candidateCurrent = candidateStatus === 'current'
        const step = run.definition.steps[run.stepIndex]
        const eligible = new Set([...await api.eligible(run)].filter(userId => step?.authorMayApprove || !run.authors.includes(userId)))
        const stepUnstaffed = run.status === 'in-review' && Boolean(step && eligible.size < step.approvalThreshold)
        const author = run.authors.includes(api.actor.id)
        const voted = run.votes.some(vote => vote.round === run.round && vote.stepId === step?.id && vote.userId === api.actor.id)
        const actions: EditorialReviewRunView['permittedActions'][number][] = []
        if (run.status === 'in-review' && candidateCurrent && !stepUnstaffed && eligible.has(api.actor.id)) {
          if (!voted) actions.push('approve', 'request-changes')
        }
        if (run.status === 'in-review' && eligible.has(api.actor.id) && eligible.size > 1) actions.push('reassign')
        if (author && candidateStatus === 'stale' && ['changes-requested', 'in-review', 'ready'].includes(run.status))
          actions.push('resubmit')
        if (run.status !== 'ready' && run.status !== 'cancelled' && (author || eligible.has(api.actor.id))) actions.push('cancel')
        return { ...run, candidateCurrent, candidateStatus, stepUnstaffed, permittedActions: actions }
      } }),
    startRun: Operation.mutation({ access: { permission: 'editorial:participate', humanOnly: true },
      input: z.strictObject({ id: z.string().min(1).max(120), model: z.string().min(1).max(120), documentId: z.string().min(1).max(160),
        definitionId: z.string().min(1).max(80).optional(), definitionVersion: z.number().int().positive().optional(),
        locale: z.string().min(1).max(80).nullable(), locales: z.array(z.string().min(1).max(80)).min(1).max(32).optional(), source: z.union([
          z.strictObject({ kind: z.literal('campaign'), id: z.uuid(), version: z.number().int().positive() }),
          z.strictObject({ kind: z.literal('draft') }), z.strictObject({ kind: z.literal('revision'), id: z.string().min(1).max(160) }),
          z.strictObject({ kind: z.literal('revision'), ids: z.record(z.string().min(1).max(80), z.string().min(1).max(160)) }),
        ]) }), async run({ ctx, input }) {
        const api = runService(ctx, 'startRun')
        if (input.definitionVersion !== undefined && !input.definitionId)
          throw new OperationError('INVALID_OPERATION', 'A review definition version requires its definition ID.')
        let definition: EditorialDefinitionDraft | undefined
        if (input.definitionId) {
          const record = await api.store.read(input.definitionId)
          if (record && !record.archived) {
            const active = record.active
            if (active && (input.definitionVersion === undefined || input.definitionVersion === active.draft.expectedVersion) &&
              (active.draft.modelIds.length === 0 || active.draft.modelIds.includes(input.model))) definition = active.draft
          }
        } else {
          const bound = await api.store.forModel(input.model)
          if (bound?.action === 'activate') definition = bound.draft
        }
        if (!definition) throw new OperationError('INVALID_OPERATION', 'No active review definition governs this model.')
        const model = api.models.find(item => item.id === input.model)
        if (!model || !api.accepts(input.model) || !model.publishing || model.lifecycle.drafts === false ||
          (['create', 'update', 'publish'] as const).some(action => model.lifecycle.actions?.[action] === false))
          throw new OperationError('RECORD_ACCESS_DENIED', 'Review candidate unavailable.')
        if (model.localization !== 'none' && !definition.languageReview)
          throw new OperationError('INVALID_LOCALIZATION', 'Choose a language review policy before starting a localized review.')
        if (input.locales && (input.locale !== null || !definition.languageReview || definition.languageReview !== 'joint' ||
          [...input.locales].sort().some((locale, index) => locale !== input.locales![index]) ||
          new Set(input.locales).size !== input.locales.length))
          throw new OperationError('INVALID_LOCALIZATION', 'Joint review requires a sorted, distinct locale set and a joint review definition.')
        const sharedCampaign = input.source.kind === 'campaign' && input.locale === null && !input.locales
        if (!sharedCampaign && definition.languageReview === 'joint' && model.localization !== 'none' && !input.locales)
          throw new OperationError('INVALID_LOCALIZATION', 'Joint review requires an explicit locale set.')
        if (model.localization === 'none' && (input.locale !== null || input.locales))
          throw new OperationError('INVALID_LOCALIZATION', 'This model has no localized review scope.')
        if (!sharedCampaign && model.localization !== 'none' && definition.languageReview === 'independent' && (!input.locale || input.locales))
          throw new OperationError('INVALID_LOCALIZATION', 'Independent review requires one explicit locale.')
        const { locales, ...candidateInput } = input
        const candidate = await resolveCandidate(ctx, api.database, api.models, { ...candidateInput, ...(locales ? { locales } : {}) }, true)
        if (input.source.kind === 'campaign' && input.source.version !== candidate.version) conflict()
        if (Object.values(candidate.mediaVersions ?? {}).includes(null))
          throw new OperationError('BUSINESS_CONFLICT', 'Review dependency unavailable. Retry when the source is available.')
        const base: EditorialReviewRun = { id: input.id, version: 0, definitionId: definition.id,
          definitionVersion: definition.expectedVersion, definition, candidate, authors: [api.actor.id], status: 'draft', round: 0,
          stepIndex: 0, votes: [], events: [] }
        const result = transitionEditorialRun(base, { action: 'submit', expectedVersion: 0 }, {
          actor: api.actor, eligibleUserIds: await api.eligible(base), requestId: randomUUID(), now: new Date().toISOString(),
        })
        if (!result.ok) throw new OperationError(result.error === 'unstaffed' ? 'BUSINESS_CONFLICT' : 'INVALID_OPERATION', 'Review cannot be started.')
        if (!await api.store.createRun(result.run)) {
          const previous = await api.store.readRun(result.run.id)
          if (previous && previous.authors.includes(api.actor.id) && previous.definitionId === result.run.definitionId &&
            previous.definitionVersion === result.run.definitionVersion && JSON.stringify(stable(previous.candidate)) === JSON.stringify(stable(result.run.candidate)))
            return previous
          throw new OperationError('CONCURRENCY_CONFLICT', 'Review run already exists.')
        }
        return result.run
      } }),
    actOnRun: Operation.mutation({ access: { permission: 'editorial:participate', humanOnly: true },
      input: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('approve'), id: z.string().min(1).max(120), expectedVersion: z.number().int().positive() }),
        z.strictObject({ action: z.literal('request-changes'), id: z.string().min(1).max(120), expectedVersion: z.number().int().positive(), reason: z.string().max(2000).optional() }),
        z.strictObject({ action: z.literal('resubmit'), id: z.string().min(1).max(120), expectedVersion: z.number().int().positive() }),
        z.strictObject({ action: z.literal('reassign'), id: z.string().min(1).max(120), expectedVersion: z.number().int().positive(), targetUserId: z.string().min(1).max(160) }),
        z.strictObject({ action: z.literal('cancel'), id: z.string().min(1).max(120), expectedVersion: z.number().int().positive(), reason: z.string().max(2000).optional() }),
      ]), async run({ ctx, input }) {
        const api = runService(ctx, 'actOnRun')
        const current = await api.store.readRun(input.id)
        if (!current || !api.accepts(current.candidate.model)) throw new OperationError('RECORD_ACCESS_DENIED', 'Review unavailable.')
        const step = current.definition.steps[current.stepIndex]
        const participants = step ? await Promise.all(step.reviewers.map(selector =>
          resolvePool(api.accessControl as Parameters<typeof resolvePool>[0], selector, 'editorial:participate'))) : []
        const eligible = new Set(actorIds(participants))
        const isAuthor = current.authors.includes(api.actor.id)
        if (input.action === 'resubmit' && !isAuthor || input.action === 'cancel' && !isAuthor && !eligible.has(api.actor.id) ||
          input.action !== 'resubmit' && input.action !== 'cancel' && !eligible.has(api.actor.id))
          throw new OperationError('RECORD_ACCESS_DENIED', 'Review unavailable.')
        const { id: _id, ...command } = input
        // Hold the same parent row lock used by content writes until the
        // optimistic review transition commits. This closes the gap between
        // reading the candidate and persisting a vote against that version.
        if (input.action !== 'cancel') {
          if (!api.database.lockDocument)
            throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This adapter cannot lock the reviewed document during a decision.')
          await api.database.lockDocument({ model: current.candidate.model, id: current.candidate.documentId })
        }
        if (!await canReadCandidate(ctx, api.database, api.models, current.candidate)) throw new OperationError('RECORD_ACCESS_DENIED', 'Review unavailable.')
        const latestCandidate = input.action === 'cancel' ? current.candidate :
          await resolveCandidate(ctx, api.database, api.models, current.candidate, input.action === 'resubmit')
        if (Object.values(latestCandidate.mediaVersions ?? {}).includes(null))
          throw new OperationError('BUSINESS_CONFLICT', 'Review dependency unavailable. Retry when the source is available.')
        if (input.action !== 'resubmit' && input.action !== 'cancel' && !sameEditorialCandidate(current.candidate, latestCandidate))
          throw new OperationError('CONCURRENCY_CONFLICT', 'Reviewed content changed. Start a fresh review round.')
        const effectiveCommand = (input.action === 'resubmit' ? { ...command, candidate: latestCandidate }
          : input.action === 'reassign' ? { ...command, targetUserId: `user:${input.targetUserId.replace(/^user:/, '')}` }
          : command) as EditorialRunCommand
        const result = transitionEditorialRun(current, effectiveCommand, { actor: api.actor,
          eligibleUserIds: await api.eligible(input.action === 'resubmit'
            ? { ...current, candidate: latestCandidate, stepIndex: current.status === 'changes-requested' ? current.stepIndex : 0 } : current), requestId: randomUUID(), now: new Date().toISOString() })
        if (!result.ok) throw new OperationError(result.error === 'stale' ? 'CONCURRENCY_CONFLICT'
          : result.error === 'ineligible' ? 'RECORD_ACCESS_DENIED' : 'BUSINESS_CONFLICT',
        result.error === 'unstaffed' ? 'This review step needs more eligible reviewers.' : 'Review action unavailable.')
        if (!await api.store.updateRun(input.expectedVersion, result.run))
          throw new OperationError('CONCURRENCY_CONFLICT', 'Review changed. Reload and retry.')
        return result.run
      } }),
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
      const api = service(ctx, 'activate')
      const record = await api.current(input)
      // Explicitly selected definitions can run independently. Never enable or remove a publication gate here.
      if (record.current.draft.modelIds.length || record.active?.draft.modelIds.length)
        throw new OperationError('INVALID_OPERATION', 'Binding activation requires publication enforcement.')
      const validationIssues = await api.validate(record.current.draft)
      if (validationIssues.length) throw new ValidationError('Invalid review definition.', { validationIssues })
      return await api.store.write({ action: 'activate', ...input }, ctx.actor.id!) ?? conflict()
    } }),
  }
}
