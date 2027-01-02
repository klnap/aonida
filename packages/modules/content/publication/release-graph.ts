import { integrityScanLimit } from '../integrity.js'
import type { DocumentReference } from '../persistence.js'
import type { ContentReference } from '../references.js'

/** Internal capability passed only after the release's complete final graph is validated. */
export const validatedReleaseGraph = Symbol('aonida.validatedReleaseGraph')

export interface ValidatedReleaseScope {
  readonly translations?: ReadonlyMap<string, import('./persistence.js').CampaignMember>
  readonly creationChecks?: ((database: import('aonida/database').DatabaseTransaction) => Promise<void>)[]
  readonly sharedCheckpoint?: import('./persistence.js').CampaignMember
  readonly checkpoint?: import('./persistence.js').CampaignMember
  readonly model: string
  readonly id: string
  readonly locale: string | null
  readonly operation: 'publish' | 'unpublish'
}

export function withValidatedReleaseGraph<T extends object, TDatabase extends object>(context: T, database: TDatabase,
  scopes: readonly ValidatedReleaseScope[]): T & { readonly [validatedReleaseGraph]: { readonly database: TDatabase; readonly scopes: readonly ValidatedReleaseScope[] } } {
  return Object.assign({}, context, { [validatedReleaseGraph]: { database, scopes } })
}

export function validatedScope(context: object | undefined, database: object, scope: ValidatedReleaseScope) {
  if (!context) return
  const validation = (context as { readonly [validatedReleaseGraph]?: { readonly database: object; readonly scopes: readonly ValidatedReleaseScope[] } })[validatedReleaseGraph]
  if (validation?.database !== database) return
  return validation.scopes.find(item => item.model === scope.model && item.id === scope.id &&
    item.locale === scope.locale && item.operation === scope.operation)
}

export function releaseGraphAllows(context: object | undefined, database: object, scope: ValidatedReleaseScope): boolean {
  return !!validatedScope(context, database, scope)
}

/** Rebind a verified parent capability to one exact savepoint operation. */
export function bindReleaseGraphScope(context: object | undefined, parent: object, child: object,
  scope: ValidatedReleaseScope): object | undefined {
  const reviewed = validatedScope(context, parent, scope)
  if (!reviewed) return context
  return withValidatedReleaseGraph(context!, child, [reviewed])
}

interface Scope extends DocumentReference {
  readonly locale: string | null
}

interface Projection extends Scope {
  /** Targets have already been resolved to their actual publication scope. */
  readonly references: readonly (ContentReference & Scope)[]
}

type Change = { readonly action: 'publish'; readonly source: Projection }
  | { readonly action: 'withdraw'; readonly source: Scope }

function key(scope: Scope) {
  return JSON.stringify([scope.model, scope.id, scope.locale])
}

/**
 * Evaluate required edges against the final set, including surviving sources
 * outside the release. This is not a substitute for authorization, hierarchy,
 * file readiness or the transaction's version checks.
 */
export function releaseReferenceBlocker(
  current: { readonly complete: boolean; readonly sources: readonly Projection[] },
  changes: readonly Change[],
): 'incomplete' | 'duplicate' | 'missing-target' | undefined {
  if (!current.complete || current.sources.length > integrityScanLimit || changes.length > 500) return 'incomplete'
  const final = new Map<string, Projection>()
  for (const source of current.sources) {
    const id = key(source)
    if (final.has(id)) return 'duplicate'
    final.set(id, source)
  }
  const touched = new Set<string>()
  for (const change of changes) {
    const id = key(change.source)
    if (touched.has(id)) return 'duplicate'
    touched.add(id)
    if (change.action === 'withdraw') final.delete(id)
    else final.set(id, change.source)
  }
  let remaining = integrityScanLimit
  let missing = false
  for (const source of final.values()) {
    remaining -= source.references.length
    if (remaining < 0) return 'incomplete'
    for (const target of source.references) {
      if (!final.has(key(target))) missing = true
    }
  }
  return missing ? 'missing-target' : undefined
}
