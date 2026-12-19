import { requireLifecycleAction } from 'aonida/models/lifecycle'
import type { DatabaseAdapter } from "aonida/database"
import { OperationError } from "aonida/errors"
import type { CompiledModel } from 'aonida/models/schema'
import { deniedHierarchy, mergeHierarchy, visibleHierarchy } from './authorized-hierarchy.js'
import type { LocalAPI, OperationContext } from '../content/types.js'

export function createHierarchyAPI(database: DatabaseAdapter | undefined, api: LocalAPI, models: readonly CompiledModel[]) {
  const restrictedModel = (model: string, context?: OperationContext) =>
    context?.actor?.type === 'user' && !context.authorization?.superAdmin
      ? models.find(item => item.id === model && item.access !== undefined) : undefined
  return {
    async snapshot(input: { model: string; locale?: string; stage?: 'draft' | 'published'; context?: OperationContext }) {
      const result = await requireHierarchy(database).snapshot(input)
      const model = restrictedModel(input.model, input.context)
      return input.context && model
        ? visibleHierarchy(result, api, input.context, model.localization === 'none' ? undefined : input.locale, input.stage) : result
    },
    save(input: Parameters<NonNullable<DatabaseAdapter['hierarchy']>['save']>[0] & { context?: import('../content/types.js').OperationContext }) {
      const { context, model, locale } = input
      const target = models.find(item => item.id === model)
      if (target) requireLifecycleAction(target, 'update')
      const definition = restrictedModel(model, context)
      if (!context || !definition) return requireHierarchy(database).save(input)
      // Hierarchy placements can vary by locale even when document fields are shared.
      const documentLocale = definition.localization === 'none' ? undefined : locale
      return api.transaction(async (tx, connection) => {
        const hierarchy = connection.hierarchy
        if (!hierarchy || !connection.lockDocument) deniedHierarchy()
        const scope = { model, ...(locale ? { locale } : {}) }
        const baseline = await hierarchy.snapshot(scope)
        if (baseline.version !== input.expectedVersion) throw new OperationError('CONCURRENCY_CONFLICT', 'Reload the hierarchy before saving.')
        for (const id of baseline.nodes.map(node => node.id).sort()) await connection.lockDocument({ model, id })
        const full = await hierarchy.snapshot(scope)
        const visible = await visibleHierarchy(full, tx, context, documentLocale)
        const merged = input.placements && mergeHierarchy(full, visible, input.placements)
        const changed = merged?.changed ?? new Set<string>()
        if (input.icon) {
          if (!visible.nodes.some(node => node.id === input.icon?.id)) deniedHierarchy()
          changed.add(input.icon.id)
        }
        const global = input.icon || full.mode === 'global'
        const locales = global && definition.localization !== 'none'
          ? (await connection.localization?.read())?.locales.map(item => item.code) : [documentLocale]
        if (!locales?.length) deniedHierarchy()
        for (const id of changed) for (const code of locales) {
          const check = { model, id, context, stage: 'draft' as const, ...(code ? { locale: code } : {}) }
          await tx.assertRecordAccess({ ...check, operation: 'read' })
          await tx.assertRecordAccess({ ...check, operation: 'update' })
        }
        const result = await hierarchy.save({ ...input, ...(merged ? { placements: merged.placements } : {}) })
        return visibleHierarchy(result, tx, context, documentLocale)
      })
    },
    async setMode(input: Omit<Parameters<NonNullable<DatabaseAdapter['hierarchy']>['setMode']>[0], 'locales'>) {
      const target = models.find(item => item.id === input.model)
      if (target) requireLifecycleAction(target, 'update')
      const state = await database?.localization?.read()
      return requireHierarchy(database).setMode({ ...input, locales: state?.locales.map(locale => locale.code) ?? [] })
    },
    relatedIds(input: Parameters<NonNullable<DatabaseAdapter['hierarchy']>['relatedIds']>[0]) {
      return requireHierarchy(database).relatedIds(input)
    },
    createChild(input: import('../content/types.js').CreateInput & { readonly parentId: string | null }) {
      return api.create(input)
    },
  }
}

function requireHierarchy(source: DatabaseAdapter | undefined): NonNullable<DatabaseAdapter['hierarchy']> {
  const hierarchy = source && 'hierarchy' in source ? source.hierarchy : undefined
  if (!hierarchy) throw new OperationError('UNSUPPORTED_DATABASE_CAPABILITY', 'This database adapter does not support hierarchy.')
  return hierarchy
}
