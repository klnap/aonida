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
import { checkoutId, evaluate, github, outputs, isAonida } from './worktrees.mjs'
import { admit, integrating, pressure, select } from './task-selection.mjs'

// Only inspect a trusted checkout. Use validated identities and registered paths. Never execute note contents.
const gitAt =
  (cwd) =>
  (...args) =>
    execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 << 20,
    }).trimEnd()
function repository(git) {
  // Do not display origin URLs. They may contain credentials.
  const origin = git('remote').split('\n').includes('origin')
    ? git('remote', 'get-url', 'origin')
    : ''
  return /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin,
  )?.[1]
}
const sameRepository = (left, right) => left === right || (isAonida(left) && isAonida(right))

export function inspect(cwd) {
  const git = gitAt(cwd)
  // Resolve the directory only. Canonicalizing the leaf would hide a symlink from lstat.
  const path = join(git('rev-parse', '--absolute-git-dir'), 'aonida-resume.json')
  const head = git('rev-parse', 'HEAD')
  const branch = git('branch', '--show-current')
  const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all')
  const changes = statusCounts(status)
  const dirty = Boolean(changes.staged || changes.unstaged || changes.untracked)
  const main = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main')
  const state = {
    path,
    head,
    branch,
    dirty,
    ...changes,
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
  if (!identity || !sameRepository(identity, note.repository)) conflicts.push('repository')
  if (note.branch !== branch) conflicts.push('branch')
  if (note.head !== head) conflicts.push('head')
  if (note.base !== main) conflicts.push('base')
  if (dirty) conflicts.push('working tree')
  return { ...state, checkpoint: conflicts.length ? 'reconcile' : 'matched', conflicts }
}

function statusCounts(status) {
  const counts = { staged: 0, unstaged: 0, untracked: 0 }
  const records = status.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    const staged = record[0]
    const unstaged = record[1]
    if (staged === '?' && unstaged === '?') counts.untracked++
    else {
      if (staged !== ' ') counts.staged++
      if (unstaged !== ' ') counts.unstaged++
    }
    // Porcelain -z emits a second NUL-delimited path for renames and copies.
    if (staged === 'R' || staged === 'C' || unstaged === 'R' || unstaged === 'C') index++
  }
  return counts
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
    integrating: 'Reconcile reserved PR, merge result and exact main SHA',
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
  const stringList = (value) => Array.isArray(value) && value.every(text)
  const verification = (value) =>
    Array.isArray(value) &&
    value.every(
      (check) =>
        check &&
        text(check.name) &&
        sha(check.head) &&
        ['passed', 'failed', 'blocked'].includes(check.result) &&
        Number.isSafeInteger(check.at) &&
        check.at >= 0,
    )
  if (
    !n ||
    !validId(id) ||
    n.id !== id ||
    !actions.has(n.status) ||
    ![n.repository, n.title, n.scope, n.next].every(text) ||
    (!waiting(n.status) && ![n.branch, n.worktree, n.evidence].every(text)) ||
    (n.issue !== undefined &&
      (!Number.isSafeInteger(n.issue) ||
        n.issue < 1 ||
        !/^[A-Z][A-Z0-9]*-[0-9]{2,}$/.test(n.planningId))) ||
    (n.itemId !== undefined &&
      (n.issue === undefined || !text(n.itemId) || n.itemId.length > 128)) ||
    (n.parent !== undefined &&
      (n.issue === undefined ||
        !(n.parent === null || (Number.isSafeInteger(n.parent) && n.parent > 0)))) ||
    !Array.isArray(n.areas) ||
    !n.areas.every(text) ||
    (n.contracts !== undefined && !stringList(n.contracts)) ||
    (n.criteria !== undefined && !stringList(n.criteria)) ||
    (n.verification !== undefined && !verification(n.verification)) ||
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
      ['pr_pending', 'merge_ready', 'integrating', 'main_pending', 'completed'].includes(
        n.status,
      )) &&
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
function saveUnlocked(cwd, id, version, patch) {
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
      old?.issue &&
      ((patch.issue ?? old.issue) !== old.issue ||
        (patch.planningId ?? old.planningId) !== old.planningId)
    )
      throw Error('Preserve GitHub issue identity')
    for (const key of ['itemId', 'parent'])
      if (old && old[key] !== undefined && Object.hasOwn(patch, key) && patch[key] !== old[key])
        throw Error('Preserve GitHub project identity')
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
      (!sameRepository(old.repository, identity) ||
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
      cleanup: status === 'completed' ? { status: 'pending' } : undefined,
      checkout: unbound ? undefined : checkoutId(worktree),
      completedAt: status === 'completed' ? Date.now() : undefined,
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
    if (
      ['merge_ready', 'integrating', 'completed'].includes(note.status) &&
      (dirty || note.outstanding.length)
    )
      throw Error('Unresolved verification or dirty worktree')
    if (['main_pending', 'completed'].includes(note.status) && note.integrated !== main)
      throw Error('Reconcile integrated main')
    if (['merge_ready', 'integrating', 'main_pending', 'completed'].includes(note.status)) {
      // IDs are validated path components. Archived parent records survive worktree removal.
      for (const dep of note.dependencies) {
        const parent = validate(dep, readNote(join(dir, dep + '.json')))
        if (!sameRepository(parent.repository, identity) || parent.status !== 'completed')
          throw Error('Pending prerequisite')
      }
    }
    if (
      status === 'integrating' &&
      old?.status !== 'integrating' &&
      (old?.status !== 'merge_ready' ||
        old.head !== head ||
        old.pr !== note.pr ||
        old.main !== main ||
        note.base !== main)
    )
      throw Error('Reserve only the reviewed PR head on current main')
    if (
      !unbound &&
      status !== 'completed' &&
      (old?.status !== status || old.pr !== note.pr || patch.areas || patch.contracts)
    ) {
      const { notes, tasks } = records(dir, identity)
      notes.delete(id)
      admit(note, [...notes.values(), ...tasks])
    }
    const data = JSON.stringify(note, null, 2) + '\n'
    if (Buffer.byteLength(data) > 16384) throw Error('Oversized task')
    writeFileSync(fd, data)
    renameSync(lock, path)
    return {
      path,
      id,
      status: note.status,
      ...(note.issue ? { issue: note.issue } : {}),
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

export function save(cwd, id, version, patch) {
  const { dir } = storage(gitAt(cwd), true)
  return coordinated(dir, () => saveUnlocked(cwd, id, version, patch), true)
}

function inventory(cwd) {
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
        const { branch, head, dirty, staged, unstaged, untracked, checkpoint, conflicts } =
          inspect(worktree)
        return {
          worktree,
          branch,
          head,
          dirty,
          staged,
          unstaged,
          untracked,
          legacy: checkpoint,
          conflicts,
          locked: record.split('\0').some((field) => /^locked( |$)/.test(field)),
        }
      } catch {
        return { worktree, unavailable: true }
      }
    })
  const main = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main') || null
  return { worktrees, main, dir, ...records(dir, identity) }
}

