import { api } from './github-api.mjs'
import { planningId } from './github-lifecycle.mjs'

const page = 'pageInfo { hasNextPage endCursor }'
const issueFields = `
  id number title closed stateReason author {login}
  repository {nameWithOwner} parent {number repository {nameWithOwner}}
  blockedBy(first:50) {nodes {number closed stateReason repository {nameWithOwner}} ${page}}
  subIssuesSummary {total completed}
  closedByPullRequestsReferences(first:50, includeClosedPrs:true) {
    nodes {number repository {nameWithOwner}} ${page}
  }
  timelineItems(first:50, itemTypes:[CROSS_REFERENCED_EVENT]) {
    nodes {...on CrossReferencedEvent {isCrossRepository source {
      ...on PullRequest {number state isDraft baseRefName headRefName headRefOid authorAssociation mergeCommit {oid}}
    }}} ${page}
  }`

function records(request, field, args, fields) {
  const query = `query($after:String){repository(owner:"klnap",name:"aonida"){
    id ${field}(first:25, after:$after ${args}){nodes{${fields}} ${page}}
  }}`
  const rows = []
  let after = null
  do {
    const { repository } = request('graphql', { body: { query, variables: { after } } }).data
    if (repository.id !== 'R_kgDOWJMzvA') throw Error('Unexpected repository')
    const result = repository[field]
    rows.push(...result.nodes)
    const next = result.pageInfo.hasNextPage ? result.pageInfo.endCursor : null
    if (result.pageInfo.hasNextPage && (!next || next === after))
      throw Error('Incomplete GitHub page')
    after = next
  } while (after)
  return rows
}

// Resolve in batches. The authoritative write path rechecks the exact remote ref.
export function readClaims(request = api) {
  const refs = records(
    request,
    'refs',
    ',refPrefix:"refs/heads/coordination/"',
    'name target {...on Commit {oid tree {entries {name object {...on Blob {text}}}}}}',
  )
  return new Map(
    refs.map(({ name, target }) => {
      const entries = target.tree.entries
      if (entries.length !== 1 || entries[0].name !== 'claim.json')
        throw Error('Invalid coordination ref')
      const { state, number, version } = JSON.parse(entries[0].object.text)
      if (version !== 1 || !['held', 'released', 'bound'].includes(state))
        throw Error('Invalid coordination state')
      return [name, { state, number, oid: target.oid }]
    }),
  )
}

export function readIssues(request = api) {
  return summarize(records(request, 'issues', '', issueFields))
}

// Only hydrate cards (or known recovery IDs). Never discover candidates via repository search.
export function readProjectIssues(items, request = api) {
  const issues = []
  const query = `query($ids:[ID!]!){nodes(ids:$ids){... on Issue{${issueFields}}}}`
  for (let offset = 0; offset < items.length; offset += 20) {
    const batch = items.slice(offset, offset + 20)
    const ids = batch.map((item) => item.nodeId)
    const { nodes } = request('graphql', { body: { query, variables: { ids } } }).data
    if (nodes?.length !== ids.length) throw Error('Incomplete project issue inventory')
    for (const [index, issue] of nodes.entries()) {
      if (
        !issue ||
        issue.id !== ids[index] ||
        issue.number !== batch[index].number ||
        issue.repository?.nameWithOwner !== 'klnap/aonida' ||
        (issue.parent && issue.parent.repository?.nameWithOwner !== 'klnap/aonida')
      )
        throw Error('Unexpected project issue identity')
      for (const name of ['blockedBy', 'closedByPullRequestsReferences', 'timelineItems']) {
        const connection = issue[name]
        const seen = new Set()
        while (connection.pageInfo.hasNextPage) {
          const after = connection.pageInfo.endCursor
          if (!after || seen.has(after)) throw Error('Incomplete project issue evidence')
          seen.add(after)
          const fields = issueFields.replace(name + '(first:50', name + '(first:50, after:$after')
          const more = `query($id:ID!, $after:String!){node(id:$id){... on Issue{${fields}}}}`
          const node = request('graphql', {
            body: { query: more, variables: { id: issue.id, after } },
          }).data.node
          if (node?.id !== issue.id) throw Error('Project issue changed during pagination')
          connection.nodes.push(...node[name].nodes)
          connection.pageInfo = node[name].pageInfo
        }
      }
      issues.push(issue)
    }
  }
  const rows = summarize(issues)
  if (rows.length !== items.length || rows.some((row) => !row.complete))
    throw Error('Incomplete project issue evidence')
  return rows
}

