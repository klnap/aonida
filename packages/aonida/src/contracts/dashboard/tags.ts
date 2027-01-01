export interface Tag {
  id: string
  name: string
  color: string
  description: string | null
  parentId: string | null
  createdAt: string
  updatedAt: string
}
export interface TagFilter {
  ids?: readonly string[]
  match?: 'any' | 'all'
  includeDescendants?: boolean
  untagged?: boolean
}
type Metadata = Pick<Tag, 'name' | 'color'> & { description?: string | null }
type Resources = { model: string; documentIds: readonly string[]; locale?: string }
export type TagCommand =
  | { action: 'list'; search?: string; pagination?: import('@aonida/sdk/contracts').PaginationInput }
  | { action: 'read'; id: string }
  | ({ action: 'create'; parentId?: string | null } & Metadata)
  | ({ action: 'update'; id: string } & Metadata)
  | { action: 'move'; id: string; parentId: string | null; expectedParentId?: string | null }
  | { action: 'delete'; id: string; mode?: 'branch' | 'promote' }
  | { action: 'merge'; ids: readonly string[]; targetId: string }
  | ({ action: 'assigned' } & Resources)
  | ({ action: 'assign'; ids: readonly string[]; requestId?: string } & Resources)
  | ({ action: 'remove'; ids: readonly string[] } & Resources)
  | { action: 'undo'; receipt: string }
  | { action: 'replace'; model: string; documentId: string; ids: readonly string[]; expectedIds: readonly string[]; locale?: string }
export interface TagResult {
  tags: Tag[]
  total: number
  assignments: Record<string, string[]>
  changed: number
  /** Assignment responses advertise request tracking without exposing the application scope. */
  tracksAssignments?: boolean
  /** Single-tag assign only. A no-op reports zero added and no Undo. */
  added?: number
  unchanged?: number
  undo?: { receipt: string; expiresAt: string }
  /** Includes a previously completed Undo when reconciling a lost response. */
  undone?: number
}

export type TagResponse<C extends TagCommand> = C extends { action: 'list' }
  ? import('@aonida/sdk/contracts').Paginated<Tag, C extends { pagination: infer P } ? P : undefined>
  : TagResult
