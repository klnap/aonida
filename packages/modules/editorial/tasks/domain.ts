export type EditorialTaskStatus = 'open' | 'in-progress' | 'done' | 'cancelled'
export type EditorialTaskPriority = 1 | 2 | 3 | 4 | 5

export type EditorialTaskAnchor =
  | { readonly scope: 'document' }
  | { readonly scope: 'shared'; readonly path: readonly string[] }
  | { readonly scope: 'localized'; readonly path: readonly string[]; readonly locale: string }

export interface EditorialTaskTarget {
  readonly model: string
  readonly documentId: string
  readonly anchor: EditorialTaskAnchor
  readonly sourceVersion?: number
  readonly campaignId?: string
}

export interface EditorialTask {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly createdBy: string
  readonly assigneeId: string
  readonly priority: EditorialTaskPriority
  readonly dueAt?: string
  readonly timeZone?: string
  readonly status: EditorialTaskStatus
  readonly target: EditorialTaskTarget
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export type EditorialTaskCommand =
  | { readonly action: 'edit'; readonly id: string; readonly expectedVersion: number; readonly title?: string; readonly description?: string | null; readonly priority?: EditorialTaskPriority; readonly dueAt?: string | null; readonly timeZone?: string | null }
  | { readonly action: 'assign' | 'reassign'; readonly id: string; readonly expectedVersion: number; readonly assigneeId: string }
  | { readonly action: 'start'; readonly id: string; readonly expectedVersion: number }
  | { readonly action: 'complete' | 'reopen' | 'cancel'; readonly id: string; readonly expectedVersion: number }

export interface EditorialTaskHistoryEntry {
  readonly taskId: string
  readonly version: number
  readonly action: 'create' | EditorialTaskCommand['action']
  readonly actorId: string
  readonly changedAt: string
  readonly snapshot: EditorialTask
}

export interface EditorialTaskDraft {
  readonly title: string
  readonly description?: string
  readonly assigneeId: string
  readonly priority: EditorialTaskPriority
  readonly dueAt?: string
  readonly timeZone?: string
  readonly target: EditorialTaskTarget
}

export class EditorialTaskConflict extends Error {
  constructor() {
    super('This task changed. Reload it and retry with the current version.')
    this.name = 'EditorialTaskConflict'
  }
}

function validTimeZone(value: string) {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true } catch { return false }
}

function normalizeDeadline(dueAt: string | null | undefined, timeZone: string | null | undefined) {
  if (dueAt == null && timeZone == null) return { dueAt: undefined, timeZone: undefined }
  if (typeof dueAt !== 'string' || typeof timeZone !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(dueAt) ||
      !Number.isFinite(Date.parse(dueAt)) || !validTimeZone(timeZone)) {
    throw new TypeError('Provide a valid absolute deadline and IANA time zone together.')
  }
  return { dueAt: new Date(dueAt).toISOString(), timeZone }
}

export function createEditorialTask(input: {
  readonly id: string
  readonly draft: EditorialTaskDraft
  readonly actorId: string
  readonly now: string
}): EditorialTask {
  if (!input.id || !input.actorId || !Number.isFinite(Date.parse(input.now))) throw new TypeError('Task identity and timestamp are required.')
  const { draft } = input
  const title = draft.title.trim()
  if (!title || title.length > 200) throw new TypeError('Task title must contain 1 to 200 characters.')
  if (!draft.assigneeId) throw new TypeError('A task assignee is required.')
  if (!Number.isInteger(draft.priority) || draft.priority < 1 || draft.priority > 5) throw new TypeError('Task priority must be between 1 and 5.')
  if (draft.description !== undefined && draft.description.length > 4000) throw new TypeError('Task description is limited to 4,000 characters.')
  if (!draft.target.model || !draft.target.documentId || !draft.target.anchor) throw new TypeError('A task target is required.')
  const deadline = normalizeDeadline(draft.dueAt, draft.timeZone)
  return { id: input.id, title, ...(draft.description === undefined ? {} : { description: draft.description }),
    createdBy: input.actorId, assigneeId: draft.assigneeId, priority: draft.priority,
    ...(deadline.dueAt === undefined ? {} : { dueAt: deadline.dueAt }),
    ...(deadline.timeZone === undefined ? {} : { timeZone: deadline.timeZone }), status: 'open',
    target: structuredClone(draft.target), version: 1, createdAt: input.now, updatedAt: input.now }
}

export function applyEditorialTaskCommand(task: EditorialTask, command: EditorialTaskCommand, actorId: string, now: string): EditorialTask {
  if (task.id !== command.id || task.version !== command.expectedVersion) throw new EditorialTaskConflict()
  if (!Number.isFinite(Date.parse(now))) throw new TypeError('Task change timestamp is invalid.')
  let next: EditorialTask
  switch (command.action) {
    case 'edit': {
      if (task.status === 'cancelled') throw new EditorialTaskConflict()
      const title = command.title === undefined ? task.title : command.title.trim()
      if (!title || title.length > 200) throw new TypeError('Task title must contain 1 to 200 characters.')
      const description = command.description === null ? undefined : command.description ?? task.description
      if (description !== undefined && description.length > 4000) throw new TypeError('Task description is limited to 4,000 characters.')
      const priority = command.priority ?? task.priority
      if (!Number.isInteger(priority) || priority < 1 || priority > 5) throw new TypeError('Task priority must be between 1 and 5.')
      const clearDeadline = command.dueAt === null && command.timeZone == null || command.timeZone === null && command.dueAt == null
      const deadline = clearDeadline ? { dueAt: undefined, timeZone: undefined }
        : command.dueAt === undefined && command.timeZone === undefined
        ? { dueAt: task.dueAt, timeZone: task.timeZone }
        : normalizeDeadline(command.dueAt === undefined ? task.dueAt : command.dueAt,
          command.timeZone === undefined ? task.timeZone : command.timeZone)
      const { description: _description, dueAt: _dueAt, timeZone: _timeZone, ...base } = task
      next = { ...base, title, ...(description === undefined ? {} : { description }), priority,
        ...(deadline.dueAt === undefined ? {} : { dueAt: deadline.dueAt }),
        ...(deadline.timeZone === undefined ? {} : { timeZone: deadline.timeZone }) }
      break
    }
    case 'assign':
    case 'reassign':
      if (!command.assigneeId || task.status === 'cancelled') throw new EditorialTaskConflict()
      next = { ...task, assigneeId: command.assigneeId }
      break
    case 'start':
      if (task.status !== 'open') throw new EditorialTaskConflict()
      next = { ...task, status: 'in-progress' }
      break
    case 'complete':
      if (task.status !== 'open' && task.status !== 'in-progress') throw new EditorialTaskConflict()
      next = { ...task, status: 'done' }
      break
    case 'reopen':
      if (task.status !== 'done') throw new EditorialTaskConflict()
      next = { ...task, status: 'open' }
      break
    case 'cancel':
      if (task.status !== 'open' && task.status !== 'in-progress') throw new EditorialTaskConflict()
      next = { ...task, status: 'cancelled' }
      break
  }
  return { ...next, version: task.version + 1, updatedAt: now }
}

export function editorialTaskOverdue(task: Pick<EditorialTask, 'dueAt' | 'status'>, now: Date | string): boolean {
  if (!task.dueAt || task.status === 'done' || task.status === 'cancelled') return false
  const deadline = Date.parse(task.dueAt), observedAt = now instanceof Date ? now.getTime() : Date.parse(now)
  return Number.isFinite(deadline) && Number.isFinite(observedAt) && deadline <= observedAt
}
