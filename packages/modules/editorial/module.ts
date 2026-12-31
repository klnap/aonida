import { Module } from 'aonida/models/types'
import { z } from 'zod'
import { reviewOperations, type ReviewExecution } from './operations.js'
import { editorialStore } from './postgres/definitions.js'
import { reviewValidator } from './review-validation.js'

export function createReviewsModule(execution: ReviewExecution, resolve: Parameters<typeof reviewValidator>[0]) {
  return Module({
    name: 'reviews',
    migrations: new URL('./postgres/migrations/', import.meta.url),
    permissions: { administer: 'Manage review definitions', participate: 'Participate in reviews' },
    options: z.strictObject({ allowedModelIds: z.array(z.string().min(1).max(120)).optional() }),
    api: reviewOperations(execution, editorialStore, reviewValidator(resolve), resolve),
  })
}
