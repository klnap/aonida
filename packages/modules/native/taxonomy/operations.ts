import type { DatabaseAdapter } from '../../../runtime/src/database/types.js'
import { OperationError } from '../../../runtime/src/errors.js'
import type { LocalAPI } from '../content/types.js'

export function createHierarchyAPI(database: DatabaseAdapter | undefined, api: Pick<LocalAPI, 'create'>) {
  return {
    snapshot(input: { model: string; locale?: string; stage?: 'draft' | 'published' }) {
      return requireHierarchy(database).snapshot(input)
    },
    save(input: Parameters<NonNullable<DatabaseAdapter['hierarchy']>['save']>[0] & { context?: import('../content/types.js').OperationContext }) {
      return requireHierarchy(database).save(input)
    },
    async setMode(input: Omit<Parameters<NonNullable<DatabaseAdapter['hierarchy']>['setMode']>[0], 'locales'>) {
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
