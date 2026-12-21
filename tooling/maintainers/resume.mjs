import { execFileSync } from 'node:child_process'
import {
  closeSync,
  openSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pressure, select } from './task-selection.mjs'

// Only inspect a trusted checkout. Never pass checkpoint values to Git or follow artifact paths.
const gitAt =
  (cwd) =>
  (...args) =>
    execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' }).trimEnd()
function repository(git) {
  // Do not display origin URLs. They may contain credentials.
  const origin = git('remote').split('\n').includes('origin')
    ? git('remote', 'get-url', 'origin')
    : ''
  return /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin,
  )?.[1]
}

export function inspect(cwd) {
  const git = gitAt(cwd)
  // Resolve the directory only. Canonicalizing the leaf would hide a symlink from lstat.
  const path = join(git('rev-parse', '--absolute-git-dir'), 'aonida-resume.json')
  const head = git('rev-parse', 'HEAD')
  const branch = git('branch', '--show-current')
  const dirty = Boolean(git('status', '--porcelain=v1', '--untracked-files=normal'))
  const main = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main')
  const state = {
    path,
    head,
    branch,
    dirty,
    main: main || null,
    localCommits: main ? git('rev-list', '--count', 'origin/main..HEAD') : null,
  }
  const note = readNote(path)
  if (note === undefined) return { ...state, checkpoint: 'missing' }
  if (
    !note ||
    !['repository', 'stage', 'branch', 'base', 'head', 'next'].every(
      (key) => typeof note[key] === 'string' && note[key].trim(),
    ) ||
    ![note.base, note.head].every((id) => /^[a-f0-9]{40}$/.test(id))
  )
    throw Error('Invalid resume fields')
  const identity = repository(git)
  const conflicts = []
  if (!identity || identity !== note.repository) conflicts.push('repository')
  if (note.branch !== branch) conflicts.push('branch')
  if (note.head !== head) conflicts.push('head')
  if (note.base !== main) conflicts.push('base')
  if (dirty) conflicts.push('working tree')
  return { ...state, checkpoint: conflicts.length ? 'reconcile' : 'matched', conflicts }
}

function readNote(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384)
    throw Error('Unsafe or oversized resume file')
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('Unreadable resume file')
  }
}

const actions = new Map(
  Object.entries({
    queued: 'Check readiness and scope',
    ready: 'Start approved work in an isolated checkout',
    implementing: 'Continue approved implementation',
    verifying: 'Check process, inputs and exit status',
    pr_pending: 'Check PR head, base and CI',
    merge_ready: 'Recheck prerequisites, reviews, CI and integration order',
    main_pending: 'Verify integrated tree and main CI before another merge',
    blocked: 'Investigate blocker',
    completed: 'Confirm cleanup',
    deferred: 'Await authorization',
    cancelled: 'Keep history',
  }),
)
const waiting = (status) => ['queued', 'ready', 'deferred', 'cancelled'].includes(status)
const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(id)
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
const text = (value) => typeof value === 'string' && Boolean(value.trim())
function validate(id, n) {
  if (
    !n ||
    !validId(id) ||
    n.id !== id ||
    !actions.has(n.status) ||
    ![n.repository, n.title, n.scope, n.next].every(text) ||
    (!waiting(n.status) && ![n.branch, n.worktree, n.evidence].every(text)) ||
    !Array.isArray(n.areas) ||
    !n.areas.every(text) ||
    !Number.isSafeInteger(n.created) ||
    ![n.base, n.head, n.main].every(sha) ||
    ![1, 2, 3].includes(n.level) ||
    !Number.isSafeInteger(n.version) ||
    n.version < 1 ||
    !Number.isSafeInteger(n.priority) ||
    typeof n.dirty !== 'boolean' ||
    !Array.isArray(n.dependencies) ||
    !n.dependencies.every((d) => validId(d) && d !== id) ||
    !Array.isArray(n.outstanding) ||
    !n.outstanding.every(text) ||
    ((n.pr !== undefined ||
      ['pr_pending', 'merge_ready', 'main_pending', 'completed'].includes(n.status)) &&
      (!Number.isSafeInteger(n.pr) || n.pr < 1)) ||
    ((n.integrated !== undefined || ['main_pending', 'completed'].includes(n.status)) &&
      !sha(n.integrated))
  )
    throw Error('Invalid task fields')
  return n
}

