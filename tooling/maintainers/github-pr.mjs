import { api, repo } from './github-api.mjs'

// Only edit the one line owned by this workflow. Never infer finality from
// the number of open pull requests, or from user-supplied PR prose.
export function linkBody(task, pr, final) {
  if (task.closed || !task.trusted || !task.claimed) throw Error('Expected reserved approved issue')
  if (
    final &&
    (pr.draft ||
      pr.base.ref !== 'main' ||
      !task.dependenciesReady ||
      !task.childrenReady ||
      task.prs.some((other) => other.number !== pr.number && other.state === 'OPEN'))
  )
    throw Error('Final closure requires a ready main PR and completed prerequisites')
  const suffix = ' (' + task.planningId + ')'
  const link = (final ? 'Closes' : 'Refs') + ' #' + task.number + suffix
  const lines = (pr.body ?? '').split(/\r?\n/)
  const managed = new RegExp('^(?:Closes|Refs) #' + task.number + '$')
  const remaining = lines
    .filter((line) => !managed.test(line.endsWith(suffix) ? line.slice(0, -suffix.length) : line))
    .join('\n')
    .trim()
  if (
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[:]?\s*(?:https?:\/\/github\.com\/|(?:[\w.-]+\/[\w.-]+)?#)/i.test(
      remaining,
    )
  )
    throw Error('Review conflicting closing keywords before linking')
  return link + '\n\n' + remaining
}

export function linkPR(task, { branch, head, final, details }, request = api) {
  const path = repo + '/pulls'
  const matches = request(path + '?state=open&head=' + encodeURIComponent('klnap:' + branch))
  if (!Array.isArray(matches) || matches.length > 1) throw Error('Ambiguous open pull requests')
  let pr = matches[0]
  if (!pr) {
    const { title, body, draft = false, base = 'main' } = details()
    if (!title || !body || typeof draft !== 'boolean')
      throw Error('Expected reviewed PR title and body')
    if (request(repo + '/branches/' + encodeURIComponent(branch)).commit.sha !== head)
      throw Error('Publish the verified branch first')
    const linked = linkBody(task, { body, draft, base: { ref: base } }, final)
    pr = request(path, { method: 'POST', body: { head: branch, base, title, body: linked, draft } })
  }
  if (
    pr.head?.repo?.full_name !== 'klnap/aonida' ||
    pr.head.ref !== branch ||
    pr.head.sha !== head ||
    pr.base?.repo?.full_name !== 'klnap/aonida' ||
    pr.state !== 'open'
  )
    throw Error('Reconcile pull request repository and head')
  const body = linkBody(task, pr, final)
  if (body !== pr.body) pr = request(path + '/' + pr.number, { method: 'PATCH', body: { body } })
  if (pr.head.sha !== head || pr.body !== body || (final && (pr.draft || pr.base.ref !== 'main')))
    throw Error('Reconcile changed pull request')
  return { number: pr.number, draft: pr.draft, base: pr.base.ref }
}
