import type { DatabaseAdapter } from '../../../runtime/src/database/types.js'
import type { CompiledSchema } from '../../../runtime/src/schema.js'
import { OperationError } from '../../../runtime/src/errors.js'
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