function storage(git, create = false) {
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const dir = join(common, 'aonida-tasks')
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat && (!stat.isDirectory() || stat.mode & 0o077)) throw Error('Unsafe task directory')
  return { common, dir: stat ? dir : null }
}

// A separate lock and generation per task. Never replace another writer's lock.
export function save(cwd, id, version, patch) {
  if (!validId(id) || !patch || typeof patch !== 'object' || Array.isArray(patch))
    throw Error('Expected task ID and patch')
  const git = gitAt(cwd)
  const { dir } = storage(git, true)
  const path = join(dir, id + '.json')
  const lock = path + '.lock'
  const fd = openSync(lock, 'wx', 0o600)
  try {
    const old = readNote(path)
    if (old !== undefined) validate(id, old)
    if ((old?.version ?? 0) !== version) throw Error('Stale task version')
    const status = patch.status ?? old?.status
    const unbound = waiting(status)
    if (
      old &&
      (['completed', 'cancelled'].includes(old.status) || (unbound && !waiting(old.status)))
    )
      throw Error('Preserve active or archived task')
    const { head, branch, main, dirty } = inspect(cwd)
    const worktree = git('rev-parse', '--show-toplevel')
    const identity = repository(git)
    if (
      old &&
      (old.repository !== identity ||
        ((old.worktree !== worktree || old.branch !== branch) && !waiting(old.status)))
    )
      throw Error('Different repository or worktree')
    const inputs = unbound ? {} : { head, main }
    for (const [key, current] of Object.entries(inputs)) {
      if ((patch[key] ?? old?.[key] ?? current) !== current)
        throw Error('Reconcile changed ' + key + ' explicitly')
    }
    const note = validate(id, {
      base: unbound ? main : head,
      areas: [],
      priority: 1,
      level: 1,
      dependencies: [],
      outstanding: [],
      ...old,
      ...patch,
      id,
      created: old?.created ?? Date.now(),
      version: version + 1,
      repository: identity,
      worktree: unbound ? null : worktree,
      branch: unbound ? null : branch,
      head: unbound ? (patch.base ?? old?.base ?? main) : head,
      main: unbound ? (patch.main ?? old?.main ?? main) : main,
      dirty: !unbound && dirty,
    })
    if (unbound && (note.pr || note.integrated)) throw Error('Unexpected queued PR')
    if (['merge_ready', 'completed'].includes(note.status) && (dirty || note.outstanding.length))
      throw Error('Unresolved verification or dirty worktree')
    if (['main_pending', 'completed'].includes(note.status) && note.integrated !== main)
      throw Error('Reconcile integrated main')
    if (['merge_ready', 'main_pending', 'completed'].includes(note.status)) {
      // IDs are validated path components. Archived parent records survive worktree removal.
      for (const dep of note.dependencies) {
        const parent = validate(dep, readNote(join(dir, dep + '.json')))
        if (parent.repository !== identity || parent.status !== 'completed')
          throw Error('Pending prerequisite')
      }
    }
    const data = JSON.stringify(note, null, 2) + '\n'
    if (Buffer.byteLength(data) > 16384) throw Error('Oversized task')
    writeFileSync(fd, data)
    renameSync(lock, path)
    return {
      path,
      id,
      status: note.status,
      version: note.version,
      head: note.head,
      main: note.main,
      dirty: note.dirty,
    }
  } catch (error) {
    unlinkSync(lock)
    throw error
  } finally {
    closeSync(fd)
  }
}

