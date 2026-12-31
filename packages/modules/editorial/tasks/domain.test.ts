import { expect, test } from 'vite-plus/test'
import { applyEditorialTaskCommand, createEditorialTask, editorialTaskOverdue, EditorialTaskConflict } from './domain.js'

const now = '2026-03-29T00:30:00.000Z'
const task = () => createEditorialTask({ id:'00000000-0000-4000-8000-000000000001', actorId:'user:creator', now, draft:{
  title:'Verify attribution', assigneeId:'user:editor', priority:2,
  dueAt:'2026-03-29T02:00:00+02:00', timeZone:'Europe/Warsaw',
  target:{ model:'articles', documentId:'doc_01', anchor:{ scope:'localized', path:['authors','@itm_01'], locale:'pl' }, sourceVersion:7 },
} })

test('task lifecycle uses explicit versioned transitions and keeps every snapshot', () => {
  const original = task()
  const started = applyEditorialTaskCommand(original, { action:'start', id:original.id, expectedVersion:1 }, 'user:editor', '2026-03-29T01:00:00Z')
  const completed = applyEditorialTaskCommand(started, { action:'complete', id:started.id, expectedVersion:2 }, 'user:editor', '2026-03-29T01:30:00Z')
  const reopened = applyEditorialTaskCommand(completed, { action:'reopen', id:completed.id, expectedVersion:3 }, 'user:creator', '2026-03-29T01:45:00Z')
  expect([original.status, started.status, completed.status, reopened.status]).toEqual(['open','in-progress','done','open'])
  expect([original.version, started.version, completed.version, reopened.version]).toEqual([1,2,3,4])
  expect(reopened.target).toEqual(original.target)
  expect(() => applyEditorialTaskCommand(started, { action:'complete', id:started.id, expectedVersion:1 }, 'user:editor', now))
    .toThrow(EditorialTaskConflict)
  expect(() => applyEditorialTaskCommand(completed, { action:'cancel', id:completed.id, expectedVersion:3 }, 'user:editor', now))
    .toThrow(EditorialTaskConflict)
})

test('deadline is an absolute instant and completed tasks are never overdue', () => {
  const due = task()
  expect(due.dueAt).toBe('2026-03-29T00:00:00.000Z')
  expect(editorialTaskOverdue(due, now)).toBeTruthy()
  const completed = applyEditorialTaskCommand(due, { action:'complete', id:due.id, expectedVersion:1 }, 'user:editor', now)
  expect(editorialTaskOverdue(completed, '2026-03-30T00:00:00Z')).toBe(false)
  expect(() => createEditorialTask({ id:due.id, actorId:'user:creator', now, draft:{
    title:'Bad deadline', assigneeId:'user:editor', priority:1,
    dueAt:'2026-03-29T02:00:00', timeZone:'Europe/Warsaw',
    target:{ model:'articles', documentId:'doc_01', anchor:{ scope:'document' } },
  } })).toThrow(/absolute deadline/)
})
