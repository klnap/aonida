import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { api, repo, setupRepository } from './github-api.mjs'
import { createClaims } from './github-claim.mjs'
import { readClaims, readIssues, reconcile, register } from './github-issues.mjs'
import { nextStatus, selectReady } from './github-lifecycle.mjs'
import { linkPR } from './github-pr.mjs'
import { createProject } from './github-project.mjs'
import { ticket } from './github-ticket.mjs'
import { isAonida } from './worktrees.mjs'
import { qualityRun } from './watch-quality.mjs'

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const remote = 'https://github.com/klnap/aonida.git'
const input = () => JSON.parse(readFileSync(0, 'utf8'))

export function checkStart(task, local, branch, remoteExists) {
  const match = /^(?:feat|fix|refactor|perf|test|docs|chore)\/([a-z0-9][a-z0-9-]{0,62})$/.exec(
    branch,
  )
  if (
    !match ||
    remoteExists ||
    local.worktrees.some((w) => w.branch === branch) ||
    local.tasks.some((t) => t.id === match[1] || t.issue === task.number)
  )
    throw Error('Reconcile branch, worktree or existing checkpoint')
  if (
    !selectReady([task]).length ||
    local.selection.constrained ||
    local.locks.length ||
    local.tasks.some((t) => t.invalid)
  )
    throw Error('Task is not available for a new reservation')
  return match[1]
}

export function lifecycleUpdate(task, action) {
  if (!task.trusted)
    throw Error('Reconcile Planning ID, project membership and dependency evidence')
  const blocked = action === 'block' || (task.status === 'Blocked' && action !== 'unblock')
  if (action === 'release' && task.prs.some((pr) => pr.state === 'OPEN'))
    throw Error('Reconcile open pull requests before release')
  if (action === 'finish' && !task.completed)
    throw Error('Final issue integration is not confirmed')
  if (action === 'release' && !task.completed) return 'Backlog'
  return nextStatus({ ...task, blocked })
}

export function reviewedScope({ areas, contracts }) {
  if (
    ![areas, contracts].every(
      (values) =>
        Array.isArray(values) && values.every((v) => typeof v === 'string' && v.trim().length > 0),
    ) ||
    !areas.length
  )
    throw Error('Provide owned paths in areas and an array of shared contracts')
  return { areas, contracts }
}

export function verifiedIntegration(task, lookup = qualityRun) {
  const final = task.prs.find((p) => p.final && p.base === 'main' && p.state === 'MERGED')
  if (!task.completed || !final?.integrated || !final.head || !final.branch) return false
  return [
    [final.branch, final.head, 'pull_request'],
    ['main', final.integrated, 'push'],
  ].every(([branch, sha, event]) => {
    const run = lookup(branch, sha, event)
    return (
      run?.headSha === sha &&
      run.headBranch === branch &&
      run.event === event &&
      run.workflowName === 'Quality gates' &&
      run.status === 'completed' &&
      run.conclusion === 'success'
    )
  })
}

function createWorktree(cwd, branch, id, main, task, scope, save) {
  const directory = resolve(cwd, '../tbd-cms-worktrees', id)
  const evidence = join(homedir(), 'aonida-work', id)
  if (existsSync(directory) || existsSync(evidence))
    throw Error('Preserve existing worktree or evidence')
  git('worktree', 'add', '-b', branch, directory, main)
  mkdirSync(evidence, { recursive: true, mode: 0o700 })
  return save(directory, id, 0, {
    title: task.planningId,
    scope: 'GitHub issue #' + task.number,
    issue: task.number,
    planningId: task.planningId,
    ...scope,
    level: 2,
    status: 'implementing',
    evidence,
    next: 'Verify scope and dependencies on GitHub',
  })
}

