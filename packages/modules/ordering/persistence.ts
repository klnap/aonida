import type { HierarchyMode } from '../taxonomy/persistence.js'

/** A ranking is identified by its collection, stable source key and context document identity. */
export interface OrderingIdentity {
  readonly model: string
  readonly source: string
  readonly contextId: string
}
export interface OrderingItem {
  readonly id: string
  readonly rank: string
  readonly title?: string
}
export interface OrderingSnapshot extends OrderingIdentity {
  readonly mode: HierarchyMode
  readonly locale?: string
  readonly version: number
  readonly modeVersion: number
  readonly total: number
  readonly items: readonly OrderingItem[]
}
export interface OrderingSource {
  readonly key: string
  readonly label: string
  readonly contextModel: string
  readonly field: string
  readonly direction: 'member-to-context' | 'context-to-member'
  readonly enabled: boolean
}
export interface OrderingSourcesSnapshot {
  readonly model: string
  readonly enabled: boolean
  readonly version: number
  readonly sources: readonly OrderingSource[]
}
export interface OrderingContext {
  readonly id: string
  readonly title: string
}
export interface OrderingDatabaseOperations {
  sources(input: { readonly model: string }): Promise<OrderingSourcesSnapshot>
  configureSources(input: { readonly model: string; readonly enabled: readonly string[]; readonly globalEnabled: boolean; readonly expectedVersion: number }): Promise<OrderingSourcesSnapshot>
  contexts(input: OrderingIdentity & { readonly search?: string; readonly offset: number; readonly limit: number }): Promise<{ readonly contexts: readonly OrderingContext[]; readonly total: number }>
  snapshot(input: OrderingIdentity & { readonly locale?: string; readonly stage?: 'draft' | 'published'; readonly search?: string; readonly offset: number; readonly limit: number }): Promise<OrderingSnapshot>
  save(input: OrderingIdentity & { readonly locale?: string; readonly expectedVersion: number; readonly placements: readonly { readonly id: string; readonly beforeId?: string; readonly afterId?: string }[] }): Promise<OrderingSnapshot>
  setMode(input: OrderingIdentity & { readonly locale?: string; readonly mode: HierarchyMode; readonly locales: readonly string[]; readonly expectedVersion: number; readonly referenceLocale?: string }): Promise<OrderingSnapshot>
}