function records(dir, identity) {
  const notes = new Map()
  const tasks = []
  const locks = []
  for (const name of dir ? readdirSync(dir) : []) {
    if (name.endsWith('.json.lock')) locks.push(name.slice(0, -10))
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    try {
      const note = validate(id, readNote(join(dir, name)))
      if (!sameRepository(note.repository, identity)) throw Error()
      notes.set(id, note)
    } catch {
      tasks.push({
        id,
        invalid: true,
        priority: 0,
        created: 0,
        action: 'Reconcile invalid task record',
      })
    }
  }
  return { notes, locks, tasks }
}

export function overview(cwd, capacity, constrained = pressure(cwd), prCapacity, candidate) {
  const { worktrees, notes, locks, tasks, main } = inventory(cwd)
  if (candidate) admit(candidate, [...notes.values(), ...tasks])
  const cleanup = []
  for (const n of notes.values()) {
    const row = worktrees.find((t) => t.worktree === n.worktree)
    if (n.status === 'completed' && n.cleanup?.status !== 'removed') {
      cleanup.push({
        id: n.id,
        version: n.version,
        pr: n.pr,
        reason:
          row?.dirty ||
          row?.locked ||
          row?.unavailable ||
          (row && (row.head !== n.head || row.branch !== n.branch))
            ? 'Reconcile checkout'
            : n.retain ||
                locks.length ||
                [...notes.values()].some(
                  (t) =>
                    !['completed', 'cancelled'].includes(t.status) && t.dependencies.includes(n.id),
                )
              ? 'Check retention, locks and dependencies'
              : 'Check integration and cleanup',
      })
    }
    if (row && n.cleanup?.status !== 'removed')
      row.state = n.status === 'completed' ? 'pending cleanup' : n.status
  }
  for (const [index, row] of worktrees.entries()) {
    if (!index) row.state = 'primary'
    else if (row.locked || !row.state || row.unavailable) row.state = 'protected'
  }
  const merging = [...notes.values()].some(integrating)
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
      : (pending.length || merging) && status === 'merge_ready'
        ? 'Wait for prerequisites and integrated CI'
        : actions.get(status)
    tasks.push({
      id,
      version,
      status,
      priority,
      level,
      pr,
      ...(n.issue ? { issue: n.issue, planningId: n.planningId } : {}),
      ...(n.itemId !== undefined ? { itemId: n.itemId } : {}),
      ...(n.parent !== undefined ? { parent: n.parent } : {}),
      areas: n.areas,
      contracts: n.contracts ?? [],
      criteriaCount: n.criteria?.length ?? 0,
      verificationCount: n.verification?.length ?? 0,
      verification: (n.verification ?? []).map(({ head, result, at }) => ({ head, result, at })),
      created: n.created,
      branch: live?.branch,
      head: n.head,
      base: n.base,
      pending,
      conflicts,
      action,
    })
  }
  tasks.sort((a, b) => b.priority - a.priority || a.created - b.created)
  const selection = select(tasks, capacity, constrained, prCapacity)
  // Never print private scope, commands, evidence paths or free-form notes.
  return {
    main,
    worktrees,
    locks,
    selection,
    cleanup,
    tasks: tasks.map(({ areas: _areas, contracts: _contracts, created: _created, ...row }) => row),
  }
}

