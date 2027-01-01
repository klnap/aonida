import { Module } from 'aonida/models/types'
import { OperationError } from 'aonida/errors'
import { z } from 'zod'
import { reviewOperations, type ReviewExecution } from './operations.js'
import { editorialStore } from './postgres/definitions.js'
import { reviewValidator } from './review-validation.js'

function denyReviewEdit(): never {
  throw new OperationError('RECORD_ACCESS_DENIED', 'The current review step does not permit this document edit.')
}

export function createReviewsModule(execution: ReviewExecution, resolve: Parameters<typeof reviewValidator>[0],
  inspectReferences: Parameters<typeof reviewOperations>[4]) {
  const api = reviewOperations(execution, editorialStore, reviewValidator(resolve), resolve, inspectReferences)
  return Module({
    name: 'reviews',
    title: 'editorial-workflows',
    migrations: new URL('./postgres/migrations/', import.meta.url),
    permissions: { administer: 'Manage review definitions', participate: 'Participate in reviews' },
    options: z.strictObject({ allowedModelIds: z.array(z.string().min(1).max(120)).optional() }),
    api,
    hooks: [{ model: '*', beforeUpdate: async ({ app, actor, model, id, locale, transaction }) => {
      if (!id) denyReviewEdit()
      if (actor?.type !== 'user' || !actor.id || !app) {
        const store = transaction && editorialStore(transaction)
        if (!store) denyReviewEdit()
        for (const runId of await store.draftRunIds(model, id, locale ?? null)) {
          const run = await store.readRun(runId)
          if (!run || run.status === 'in-review' || run.status === 'changes-requested') denyReviewEdit()
        }
        return
      }
      const allowed = await app.api.execute('reviews.authorizeEdit', { model, documentId: id, locale: locale ?? null })
      if (allowed !== true) denyReviewEdit()
    } }],
  })
}