function summarize(rows) {
  return rows.flatMap((issue) => {
    const id = planningId(issue.title)
    if (!id) return []
    const {
      number,
      closed,
      blockedBy,
      subIssuesSummary,
      closedByPullRequestsReferences: closing,
      timelineItems,
    } = issue
    const complete = [blockedBy, closing, timelineItems].every(
      (c) => c.pageInfo.hasNextPage === false,
    )
    const closers = new Set(
      closing.nodes
        .filter((pr) => pr.repository.nameWithOwner === 'klnap/aonida')
        .map((pr) => pr.number),
    )
    const prs = new Map()
    for (const event of timelineItems.nodes) {
      const pr = event?.source
      if (
        event?.isCrossRepository !== false ||
        !pr?.number ||
        !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.authorAssociation)
      )
        continue
      prs.set(pr.number, {
        number: pr.number,
        state: pr.state,
        draft: pr.isDraft,
        base: pr.baseRefName,
        branch: pr.headRefName,
        head: pr.headRefOid,
        final: closers.has(pr.number),
        integrated: pr.mergeCommit?.oid,
      })
    }
    const dependenciesReady =
      complete && blockedBy.nodes.every((i) => i?.closed && i.stateReason === 'COMPLETED')
    const completed =
      closed &&
      issue.stateReason === 'COMPLETED' &&
      dependenciesReady &&
      subIssuesSummary.total === subIssuesSummary.completed &&
      [...prs.values()].some((pr) => pr.final && pr.base === 'main' && pr.state === 'MERGED') &&
      ![...prs.values()].some((pr) => pr.state === 'OPEN')
    return [
      {
        number,
        planningId: id,
        ...(Object.hasOwn(issue, 'parent') ? { parent: issue.parent?.number ?? null } : {}),
        epic: id.startsWith('EPIC-') || subIssuesSummary.total > 0,
        deferred: /^\[[^\]]+\]\s+Deferred\b/i.test(issue.title),
        childCount: subIssuesSummary.total,
        nodeId: issue.id,
        owner: issue.author?.login === 'klnap',
        closed,
        closureVerified: issue.stateReason === 'COMPLETED',
        completed,
        complete,
        dependenciesReady,
        dependencies: blockedBy.nodes.map((i) => ({
          repository: i?.repository?.nameWithOwner,
          number: i?.number,
        })),
        childrenReady: subIssuesSummary.total === subIssuesSummary.completed,
        prs: [...prs.values()],
      },
    ]
  })
}

export function reconcile(issues, items, claims, localTasks = []) {
  return issues.map((issue) => {
    const matches = items.filter((item) => item.number === issue.number)
    const item = matches[0]
    const key = issue.planningId
    const mapping = claims.get('planning-' + key)
    const claim = claims.get('issue-' + issue.number)
    const local = localTasks.filter((task) => task.issue === issue.number)
    const unique = issues.filter((other) => other.planningId === key).length === 1
    const bound = mapping?.state === 'bound' && mapping.number === issue.number
    // A planning session can prepare the private project without running local tools.
    // Bind that existing issue on the first authorized start. Never replace a mapping.
    const eligible =
      !mapping &&
      issue.owner &&
      (issue.epic ||
        item?.status === 'Ready' ||
        (item?.status === 'Blocked' && item.approvedAfterDependencies))
    const trusted =
      unique &&
      (bound || eligible) &&
      local.every(
        (t) =>
          (!t.itemId || t.itemId === item?.itemId) &&
          (!Object.hasOwn(t, 'parent') || t.parent === issue.parent),
      ) &&
      matches.length === 1 &&
      item.planningId === key &&
      item.nodeId === issue.nodeId &&
      issue.complete
    return {
      ...issue,
      itemId: item?.itemId,
      approvedAfterDependencies: item?.approvedAfterDependencies,
      status: item?.status,
      priority: item?.priority,
      trusted,
      unique,
      bound,
      held: claim?.state === 'held',
      released: claim?.state === 'released',
      claimed: claim?.state === 'held' || local.length > 0,
      reservation: claim?.oid,
      local: local.map(({ id, status, conflicts, branch, head, pr, action }) => ({
        id,
        status,
        conflicts,
        branch,
        head,
        pr,
        action,
      })),
    }
  })
}

// A held Planning ID survives an uncertain create. Reconcile the existing
// issue with the original ticket before binding. Never retry a POST on timeout.
export function register(input, { claims, secret, request = api, list = readIssues }) {
  const { title, body, labels = [], milestone, number } = input
  const id = number === undefined ? planningId(title) : input.planningId
  if (
    !id ||
    (number === undefined ? !body : !Number.isSafeInteger(number) || number < 1) ||
    !Array.isArray(labels) ||
    !labels.every((label) => /^area:[a-z0-9-]+$/.test(label))
  )
    throw Error('Expected an approved issue title, English body and area labels')
  const key = 'planning-' + id
  const matching = () => {
    const matches = list(request).filter((issue) => issue.planningId === id)
    if (
      number !== undefined &&
      (matches.length !== 1 || matches[0].number !== number || matches[0].closed)
    )
      throw Error('Reconcile the approved issue before binding')
    return matches
  }
  const before = matching()
  if (before.length > 1 || before.some((issue) => !issue.owner))
    throw Error('Conflicting Planning ID')
  const current = claims.inspect(key)
  if (current?.state === 'bound') {
    if (before.length !== 1 || before[0].number !== current.number)
      throw Error('Planning ID binding mismatch')
    return before[0]
  }
  if (current?.state === 'held') {
    if (!before.length)
      throw Error(
        'Creation outcome unknown. Verify GitHub before releasing the planning reservation.',
      )
  } else {
    claims.acquire(key, secret)
  }
  claims.assertOwner(key, secret)
  const found = matching()
  if (found.length > 1 || found.some((issue) => !issue.owner))
    throw Error('Conflicting Planning ID')
  let issue = found[0]
  if (!issue) {
    if (before.length || current?.state === 'held') throw Error('Reconcile the previous creation')
    const created = request('repos/klnap/aonida/issues', {
      method: 'POST',
      body: { title, body, labels, milestone },
    })
    if (created.user?.login !== 'klnap' || created.title !== title)
      throw Error('Reconcile created issue and owner')
    issue = { number: created.number, planningId: id, nodeId: created.node_id }
  }
  claims.bind(key, secret, issue.number)
  return issue
}