// A short OS lock serializes slot reservations and cleanup across worktrees.
// It disappears on interruption. Per-task versions still fence updates.
function coordinated(dir, action, portable = false) {
  if (process.platform !== 'linux') {
    if (portable) return action()
    throw Error('Cleanup requires a Linux checkout')
  }
  const fd = openSync(dir, 'r')
  try {
    execFileSync('flock', ['-x', '-w', '3', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', fd],
    })
    return action()
  } finally {
    closeSync(fd)
  }
}

function archive(dir, n, result) {
  const path = join(dir, n.id + '.json')
  const lock = path + '.lock'
  const fd = openSync(lock, 'wx', 0o600)
  try {
    const current = validate(n.id, readNote(path))
    if (current.version !== n.version || current.status !== 'completed')
      throw Error('Changed checkpoint')
    const cleanup = { status: result.status, reason: result.reason }
    if (JSON.stringify(current.cleanup) === JSON.stringify(cleanup) && current.completedAt) {
      unlinkSync(lock)
      return
    }
    const data =
      JSON.stringify(
        {
          ...current,
          completedAt: n.completedAt ?? result.completedAt ?? lstatSync(path).mtimeMs,
          cleanup,
          version: n.version + 1,
        },
        null,
        2,
      ) + '\n'
    if (Buffer.byteLength(data) > 16384) throw Error('Oversized task')
    writeFileSync(fd, data)
    renameSync(lock, path)
  } catch (error) {
    unlinkSync(lock)
    throw error
  } finally {
    closeSync(fd)
  }
}

export function cleanup(cwd, { apply = false, only, outputs = {}, host = github, home } = {}) {
  const { dir } = storage(gitAt(cwd))
  if (!dir) return []
  function check() {
    const { worktrees, notes, locks, tasks } = inventory(cwd)
    const completed = [...notes.values()].filter(
      (n) =>
        n.status === 'completed' && n.cleanup?.status !== 'removed' && (!only || n.id === only),
    )
    if (!completed.length) return []
    if (
      locks.length ||
      tasks.length ||
      worktrees[0].unavailable ||
      completed.some((n) => !isAonida(n.repository))
    )
      return completed.map(({ id }) => ({
        id,
        status: 'pending',
        reason: 'Reconcile repository, locks or invalid notes',
      }))
    let remote
    try {
      remote = host(cwd)
    } catch {
      /* Leave every integration intact if offline. */
    }
    return completed.map((n) => {
      if (lstatSync(join(dir, n.id + '.json')).size > 16000)
        return { id: n.id, status: 'pending', reason: 'Reserve checkpoint space' }
      const result = remote
        ? evaluate({
            cwd,
            gitAt,
            n,
            worktrees,
            notes: [...notes.values()],
            remote,
            apply,
            reviewed: outputs[n.id],
            home,
          })
        : { id: n.id, status: 'pending', reason: 'GitHub evidence unavailable' }
      if (apply) {
        try {
          archive(dir, n, result)
        } catch {
          return { ...result, status: 'pending', reason: 'Reconcile cleanup checkpoint' }
        }
      }
      return result
    })
  }
  return apply ? coordinated(dir, check) : check()
}

