import { execFile, execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vite-plus/test'
import { inspect, overview, save } from './resume.mjs'

const git = (cwd, ...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim()
function fixture({ onTestFinished }) {
  const root = mkdtempSync(join(tmpdir(), 'tasks Łódź '))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const main = join(root, 'main')
  git(root, 'init', '-q', '-b', 'main', main)
  git(main, 'remote', 'add', 'origin', 'https://github.com/example/project.git')
  git(main, 'commit', '--allow-empty', '-qm', 'base')
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  const add = (name, from = 'main') => {
    const cwd = join(root, name)
    git(main, 'worktree', 'add', '-qb', name, cwd, from)
    return cwd
  }
  const task = (id) => overview(main).tasks.find((t) => t.id === id)
  return { main, add, task, root }
}
const start = {
  title: 'Review',
  scope: 'Private sentinel',
  level: 2,
  status: 'implementing',
  next: 'never execute',
  evidence: '/do/not/follow',
}
test('two linked tasks isolate notes, untracked and staged edits, and stale writers', (ctx) => {
  const { main, add, task } = fixture(ctx)
  const a = add('a'),
    b = add('b')
  const legacy = inspect(main).path
  writeFileSync(
    legacy,
    JSON.stringify({
      repository: 'example/project',
      stage: 'older',
      branch: 'main',
      base: git(main, 'rev-parse', 'HEAD'),
      head: git(main, 'rev-parse', 'HEAD'),
      next: 'legacy',
    }),
  )
  expect(inspect(a).checkpoint).toBe('missing')
  const first = save(a, 'a', 0, start)
  const second = save(b, 'b', 0, { ...start, status: 'verifying', outstanding: ['tests'] })
  expect(first.path).not.toBe(second.path)
  expect(statSync(first.path).mode & 0o777).toBe(0o600)
  expect(inspect(main).checkpoint).toBe('matched')
  expect(overview(b).worktrees).toHaveLength(3)
  expect(JSON.stringify(overview(main))).not.toMatch(/sentinel|never execute|do.not.follow/)
  save(a, 'a', 1, { status: 'pr_pending', pr: 7 })
  expect(() => save(a, 'a', 1, { status: 'blocked' })).toThrow(/version/)
  expect(() => save(b, 'a', 2, { status: 'blocked' })).toThrow(/worktree/)
  expect(task('a')).toMatchObject({ version: 2, status: 'pr_pending', pr: 7, conflicts: [] })
  const scratch = join(b, 'dirty')
  writeFileSync(scratch, 'keep')
  expect(task('b').conflicts).toContain('working tree')
  git(b, 'add', 'dirty')
  expect(task('b').conflicts).toContain('working tree')
  git(b, 'commit', '-qm', 'change inputs')
  expect(task('b').conflicts).toContain('head')
  expect(() => save(b, 'b', 1, { status: 'pr_pending', pr: 8 })).toThrow(/head/)
  expect(readFileSync(scratch, 'utf8')).toBe('keep')
  expect(task('a').conflicts).toEqual([])
})

test('stacked task remains pending through parent failure, integration, and base reconciliation', (ctx) => {
  const { main, add, task } = fixture(ctx)
  const a = add('a')
  git(a, 'commit', '--allow-empty', '-qm', 'parent')
  const b = add('b', 'a')
  save(a, 'parent', 0, { ...start, status: 'pr_pending', pr: 1 })
  save(b, 'child', 0, { ...start, dependencies: ['parent'], status: 'pr_pending', pr: 2 })
  expect(task('child').pending).toEqual(['parent'])
  expect(() => save(b, 'child', 1, { status: 'merge_ready' })).toThrow(/Pending prerequisite/)
  save(a, 'parent', 1, { status: 'blocked', outstanding: ['failed tests'] })
  expect(task('parent').action).toMatch(/block/)
  expect(task('child').pending).toEqual(['parent'])
  git(main, 'merge', '--no-ff', '-qm', 'merge parent', 'a')
  const merged = git(main, 'rev-parse', 'HEAD')
  git(main, 'update-ref', 'refs/remotes/origin/main', merged)
  save(a, 'parent', 2, { status: 'main_pending', main: merged, integrated: merged })
  expect(task('child').pending).toEqual(['parent'])
  expect(task('child').conflicts).toContain('main')
  save(a, 'parent', 3, { status: 'completed', outstanding: [] })
  git(main, 'worktree', 'remove', a)
  expect(task('child').pending).toEqual([])
  expect(task('child').action).toMatch(/Reconcile/)
  git(b, 'merge', '--ff-only', 'main')
  save(b, 'child', 1, { status: 'verifying', base: merged, head: merged, main: merged })
  expect(task('child')).toMatchObject({ conflicts: [], pending: [], version: 2 })
})

test('missing, replaced and detached checkouts never inherit a clean result', (ctx) => {
  const { main, add, task, root } = fixture(ctx)
  const a = add('a'),
    b = add('b')
  save(a, 'a', 0, start)
  save(b, 'b', 0, start)
  git(b, 'switch', '--detach', '-q')
  expect(task('b').conflicts).toContain('branch')
  renameSync(a, join(root, 'moved'))
  expect(task('a').conflicts).toContain('unavailable')
  git(root, 'init', '-q', '-b', 'main', a)
  expect(task('a').conflicts).toContain('unavailable')
  expect(overview(main).tasks).toHaveLength(2)
})

test('unsafe input, malformed notes and interrupted writes do not replace other evidence', (ctx) => {
  const { main, root, task } = fixture(ctx)
  for (const id of ['../oops', 'a/b', '', 'UPPER']) expect(() => save(main, id, 0, start)).toThrow()
  for (const patch of [
    { level: 4 },
    { dependencies: ['a'] },
    { status: 'done' },
    { status: 'pr_pending' },
    { next: 'x'.repeat(17000) },
  ])
    expect(() => save(main, 'a', 0, { ...start, ...patch })).toThrow()
  const { path } = save(main, 'a', 0, start)
  const raw = readFileSync(path, 'utf8')
  writeFileSync(path + '.lock', 'other writer')
  expect(() => save(main, 'a', 1, { status: 'blocked' })).toThrow()
  expect(readFileSync(path + '.lock', 'utf8')).toBe('other writer')
  expect(readFileSync(path, 'utf8')).toBe(raw)
  rmSync(path + '.lock')
  writeFileSync(path, '{')
  expect(task('a').action).toMatch(/Reconcile/)
  expect(() => save(main, 'a', 1, { status: 'blocked' })).toThrow()
  rmSync(path)
  const sentinel = join(root, 'keep')
  writeFileSync(sentinel, raw)
  symlinkSync(sentinel, path)
  expect(() => save(main, 'a', 1, { status: 'blocked' })).toThrow()
  expect(readFileSync(sentinel, 'utf8')).toBe(raw)
  expect(existsSync(path + '.lock')).toBe(false)
})

test('queued tasks bind to a branch and reject premature completion with dirty or unresolved inputs', (ctx) => {
  const { main, add, task } = fixture(ctx)
  save(main, 'next', 0, { ...start, status: 'queued', dependencies: ['missing'] })
  const b = add('next')
  save(b, 'next', 1, { status: 'ready' })
  save(b, 'next', 2, { status: 'implementing' })
  const done = { status: 'completed', pr: 9, integrated: git(b, 'rev-parse', 'HEAD') }
  expect(() => save(b, 'next', 3, { ...done, integrated: '0'.repeat(40) })).toThrow(/integrated/)
  expect(() => save(b, 'next', 3, { ...done, outstanding: ['failed CI'] })).toThrow(/Unresolved/)
  writeFileSync(join(b, 'unfinished'), 'keep')
  expect(() => save(b, 'next', 3, done)).toThrow(/dirty/)
  expect(() => git(main, 'worktree', 'remove', b)).toThrow()
  expect(task('next')).toMatchObject({
    branch: 'next',
    version: 3,
    pending: ['missing'],
    conflicts: ['working tree'],
  })
  expect(readFileSync(join(b, 'unfinished'), 'utf8')).toBe('keep')
})

test('two sessions racing on one version can commit exactly one update', async (ctx) => {
  const { main, task } = fixture(ctx)
  save(main, 'queue', 0, { ...start, status: 'queued' })
  const update = (priority) =>
    new Promise((resolve) => {
      const cli = execFile(
        process.execPath,
        [join(import.meta.dirname, 'resume.mjs'), '--save', 'queue', '1'],
        { cwd: main },
        (error, stdout, stderr) => {
          resolve(error ? stderr : JSON.parse(stdout))
        },
      )
      cli.stdin.end(JSON.stringify({ priority }))
    })
  const results = await Promise.all([update(3), update(5)])
  expect(results.filter((r) => r.version === 2)).toHaveLength(1)
  expect(results.find((r) => typeof r === 'string')).toMatch(/EEXIST|Stale task version/)
  expect([3, 5]).toContain(task('queue').priority)
})

test('queued tasks preserve insertion order, priority and dependencies across pause and cancellation', (ctx) => {
  const { main, add } = fixture(ctx)
  const next = () => overview(main, 2, false).selection.next
  for (const id of ['older', 'later', 'another'])
    save(main, id, 0, { title: id, scope: 'approved', next: 'check', status: 'queued' })
  expect(next()).toBe('older')
  save(main, 'later', 1, { priority: 5, status: 'ready' })
  expect(next()).toBe('later')
  save(main, 'later', 2, { dependencies: ['older'] })
  expect(next()).toBe('older')
  save(main, 'older', 1, { status: 'deferred' })
  expect(next()).toBe('another')
  save(main, 'older', 2, { status: 'ready' })
  expect(next()).toBe('older')
  save(main, 'another', 1, { status: 'cancelled' })
  expect(overview(main).tasks.map((t) => t.id)).toEqual(['later', 'older'])
  const a = add('a')
  save(a, 'older', 3, { status: 'implementing', evidence: 'private' })
  expect(() => save(a, 'older', 4, { status: 'cancelled' })).toThrow(/Preserve/)
  expect(() => save(main, 'another', 2, { status: 'ready' })).toThrow(/Preserve/)
  expect(next()).toBeNull()
})

test('admission reserves isolated work, heavy verification and one integration through main CI', (ctx) => {
  const { main, add, task } = fixture(ctx)
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => add(name))
  const head = git(a, 'rev-parse', 'HEAD')
  save(a, 'a', 0, {
    ...start,
    contracts: ['packages/aonida/src/model'],
    criteria: ['preserve public behavior'],
  })
  expect(() => save(a, 'other', 0, start)).toThrow(/separate worktree/)
  expect(() => save(b, 'b', 0, { ...start, areas: ['packages/aonida'] })).toThrow(/Overlapping/)
  save(b, 'b', 0, start)
  save(c, 'c', 0, start)
  save(d, 'd', 0, start)
  expect(overview(main).selection.implementing).toBe(4)
  save(a, 'a', 1, {
    status: 'verifying',
    verification: [{ name: 'model tests', head, result: 'passed', at: 1 }],
  })
  expect(overview(main).selection.verifying).toBe(1)
  expect(task('a')).toMatchObject({
    criteriaCount: 1,
    verificationCount: 1,
    verification: [{ head, result: 'passed', at: 1 }],
  })
  expect(JSON.stringify(overview(main))).not.toMatch(
    /preserve public behavior|packages\/aonida|model tests|private\/evidence/,
  )
  expect(() => save(a, 'a', 2, { status: 'integrating', pr: 1 })).toThrow(/reviewed/)
  save(a, 'a', 2, { status: 'merge_ready', pr: 1 })
  save(b, 'b', 1, { status: 'merge_ready', pr: 2 })
  expect(() => save(a, 'a', 3, { status: 'integrating', pr: 9 })).toThrow(/reviewed/)
  save(a, 'a', 3, { status: 'integrating' })
  expect(overview(main).selection.integrating).toBe(true)
  expect(() => save(b, 'b', 2, { status: 'integrating' })).toThrow(/integration is active/)
  save(a, 'a', 4, { status: 'main_pending', integrated: head })
  expect(() => save(b, 'b', 2, { status: 'integrating' })).toThrow(/integration is active/)
  save(a, 'a', 5, { status: 'completed' })
  save(b, 'b', 2, { status: 'integrating' })
})

test('an invalid task requires reconciliation before another task can reserve capacity', (ctx) => {
  const { main, add } = fixture(ctx)
  const { path } = save(main, 'corrupt', 0, { ...start, status: 'queued' })
  writeFileSync(path, 'invalid')
  save(main, 'waiting', 0, { ...start, status: 'queued' })
  expect(overview(main, 2, false).selection.next).toBeNull()
  expect(() =>
    save(add('waiting'), 'waiting', 1, { status: 'implementing', evidence: '/private' }),
  ).toThrow(/invalid task/)
})

test('GitHub task identity survives local recovery without a second backlog', (ctx) => {
  const { add, task } = fixture(ctx)
  const cwd = add('planned')
  const identity = {
    issue: 42,
    planningId: 'DX-01',
    itemId: 'PVTI_private-independent-id',
    parent: null,
  }
  save(cwd, 'planned', 0, { ...start, ...identity })
  expect(task('planned')).toMatchObject(identity)
  expect(() => save(cwd, 'planned', 1, { issue: 43 })).toThrow('Preserve GitHub issue identity')
  expect(() => save(cwd, 'planned', 1, { planningId: 'DX-02' })).toThrow(
    'Preserve GitHub issue identity',
  )
  expect(() => save(cwd, 'planned', 1, { itemId: 'PVTI_replacement' })).toThrow(
    'Preserve GitHub project identity',
  )
  expect(() => save(cwd, 'planned', 1, { parent: 41 })).toThrow('Preserve GitHub project identity')
  expect(save(cwd, 'planned', 1, { status: 'pr_pending', pr: 100 })).toMatchObject({
    issue: 42,
    version: 2,
  })
})

test('resume counts private Git changes and omits the offline queue suggestion only from CLI output', (ctx) => {
  const { main } = fixture(ctx)
  const modified = join(main, 'modified private name.txt')
  writeFileSync(modified, 'initial')
  git(main, 'add', '--', modified)
  git(main, 'commit', '-qm', 'tracked fixture')
  const staged = join(main, 'staged private name.txt')
  writeFileSync(staged, 'staged')
  git(main, 'add', '--', staged)

  writeFileSync(modified, 'changed')

  writeFileSync(join(main, 'untracked private name.txt'), 'untracked')
  save(main, 'queue', 0, {
    title: 'Queue item',
    scope: 'approved',
    next: 'check',
    status: 'queued',
  })

  const state = overview(main, 2, false)
  expect(state.worktrees[0]).toMatchObject({ staged: 1, unstaged: 1, untracked: 1 })
  expect(state.selection.next).toBe('queue')
  expect(JSON.stringify(state)).not.toMatch(
    /staged private name|modified private name|untracked private name/,
  )

  const cli = JSON.parse(
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./resume.mjs', import.meta.url)), '--all'],
      {
        cwd: main,
        encoding: 'utf8',
      },
    ),
  )
  expect(cli.selection).not.toHaveProperty('next')
  expect(cli.worktrees[0]).toMatchObject({ staged: 1, unstaged: 1, untracked: 1 })
  expect(JSON.stringify(cli)).not.toMatch(
    /staged private name|modified private name|untracked private name/,
  )
})

