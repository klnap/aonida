import type { EditorialTask, EditorialTaskCommand, EditorialTaskDraft, EditorialTaskHistoryEntry, EditorialTaskPriority, EditorialTaskStatus } from './domain.js'

export interface EditorialTaskQuery {
  readonly assigneeId?: string
  readonly creatorId?: string
  readonly status?: EditorialTaskStatus
  readonly priority?: EditorialTaskPriority
  readonly model?: string
  readonly dueBefore?: string
  readonly dueAfter?: string
  readonly offset: number
  readonly limit: number
}

export interface EditorialTaskPage {
  readonly items: readonly EditorialTask[]
  readonly total: number
}

/** Internal persistence boundary. Callers must authorize task targets before reading or writing. */
export interface EditorialTaskStore {
  create(input: { readonly id: string; readonly draft: EditorialTaskDraft; readonly actorId: string; readonly now: string }): Promise<EditorialTask | null>
  read(id: string): Promise<EditorialTask | null>
  list(query: EditorialTaskQuery): Promise<EditorialTaskPage>
  history(input: { readonly taskId: string; readonly beforeVersion?: number; readonly limit: number }): Promise<readonly EditorialTaskHistoryEntry[]>
  mutate(input: { readonly command: EditorialTaskCommand; readonly actorId: string; readonly now: string }): Promise<EditorialTask | null>
}