function checkpoint(cwd, id, version, patch, finish) {
  const { dir } = storage(gitAt(cwd), true)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw Error('Expected task patch')
  const { outputs: reviewed, ...fields } = patch
  const result = coordinated(
    dir,
    () => {
      let target = cwd
      if (finish) {
        const { worktrees, notes } = inventory(cwd)
        const n = notes.get(id)
        const row = worktrees.slice(1).find((t) => t.worktree === n?.worktree)
        if (
          !row ||
          row.unavailable ||
          row.locked ||
          n.status !== 'main_pending' ||
          cwd !== worktrees[0].worktree
        )
          throw Error('Check task and primary checkout')
        if (
          fields.ci?.conclusion !== 'success' ||
          ![fields.ci.pr, fields.ci.main].every((run) => Number.isSafeInteger(run) && run > 0)
        )
          throw Error('Confirm both CI runs')
        target = row.worktree
        fields.status = 'completed'
      }
      return saveUnlocked(target, id, version, fields)
    },
    true,
  )
  if (result.status === 'completed') {
    try {
      result.cleanup = cleanup(cwd, { apply: true, only: id, outputs: { [id]: reviewed } })[0]
      result.version = readNote(result.path).version
    } catch {
      result.cleanup = { status: 'pending', reason: 'Retry cleanup from primary' }
    }
  }
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, id, version, ...extra] = process.argv.slice(2)
  const cwd = process.cwd()
  let result
  if (!command) result = inspect(cwd)
  else if (command === '--github') {
    const { githubWork } = await import('./github-work.mjs')
    try {
      result = githubWork(process.argv.slice(3), { overview, save })
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  } else if (command === '--all' && extra.length === 0) {
    const state = overview(
      cwd,
      id === undefined ? undefined : Number(id),
      pressure(cwd),
      version === undefined ? undefined : Number(version),
    )
    const { next: _next, ...selection } = state.selection
    result = { ...state, selection }
  } else if (command === '--outputs' && validId(id) && version === undefined) {
    const { worktrees, notes } = inventory(cwd)
    const n = notes.get(id)
    const row = worktrees.slice(1).find((t) => t.worktree === n?.worktree)
    if (!row || row.unavailable || row.locked || row.branch !== n.branch)
      throw Error('Check task checkout')
    result = { id, digest: outputs(row.worktree, gitAt(row.worktree)) }
  } else if (
    command === '--cleanup' &&
    version === undefined &&
    [undefined, '--dry-run', '--outputs'].includes(id)
  ) {
    result = cleanup(cwd, {
      apply: id !== '--dry-run',
      outputs: id === '--outputs' ? JSON.parse(readFileSync(0, 'utf8')) : {},
    })
  } else if (['--save', '--finish'].includes(command) && !extra.length) {
    let patch
    try {
      patch = JSON.parse(readFileSync(0, 'utf8'))
    } catch {
      throw Error('Expected JSON on stdin')
    }
    result = checkpoint(cwd, id, Number(version ?? 0), patch, command === '--finish')
    const event =
      command === '--finish'
        ? 'finish'
        : { implementing: 'sync', pr_pending: 'sync', blocked: 'block', main_pending: 'sync' }[
            patch.status
          ]
    if (result.issue && event) {
      // The offline checkpoint remains durable even if GitHub is unavailable.
      result.project = 'pending'
      if (process.env.AONIDA_TICKET) {
        try {
          const { githubWork } = await import('./github-work.mjs')
          result.project = githubWork([event, String(result.issue)], { overview, save }).status
        } catch {
          console.error(
            'Checkpoint saved. Reconcile GitHub before retrying the project transition.',
          )
          process.exitCode = 1
        }
      }
    }
  } else
    throw Error(
      'Usage: resume.mjs [--all [CAPACITY [PR_CAPACITY]] | --outputs ID | --cleanup [--dry-run|--outputs] | --save/--finish ID [VERSION] < patch.json]',
    )
  if (result !== undefined) console.log(JSON.stringify(result, null, 2))
}