export function githubWork(argv, { overview, save }) {
  const cwd = process.cwd()
  const [action = 'list', raw, argument] = argv
  const origin = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    git('remote', 'get-url', 'origin'),
  )?.[1]
  if (!isAonida(origin)) throw Error('Run from an Aonida checkout')
  if (action === 'check') {
    const number = Number(raw)
    if (!Number.isSafeInteger(number) || number < 1) throw Error('Expected issue number')
    const key = 'issue-' + number
    const claims = createClaims({ cwd })
    claims.assertOwner(key, ticket(cwd, key, process.env.AONIDA_TICKET ?? ''))
    return { number, ownerConfirmed: true }
  }
  const project = createProject({ api })
  if (action === 'setup') {
    if (argument !== '--approved' || api('user').login !== 'klnap')
      throw Error('Shared setup requires coordinated owner approval')
    if (raw === 'repository') {
      setupRepository()
      return { configured: raw }
    }
    if (raw !== 'project') throw Error('Specify repository or project setup')
    return project.setup()
  }
  const claims = createClaims({ cwd })
  const handle = process.env.AONIDA_TICKET
  const local = overview(cwd)
  const issues = readIssues()
  const refs = readClaims()
  const items = action === 'issues' ? [] : project.list()
  const tasks = reconcile(issues, items, refs, local.tasks)
  if (['list', 'issues'].includes(action)) {
    const ready = selectReady(tasks.filter((task) => task.trusted))
    return {
      next:
        local.selection.constrained || local.locks.length || local.tasks.some((t) => t.invalid)
          ? null
          : (ready[0]?.number ?? null),
      tasks: tasks.filter((t) => !t.closed || t.claimed || t.status !== 'Done'),
      execution: local.selection,
    }
  }
  const number = Number(raw)
  const task = tasks.find((t) => t.number === number)
  if (action === 'bind' && task?.unique && task.owner && task.status === 'Ready') {
    // Resume an interrupted binding only with its original private ticket.
    const planningKey = 'planning-' + task.planningId
    if (
      refs.get(planningKey)?.state !== 'held' ||
      !items.some((item) => item.nodeId === task.nodeId && item.planningId === task.planningId)
    )
      throw Error('Expected the original pending Planning ID')
    const secret = ticket(cwd, planningKey, handle ?? '')
    claims.assertOwner(planningKey, secret)
    register({ number, planningId: task.planningId }, { claims, secret })
    return { number, bound: true }
  }
  if (!task?.trusted) throw Error('Reconcile the issue, project, Planning ID and dependencies')
  const key = 'issue-' + number
  const setStatus = (status) =>
    project.set({ number, nodeId: task.nodeId, expectedStatus: task.status, status })
  if (action === 'start') {
    const branch = argument
    if (!branch || !/^[a-z]+\/[a-z0-9-]+$/.test(branch)) throw Error('Expected task branch')
    const id = checkStart(
      task,
      local,
      branch,
      git('ls-remote', '--heads', remote, 'refs/heads/' + branch) ||
        git('branch', '--list', branch) ||
        api(repo + '/pulls?state=open&head=klnap:' + branch).length,
    )
    const main = git('rev-parse', 'HEAD')
    const remoteMain = api(repo + '/branches/main').commit.sha
    if (
      local.worktrees[0].worktree !== cwd ||
      git('branch', '--show-current') !== 'main' ||
      git('status', '--porcelain') ||
      local.main !== remoteMain ||
      (main !== remoteMain &&
        !local.tasks.some((t) => t.status === 'main_pending' && t.base === main)) ||
      qualityRun('main', main, 'push')?.conclusion !== 'success'
    )
      throw Error('Start from verified primary main')
    if (
      existsSync(resolve(cwd, '../tbd-cms-worktrees', id)) ||
      existsSync(join(homedir(), 'aonida-work', id))
    )
      throw Error('Preserve existing worktree or evidence')
    const scope = reviewedScope(input())
    overview(cwd, undefined, undefined, undefined, {
      ...scope,
      branch,
      status: 'implementing',
      worktree: resolve(cwd, '../tbd-cms-worktrees', id),
    })
    if (!task.bound) {
      const planningKey = 'planning-' + task.planningId
      register(
        { number, planningId: task.planningId },
        { claims, secret: ticket(cwd, planningKey) },
      )
    }
    const token = ticket(cwd, key)
    claims.acquire(key, token)
    const freshRefs = readClaims()
    freshRefs.delete(key) // Only the just-acquired reservation is expected. Verify it below.
    const latest = reconcile(readIssues(), project.list(), freshRefs, overview(cwd).tasks).find(
      (t) => t.number === number,
    )
    if (!latest?.bound || latest.planningId !== task.planningId || !selectReady([latest]).length)
      throw Error('Task changed after reservation. Reconcile before continuing.')
    claims.assertOwner(key, token)
    setStatus('In Progress')
    return createWorktree(cwd, branch, id, main, task, scope, save)
  }
  if (!task.bound) throw Error('Missing Planning ID binding')
  if (action === 'recover') {
    const { reason, commentId } = input()
    const previousToken = handle && ticket(cwd, key, handle)
    const token = ticket(cwd, key)
    claims.recover(key, token, argument, reason, { previousToken, commentId })
    claims.assertOwner(key, token)
    return { number, recovered: true, local: task.local, prs: task.prs }
  }
  if (action === 'pr') {
    if (argument !== undefined && argument !== 'final') throw Error('Expected optional final flag')
    const branch = git('branch', '--show-current')
    const head = git('rev-parse', 'HEAD')
    const checkpoint = local.tasks.find((t) => t.issue === number && t.branch === branch)
    if (!checkpoint || git('status', '--porcelain') || !local.selection.canOpenPR)
      throw Error('Expected clean linked checkout and available PR capacity')
    claims.assertOwner(key, ticket(cwd, key, handle ?? ''))
    const pr = linkPR(task, { branch, head, final: argument === 'final', details: input })
    const update = save(cwd, checkpoint.id, checkpoint.version, {
      status: 'pr_pending',
      pr: pr.number,
      head,
      next: 'Verify linked PR and integration eligibility',
    })
    const review = task.prs.some(
      (other) => other.number !== pr.number && other.state === 'OPEN' && !other.draft,
    )
    setStatus(pr.draft && !review ? 'In Progress' : 'In Review')
    if (pr.base === 'main')
      execFileSync(process.execPath, ['tooling/maintainers/watch-quality.mjs', branch, head], {
        stdio: 'inherit',
      })
    return { pr: pr.number, version: update.version, head }
  }
  if (!['sync', 'block', 'unblock', 'finish', 'release'].includes(action))
    throw Error('Unknown GitHub action')
  if (task.completed && !verifiedIntegration(task))
    throw Error('Wait for successful PR and integrated main verification')
  const status = lifecycleUpdate(task, action)
  if (action === 'sync' && !task.claimed && task.status === 'Done' && !task.closed) {
    setStatus('Backlog')
    return { number, status: 'Backlog' }
  }
  const token = ticket(cwd, key, handle ?? '')
  claims.assertOwner(key, token)
  if (status !== task.status) setStatus(status)
  if (action === 'finish' || action === 'release') claims.release(key, token)
  return { number, status }
}
