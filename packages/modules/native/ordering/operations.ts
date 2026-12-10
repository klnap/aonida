import type { DatabaseAdapter } from '../../../runtime/src/database/types.js'
import type { CompiledSchema } from '../../../runtime/src/schema.js'
import { OperationError } from '../../../runtime/src/errors.js'
import type { LocalAPI, OperationContext } from '../content/types.js'
import { effectiveModelLocales } from '../localization/localization.js'

export function createOrderingAPI(database: DatabaseAdapter | undefined, schema: CompiledSchema) {
  async function assertOrderingLocale(model: CompiledSchema['models'][number], locale?: string): Promise<void> {
    if (model.localization === 'none') {
      if (locale !== undefined) throw new OperationError('INVALID_LOCALIZATION', `Model "${model.id}" is not localized.`)
      return
    }
    if (!locale) throw new OperationError('INVALID_LOCALIZATION', 'Choose an eligible locale to manage this ranking.')
    const state = await database?.localization?.read()
    if (!state?.locales.some(item => item.code === locale) || !effectiveModelLocales(model, state).includes(locale)) {
      throw new OperationError('INVALID_LOCALIZATION', `Locale "${locale}" is not available for model "${model.id}".`)
    }
  }

  return {
    sources(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['sources']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).sources(input)
    },
    configureSources(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['configureSources']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).configureSources(input)
    },
    contexts(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['contexts']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      return requireOrdering(database).contexts(input)
    },
    async snapshot(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['snapshot']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      return requireOrdering(database).snapshot(input)
    },
    async save(input: Parameters<NonNullable<DatabaseAdapter['ordering']>['save']>[0]) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      return requireOrdering(database).save(input)
    },
    async setMode(input: Omit<Parameters<NonNullable<DatabaseAdapter['ordering']>['setMode']>[0], 'locales'>) {
      const model = schema.models.find(model => model.id === input.model)
      if (!model?.orderable) throw new OperationError('INVALID_OPERATION', 'Ordering is not enabled for this collection.')
      await assertOrderingLocale(model, input.locale)
      const state = await database?.localization?.read()
      const locales = state ? effectiveModelLocales(model, state) : []
      return requireOrdering(database).setMode({ ...input, locales })
    },
  }
}

function requireOrdering(source: DatabaseAdapter | undefined): NonNullable<DatabaseAdapter['ordering']> {
  const ordering = source && 'ordering' in source ? source.ordering : undefined
  if (!ordering) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support ordering.')
  return ordering
}

/** Swap two adjacent legacy numeric ranks as one draft mutation. */
export function swapAdjacentDraftRanks(api: Pick<LocalAPI, 'transaction'>, input: {
  readonly model: string
  readonly field: string
  readonly first: string
  readonly second: string
  readonly firstVersion: number
  readonly secondVersion: number
  readonly locale?: string
  readonly context: OperationContext
}): Promise<void> {
  const { model, field, first, second, firstVersion, secondVersion, locale, context } = input
  return api.transaction(async tx => {
    const { docs, totalDocs } = await tx.find({ model, stage: 'draft', sort: [field], limit: 20,
      ...(locale ? { locale, allLocales: true } : {}), context })
    const a = docs.findIndex(doc => doc.id === first), b = docs.findIndex(doc => doc.id === second)
    if (totalDocs > docs.length || a < 0 || b < 0 || Math.abs(a - b) !== 1) throw new OperationError('CONCURRENCY_CONFLICT', 'The complete order changed or the records are no longer adjacent.')
    const ranks = docs.map(doc => doc[field])
    if (ranks.some(rank => typeof rank !== 'number' || !Number.isFinite(rank)) || new Set(ranks).size !== ranks.length) {
      throw new OperationError('INVALID_OPERATION', 'Assign distinct numeric ranks before reordering.', { errorReason: 'manualOrderingRanks' })
    }
    const changes = [{ id: first, version: firstVersion, value: ranks[b]! }, { id: second, version: secondVersion, value: ranks[a]! }]
    changes.sort((one, two) => one.id.localeCompare(two.id))
    for (const change of changes) await tx.update({
      model, id: change.id, expectedVersion: change.version, context,
      ...(locale ? { scope: 'shared' as const } : {}), data: { [field]: change.value },
    })
  })
}