test('GitHub project fields are optional but only valid on bound checkpoints', (ctx) => {
  const { main } = fixture(ctx)
  expect(() => save(main, 'bad-item', 0, { ...start, itemId: 'PVTI_orphan' })).toThrow(
    'Invalid task fields',
  )
  expect(() =>
    save(main, 'bad-parent', 0, {
      ...start,
      issue: 43,
      planningId: 'DX-43',
      parent: '42',
    }),
  ).toThrow('Invalid task fields')
  expect(() =>
    save(main, 'bad-item', 0, {
      ...start,
      issue: 43,
      planningId: 'DX-43',
      itemId: ' '.repeat(129),
    }),
  ).toThrow('Invalid task fields')
})

test('preflight rejects overlapping ownership before a remote claim', (ctx) => {
  const { main, add } = fixture(ctx)
  save(add('one'), 'one', 0, { ...start, areas: ['packages/example'], contracts: ['Config'] })
  const check = (areas, contracts) =>
    overview(main, undefined, false, undefined, {
      status: 'implementing',
      branch: 'feat/two',
      worktree: 'two',
      areas,
      contracts,
    })
  expect(() => check(['packages/example/src'], [])).toThrow('Overlapping')
  expect(() => check(['other'], ['config'])).toThrow('Overlapping')
  expect(() => check(['other'], [])).not.toThrow()
})
