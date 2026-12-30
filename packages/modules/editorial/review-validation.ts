import type { CompiledModel } from 'aonida/models/schema'
import type { AccessControlDatabaseOperations } from '../auth/persistence.js'
import type { resolveReviewerPool } from '../auth/reviewer-pools.js'
import type { EditorialValidationIssue } from './definitions.js'
import { validateEditorialDraft } from './validation.js'

export const reviewValidator = (resolve: typeof resolveReviewerPool) => function validateReviewDefinition(
  input: unknown,
  models: readonly CompiledModel[],
  access: Pick<AccessControlDatabaseOperations, 'listUsers' | 'getUserAuthorization'>,
  allowedModelIds?: ReadonlySet<string>,
): Promise<readonly EditorialValidationIssue[]> {
  return validateEditorialDraft(input, {
    models: new Map(models.map(model => [model.id, model])),
    ...(allowedModelIds && { allowedModelIds }),
    resolveReviewerPool: selector => resolve(access, selector, 'editorial:participate'),
  })
}
