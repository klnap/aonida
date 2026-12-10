export type HierarchyMode = 'global' | 'per-locale'
export interface HierarchyNode {
  readonly id: string
  readonly parentId: string | null
  readonly rank: number
  readonly mpath: string
  readonly icon: string | null
  readonly title?: string
  readonly path?: string | null
}
export interface HierarchySnapshot {
  readonly model: string
  readonly mode: HierarchyMode
  readonly version: number
  readonly nodes: readonly HierarchyNode[]
}
export interface HierarchyPlacement {
  readonly id: string
  readonly parentId: string | null
  readonly rank: number
}
export interface HierarchyDatabaseOperations {
  snapshot(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<HierarchySnapshot>
  save(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly placements?: readonly HierarchyPlacement[]; readonly icon?: { readonly id: string; readonly value: string | null } }): Promise<HierarchySnapshot>
  setMode(input: { readonly model: string; readonly locale?: string; readonly expectedVersion: number; readonly mode: HierarchyMode; readonly locales: readonly string[]; readonly referenceLocale?: string }): Promise<HierarchySnapshot>
  relatedIds(input: { readonly model: string; readonly id: string; readonly locale?: string; readonly sourceLocale?: string; readonly stage?: 'draft' | 'published'; readonly scope: 'direct' | 'subtree'; readonly sourceModel: string; readonly field: string }): Promise<readonly string[]>
  place(input: { readonly model: string; readonly id: string; readonly parentId: string | null; readonly locale?: string }): Promise<void>
  publish(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  unpublish(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<boolean>
  discardDraft(input: { readonly model: string; readonly id: string; readonly locale?: string }): Promise<void>
  pending(input: { readonly model: string; readonly ids: readonly string[]; readonly locale?: string }): Promise<readonly string[]>
  validatePaths(input: { readonly model: string; readonly locale?: string; readonly stage?: 'draft' | 'published' }): Promise<void>
  guardTrash(input: { readonly model: string; readonly id: string }): Promise<void>
}
