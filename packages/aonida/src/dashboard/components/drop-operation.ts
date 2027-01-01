import type { ReactNode } from 'react'

export type DropIntent = 'assign' | 'reparent' | 'before' | 'after'
export interface DropIdentity {
  readonly kind: string
  readonly id: string
}
export interface DropRequest {
  readonly items: readonly DropIdentity[]
  readonly target: DropIdentity
  readonly intent: DropIntent
}
export interface DropSource {
  readonly items: readonly DropIdentity[]
  readonly intents: readonly DropIntent[]
  readonly revision?: string
  /** Only use text already authorized for this selection. */
  readonly label: string
  readonly preview?: ReactNode
  readonly restoreFocus?: () => void
  commit(request: DropRequest, signal: AbortSignal): Promise<void> | void
}
export interface DropTarget {
  readonly identity: DropIdentity
  readonly intent: DropIntent
  readonly label: string
  /** Return a translated reason to reject the request. */
  accepts(request: DropRequest): true | string
  expand?(): void
}

function identity({ kind, id }: DropIdentity) {
  return Object.freeze({ kind, id })
}

export function selectionKey(items: readonly DropIdentity[]) {
  return JSON.stringify(items.map(identity))
}

export function targetKey(target: DropTarget) {
  return JSON.stringify([identity(target.identity), target.intent])
}

/** Capture identifiers only. A recycled row must never retarget an active gesture. */
export function beginDrop(source: DropSource) {
  const items = Object.freeze(source.items.map(identity))
  if (!items.length || items.some(item => !item.kind || !item.id) ||
    new Set(items.map(item => JSON.stringify(item))).size !== items.length) return
  const allowed = new Set(source.intents)
  const revision = source.revision
  const controller = new AbortController()
  let committed = false
  function evaluate(current: DropSource, target: DropTarget) {
    if (committed || controller.signal.aborted || current.revision !== revision || selectionKey(current.items) !== selectionKey(items) ||
      !allowed.has(target.intent) || !current.intents.includes(target.intent)) return
    const request = Object.freeze({ items, target: identity(target.identity), intent: target.intent })
    return { request, decision: target.accepts(request) }
  }
  return {
    items, evaluate,
    cancel: () => controller.abort(),
    async finish(current: DropSource, target: DropTarget, expected: string) {
      if (targetKey(target) !== expected) return
      const result = evaluate(current, target)
      if (!result || result.decision !== true) return
      committed = true
      await current.commit(result.request, controller.signal)
      return !controller.signal.aborted
    },
  }
}