export function overview(cwd, capacity, constrained = pressure(cwd)) {
  const git = gitAt(cwd)
  const { common, dir } = storage(git)
  const identity = repository(git)
  // Only visit real checkouts registered by Git, never paths from the notes.
  const worktrees = git('worktree', 'list', '--porcelain', '-z')
    .split('\0\0')
    .filter(Boolean)
    .map((record) => {
      const worktree = record.split('\0')[0].slice('worktree '.length)
      try {
        const local = gitAt(worktree)
        if (
          !lstatSync(join(worktree, '.git'), { throwIfNoEntry: false }) ||
          local('rev-parse', '--path-format=absolute', '--git-common-dir') !== common ||
          local('rev-parse', '--show-toplevel') !== worktree
        )
          throw Error()
        const { branch, head, dirty, checkpoint, conflicts } = inspect(worktree)
        return { worktree, branch, head, dirty, legacy: checkpoint, conflicts }
      } catch {
        return { worktree, unavailable: true }
      }
    })
  const main = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main') || null
  const notes = new Map()
  const tasks = []
  const locks = []
  for (const name of dir ? readdirSync(dir) : []) {
    if (name.endsWith('.json.lock')) locks.push(name.slice(0, -10))
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    try {
      const note = validate(id, readNote(join(dir, name)))
      if (note.repository !== identity) throw Error()
      notes.set(id, note)
    } catch {
      tasks.push({ id, priority: 0, created: 0, action: 'Reconcile invalid task record' })
    }
  }
  const integrating = [...notes.values()].some((n) => n.status === 'main_pending')
  for (const [id, n] of notes) {
    if (['completed', 'cancelled'].includes(n.status)) continue
    const live = worktrees.find((t) => t.worktree === n.worktree)
    const conflicts = []
    if (!waiting(n.status)) {
      if (!live || live.unavailable) conflicts.push('unavailable')
      else {
        if (live.branch !== n.branch) conflicts.push('branch')
        if (live.head !== n.head) conflicts.push('head')
        if (live.dirty || n.dirty) conflicts.push('working tree')
      }
    }
    if (locks.includes(id)) conflicts.push('writer lock')
    if (n.main !== main) conflicts.push('main')
    const pending = n.dependencies.filter((dep) => notes.get(dep)?.status !== 'completed')
    const { version, status, priority, level, pr } = n
    const action = conflicts.length
      ? 'Reconcile Git state before reusing evidence'
      : (pending.length || integrating) && status === 'merge_ready'
        ? 'Wait for prerequisites and integrated CI'
        : actions.get(status)
    tasks.push({
      id,
      version,
      status,
      priority,
      level,
      pr,
      areas: n.areas,
      created: n.created,
      branch: live?.branch,
      base: n.base,
      pending,
      conflicts,
      action,
    })
  }
  tasks.sort((a, b) => b.priority - a.priority || a.created - b.created)
  const selection = select(tasks, capacity, constrained)
  // Never print private scope, commands, evidence paths or free-form notes.
  return {
    main,
    worktrees,
    locks,
    selection,
    tasks: tasks.map(({ areas: _areas, created: _created, ...row }) => row),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, id, version, ...extra] = process.argv.slice(2)
  const cwd = process.cwd()
  let result
  if (!command) result = inspect(cwd)
  else if (command === '--all' && version === undefined) result = overview(cwd, Number(id ?? 2))
  else if (command === '--save' && !extra.length) {
    let patch
    try {
      patch = JSON.parse(readFileSync(0, 'utf8'))
    } catch {
      throw Error('Expected JSON on stdin')
    }
    result = save(cwd, id, Number(version ?? 0), patch)
  } else throw Error('Usage: resume.mjs [--all [CAPACITY] | --save ID [VERSION] < patch.json]')
  console.log(JSON.stringify(result, null, 2))
}
