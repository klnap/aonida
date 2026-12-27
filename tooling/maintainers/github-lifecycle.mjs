const statuses = new Set(['Backlog', 'Ready', 'In Progress', 'In Review', 'Blocked', 'Done'])
const priorities = new Map([
  ['Critical', 0],
  ['High', 1],
  ['Medium', 2],
  ['Low', 3],
])
const planningIdPattern = /^[A-Z][A-Z0-9]*-[0-9]{2,}$/
const planningPattern = /^\[([A-Z][A-Z0-9]*-[0-9]{2,})\]\s+\S/

export function planningId(title) {
  if (typeof title !== 'string') return null
  return planningPattern.exec(title)?.[1] ?? null
}

function reviewReady(prs) {
  return (
    Array.isArray(prs) &&
    prs.some((pr) => pr?.state === 'OPEN' && pr.draft === false && typeof pr.base === 'string')
  )
}

export function nextStatus({
  status,
  closed = false,
  completed = false,
  blocked = false,
  claimed = false,
  dependenciesReady = false,
  prs = [],
}) {
  if (!statuses.has(status)) throw new Error('Invalid project status')
  if (typeof completed !== 'boolean' || typeof closed !== 'boolean')
    throw new Error('Invalid issue completion state')
  if (completed) return closed ? 'Done' : 'Backlog'
  if (blocked) return 'Blocked'
  if (status === 'Done') return 'Backlog'
  if (closed) return status
  if (status === 'Ready' && !dependenciesReady) return 'Backlog'
  if (reviewReady(prs)) return 'In Review'
  if (claimed) return 'In Progress'
  if (prs.some((pr) => pr?.state === 'MERGED')) return 'In Review'
  if (status === 'Blocked') return 'Backlog'
  // Readiness is an owner-approved project decision. Dependency changes alone
  // never promote a planned issue into the work queue.
  return status
}

export function selectReady(tasks) {
  if (!Array.isArray(tasks)) throw new Error('Expected GitHub issues')
  const planningIds = new Set()
  const issueNumbers = new Set()
  for (const task of tasks) {
    if (!task || !Number.isSafeInteger(task.number) || task.number < 1) return []
    if (typeof task.planningId !== 'string' || !planningIdPattern.test(task.planningId)) return []
    if (planningIds.has(task.planningId)) return []
    planningIds.add(task.planningId)
    if (issueNumbers.has(task.number)) return []
    issueNumbers.add(task.number)
  }
  return tasks
    .filter(
      (task) =>
        task.trusted === true &&
        task.status === 'Ready' &&
        task.closed === false &&
        task.claimed === false &&
        task.dependenciesReady === true &&
        Array.isArray(task.prs) &&
        task.prs.every((pr) => pr?.state === 'CLOSED' || pr?.state === 'MERGED') &&
        priorities.has(task.priority),
    )
    .toSorted(
      (left, right) =>
        priorities.get(left.priority) - priorities.get(right.priority) ||
        left.number - right.number,
    )
}
