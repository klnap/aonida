import { integrityScanLimit } from '../integrity.js'
import type { DocumentReference } from '../persistence.js'
import type { ContentReference } from '../references.js'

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
      if (!target.weak && !final.has(key(target))) missing = true
    }
  }
  return missing ? 'missing-target' : undefined
}
