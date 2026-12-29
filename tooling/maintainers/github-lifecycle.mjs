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
  return eligibleTasks(tasks).rows.map(({ task }) => task)
}

const activeEpic = (task) =>
  task.epic === true &&
  (task.claimed === true || task.status === 'In Progress' || task.status === 'In Review')

function safeTask(task) {
  return {
    ...(Number.isSafeInteger(task.number) && task.number > 0 ? { number: task.number } : {}),
    ...(typeof task.planningId === 'string' && planningIdPattern.test(task.planningId)
      ? { planningId: task.planningId }
      : {}),
    ...(typeof task.itemId === 'string' && task.itemId.length <= 128
      ? { itemId: task.itemId }
      : {}),
    ...(task.parent === null || (Number.isSafeInteger(task.parent) && task.parent > 0)
      ? { parent: task.parent }
      : {}),
    ...(task.epic === true ? { epic: true } : {}),
    ...(statuses.has(task.status) ? { status: task.status } : {}),
    ...(priorities.has(task.priority) ? { priority: task.priority } : {}),
  }
}

function eligibleTasks(tasks) {
  if (!Array.isArray(tasks)) throw new Error('Expected GitHub issues')
  const planningIds = new Set()
  const issueNumbers = new Set()
  for (const task of tasks) {
    if (!task || !Number.isSafeInteger(task.number) || task.number < 1)
      return { invalid: true, rows: [] }
    if (typeof task.planningId !== 'string' || !planningIdPattern.test(task.planningId))
      return { invalid: true, rows: [] }
    if (planningIds.has(task.planningId)) return { invalid: true, rows: [] }
    planningIds.add(task.planningId)
    if (issueNumbers.has(task.number)) return { invalid: true, rows: [] }
    issueNumbers.add(task.number)
  }
  const byNumber = new Map(tasks.map((task) => [task.number, task]))
  const dependencyReason = (task) => {
    if (Array.isArray(task.dependencies)) {
      if (
        task.dependencies.some(
          (dependency) =>
            typeof dependency?.repository === 'string' && dependency.repository !== 'klnap/aonida',
        )
      )
        return 'cross-repository-prerequisite'
      if (
        task.dependencies.some((dependency) => {
          const prerequisite = byNumber.get(dependency?.number)
          if (dependency?.repository !== 'klnap/aonida' || !prerequisite) return false
          const dependentEpic = task.epic === true ? task.number : task.parent
          const prerequisiteEpic =
            prerequisite.epic === true ? prerequisite.number : prerequisite.parent
          return dependentEpic !== prerequisiteEpic
        })
      )
        return 'cross-epic-prerequisite'
    }
    return 'dependencies-blocked'
  }
  const impact = new Map()
  const unblocksActive = new Set()
  const active = new Set(tasks.filter(activeEpic).map((t) => t.number))
  for (const task of tasks) {
    if (task.held && !task.closed && task.status !== 'Blocked') active.add(task.parent)
  }
  for (const task of tasks) {
    if (task.closed || task.deferred || task.status === 'Backlog') continue
    for (const dep of task.dependencies ?? []) {
      if (dep.repository !== 'klnap/aonida') continue
      impact.set(dep.number, (impact.get(dep.number) ?? 0) + 1)
      if (active.has(task.parent)) unblocksActive.add(dep.number)
    }
  }
  const rejected = []
  const rows = []
  for (const task of tasks) {
    const reasons = []
    if (task.deferred) reasons.push('deferred')
    if (task.trusted !== true) reasons.push('untrusted')
    if (task.complete === false) reasons.push('incomplete-evidence')
    if (task.completed === true || task.closed !== false) reasons.push('closed-or-completed')
    if (task.claimed === true) reasons.push(task.epic === true ? 'active-epic' : 'claimed')
    if (task.status !== 'Ready') reasons.push('status-not-ready')
    if (task.dependenciesReady !== true) {
      reasons.push(dependencyReason(task))
    }
    if (
      !Array.isArray(task.prs) ||
      !task.prs.every((pr) => pr?.state === 'CLOSED' || pr?.state === 'MERGED')
    )
      reasons.push('pull-request-active-or-unknown')
    if (!priorities.has(task.priority)) reasons.push('priority-unknown')
    if (Object.hasOwn(task, 'parent') && task.parent === null && task.epic !== true)
      reasons.push('rootless-project-item')
    if (task.epic === true) reasons.push('epic-is-container')

    let rank = task.priority === 'Critical' ? -1 : 2
    if (typeof task.parent === 'number') {
      const parent = byNumber.get(task.parent)
      if (!parent || parent.epic !== true) reasons.push('parent-epic-unavailable')
      else if (parent.trusted !== true) reasons.push('parent-untrusted')
      else if (parent.dependenciesReady !== true) reasons.push('parent-prerequisite-blocked')
      else if (parent.complete === false) reasons.push('parent-evidence-incomplete')
      else if (parent.closed !== false || parent.completed === true)
        reasons.push('parent-closed-or-completed')
      else if (parent.status === 'Blocked') reasons.push('parent-blocked')
      else if (!['Ready', 'In Progress', 'In Review'].includes(parent.status))
        reasons.push('parent-not-approved')
      else if (!priorities.has(parent.priority)) reasons.push('parent-priority-unknown')
      else if (task.priority !== 'Critical')
        rank = active.has(parent.number) ? 0 : unblocksActive.has(task.number) ? 1 : 2
    }
    if (reasons.length) {
      rejected.push({ ...safeTask(task), reasons })
      continue
    }
    rows.push({
      task,
      rank,
      dashboard: task.priority !== 'Critical' && task.planningId.startsWith('DASH-') ? 1 : 0,
      epicPriority: priorities.get(byNumber.get(task.parent)?.priority) ?? priorities.size,
      impact: impact.get(task.number) ?? 0,
    })
  }
  rows.sort(
    (left, right) =>
      left.dashboard - right.dashboard ||
      left.rank - right.rank ||
      left.epicPriority - right.epicPriority ||
      (left.task.parent ?? Infinity) - (right.task.parent ?? Infinity) ||
      priorities.get(left.task.priority) - priorities.get(right.task.priority) ||
      right.impact - left.impact ||
      left.task.number - right.task.number,
  )
  return { invalid: false, rows, rejected }
}

export function explainSelection(tasks) {
  const result = eligibleTasks(tasks)
  if (result.invalid) {
    return {
      selected: null,
      rejected: tasks
        .filter(Boolean)
        .map((task) => ({ ...safeTask(task), reasons: ['invalid-inventory'] })),
    }
  }
  const first = result.rows[0]
  return {
    selected: first
      ? {
          ...safeTask(first.task),
          reason:
            first.rank === -1
              ? 'highest-ranked Critical task'
              : first.rank === 0
                ? 'highest-ranked task in an active Epic'
                : first.rank === 1
                  ? 'prerequisite for an active Epic'
                  : first.task.parent
                    ? 'highest-ranked task in a dormant Epic'
                    : 'highest-ranked independent task',
        }
      : null,
    rejected: result.rejected,
  }
}
