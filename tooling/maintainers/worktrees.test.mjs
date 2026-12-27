import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { cleanup, overview, save } from './resume.mjs'
import { github } from './worktrees.mjs'

function fixture(ctx, mode = 'merge', branch = 'feat/test', sibling) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'cleanup Łódź '))
  ctx.onTestFinished(() => tmp.remove())
  const home = tmp.path
  const main = sibling ? join(home, 'code', 'aonida') : join(home, 'app')
  const tree = sibling ? join(home, 'code', sibling, 'test') : main + '-worktrees/test'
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
      { cwd, encoding: 'utf8', stdio: 'pipe' },
    ).trim()
  git(home, 'init', '-qb', 'main', main)
  git(main, 'remote', 'add', 'origin', 'https://github.com/klnap/tbd-cms.git')
  writeFileSync(join(main, '.gitignore'), '.env\ndist/\n')
  git(main, 'add', '.')
  git(main, 'commit', '-qm', 'base')
  git(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(main, 'worktree', 'add', '-qb', branch, tree)
  const evidence = join(home, 'aonida-test')
  mkdirSync(evidence)
  const { path } = save(tree, 'test', 0, {
    status: 'implementing',
    title: 'Test',
    scope: 'Test only',
    next: 'check',
    evidence,
  })
  const file = join(tree, 'file')
  writeFileSync(file, 'reviewed')
  git(tree, 'add', 'file')
  git(tree, 'commit', '-qm', 'change')
  const first = git(tree, 'rev-parse', 'HEAD')
  git(tree, 'commit', '--allow-empty', '-qm', 'review')
  const head = git(tree, 'rev-parse', 'HEAD')
  git(main, 'update-ref', 'refs/remotes/origin/' + branch, head)
  git(tree, 'branch', '--set-upstream-to', 'origin/' + branch)
  if (mode === 'merge') git(main, 'merge', '--no-ff', '-qm', 'merge', branch)
  else if (mode === 'squash') {
    git(main, 'merge', '--squash', branch)
    git(main, 'commit', '-qm', 'squashed')
  } else {
    git(main, 'cherry-pick', '-x', first)
    git(main, 'cherry-pick', '--allow-empty', '-x', head)
  }
  const integrated = git(main, 'rev-parse', 'HEAD')
  git(main, 'update-ref', 'refs/remotes/origin/main', integrated)
  save(tree, 'test', 1, { status: 'main_pending', pr: 7, head, main: integrated, integrated })
  const ci = { pr: 11, main: 12, conclusion: 'success' }
  const complete = () => save(tree, 'test', 2, { status: 'completed', ci })
  const pr = {
    number: 7,
    state: 'MERGED',
    mergedAt: 'now',
    baseRefName: 'main',
    headRefName: branch,
    headRefOid: head,
    mergeCommit: { oid: integrated },
  }
  const remote = {
    main: integrated,
    protected: new Set(),
    pr: () => pr,
    run: (databaseId) => ({
      databaseId,
      workflowName: 'Quality gates',
      status: 'completed',
      conclusion: 'success',
      updatedAt: '2026-01-01',
      ...(databaseId === 11
        ? { headBranch: branch, event: 'pull_request', headSha: head }
        : { headBranch: 'main', event: 'push', headSha: integrated }),
    }),
  }
  for (const [name, data] of Object.entries({
    merged: pr,
    'pr-ci': remote.run(11),
    'main-ci': remote.run(12),
  })) {
    writeFileSync(join(evidence, name + '.json'), JSON.stringify(data))
  }
  const check = (options = {}) =>
    cleanup(main, { apply: true, host: () => remote, home, ...options })
  const record = () => JSON.parse(readFileSync(path, 'utf8'))
  return {
    main,
    home,
    tree,
    git,
    check,
    record,
    complete,
    branch,
    head,
    integrated,
    path,
    file,
    remote,
    pr,
    evidence,
  }
}

test.for(['merge', 'squash', 'rebase'])(
  'verified %s preserves history and primary on retry',
  (mode, ctx) => {
    const { check, main, tree, head, integrated, record, complete, git, evidence } = fixture(
      ctx,
      mode,
    )
    expect(check()).toEqual([])
    complete()
    const before = record()
    expect(check({ apply: false })).toMatchObject([
      { status: 'eligible', worktree: true, branch: true },
    ])
    expect(record()).toEqual(before)
    expect(check()).toMatchObject([{ status: 'removed', worktree: true, branch: true }])
    expect(existsSync(tree)).toBe(false)
    expect(existsSync(evidence)).toBe(true)
    expect(git(main, 'branch', '--format=%(refname:short)')).toBe('main')
    if (mode !== 'merge') expect(git(main, 'rev-parse', 'refs/aonida/reviewed/test')).toBe(head)
    expect(overview(main)).toMatchObject({
      worktrees: [{ state: 'primary' }],
      tasks: [],
      cleanup: [],
    })
    expect(record()).toMatchObject({
      title: 'Test',
      head,
      integrated,
      pr: 7,
      ci: before.ci,
      completedAt: before.completedAt,
      cleanup: { status: 'removed' },
    })
    expect(check()).toEqual([])
  },
)

test('preserves local files, Git operations, locks, open handles and changed generated files', (ctx) => {
  const { check, tree, file, complete, git, main, path } = fixture(ctx)
  complete()
  const pending = () => {
    expect(check()).toMatchObject([{ status: 'pending' }])
    expect(existsSync(tree)).toBe(true)
  }
  const admin = git(tree, 'rev-parse', '--absolute-git-dir')
  for (const p of [
    join(tree, 'extra'),
    join(tree, '.env'),
    join(admin, 'MERGE_HEAD'),
    path + '.lock',
  ]) {
    writeFileSync(p, 'preserve')
    pending()
    expect(readFileSync(p, 'utf8')).toBe('preserve')
    unlinkSync(p)
  }
  git(main, 'worktree', 'lock', tree)
  pending()
  git(main, 'worktree', 'unlock', tree)
  const fd = openSync(file, 'r')
  try {
    pending()
  } finally {
    closeSync(fd)
  }
  mkdirSync(join(tree, 'dist'))
  const generated = join(tree, 'dist', 'build')
  writeFileSync(generated, 'generated')
  const [{ digest }] = check({ apply: false })
  expect(digest).toMatch(/^[a-f0-9]{64}$/)
  writeFileSync(generated, 'changed after review')
  expect(check({ outputs: { test: digest } })).toMatchObject([{ status: 'pending' }])
  unlinkSync(generated)
  writeFileSync(file, 'edited')
  pending()
  git(tree, 'add', 'file')
  pending()
  git(tree, 'commit', '-qm', 'unique')
  pending()
  expect(readFileSync(file, 'utf8')).toBe('edited')
}, 15000)

test('failed CI, incorrect review, protection, stacked branches and unfinished dependents defer cleanup', (ctx) => {
  const { check, tree, complete, git, main, remote, pr, head, record } = fixture(ctx)
  complete()
  const pending = () => {
    expect(check()).toMatchObject([{ status: 'pending' }])
    expect(existsSync(tree)).toBe(true)
  }
  const run = remote.run
  remote.run = (id) => ({ ...run(id), conclusion: id === 12 ? 'failure' : 'success' })
  pending()
  remote.run = run
  pr.state = 'CLOSED'
  pending()
  pr.state = 'MERGED'
  pr.headRefOid = remote.main
  pending()
  pr.headRefOid = head
  remote.protected.add('feat/test')
  pending()
  remote.protected.clear()
  git(main, 'branch', 'child', 'feat/test')
  git(main, 'branch', '--set-upstream-to', 'feat/test', 'child')
  pending()
  git(main, 'branch', '--unset-upstream', 'child')
  save(main, 'child', 0, {
    status: 'queued',
    scope: 'approved',
    title: 'Child',
    next: 'wait',
    dependencies: ['test'],
  })
  pending()
  expect(record().status).toBe('completed')
  expect(overview(main).cleanup).toMatchObject([{ id: 'test' }])
})

test('missing registered checkout is protected, interrupted removal resumes at the branch', (ctx) => {
  const { check, main, tree, git, complete } = fixture(ctx)
  complete()
  renameSync(tree, tree + '-moved')
  expect(check()).toMatchObject([{ status: 'pending' }])
  renameSync(tree + '-moved', tree)
  git(main, 'worktree', 'remove', tree)
  expect(check()).toMatchObject([{ status: 'removed', branch: true }])
  expect(check()).toEqual([])
})

test('finish from primary archives completion and removes only the reviewed installation', (ctx) => {
  const { home, main, tree, record, remote, pr } = fixture(ctx)
  const cli = join(import.meta.dirname, 'resume.mjs')
  const env = { ...process.env, HOME: home, PATH: home + ':' + process.env.PATH }
  const run = (args, patch) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], {
        cwd: main,
        env,
        encoding: 'utf8',
        input: JSON.stringify(patch),
      }),
    )
  writeFileSync(
    join(home, 'gh'),
    `#!/bin/sh
case "$*" in
  "pr list --state open "*) echo '[]' ;;
  "pr list --state merged "*) echo '${JSON.stringify([pr])}' ;;
  "api repos/klnap/aonida --jq .id") echo '1486042044' ;;
  "api "*) echo '${JSON.stringify({ name: 'main', protected: false, sha: remote.main })}' ;;
  "run list "*) echo '${JSON.stringify([remote.run(11), remote.run(12)])}' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  )
  mkdirSync(join(tree, 'dist'))
  writeFileSync(join(tree, 'dist', 'build'), 'generated')
  const { digest } = run(['--outputs', 'test'])
  expect(
    run(['--finish', 'test', '2'], {
      outputs: digest,
      ci: { pr: 11, main: 12, conclusion: 'success' },
    }),
  ).toMatchObject({
    status: 'completed',
    version: 4,
    cleanup: { status: 'removed', branch: true, worktree: true },
  })
  expect(record().cleanup.status).toBe('removed')
  expect(run(['--all'])).toMatchObject({
    cleanup: [],
    tasks: [],
    worktrees: [{ state: 'primary' }],
  })
})

test.for(['fix', 'refactor', 'perf', 'test', 'docs', 'chore'])(
  'verified %s checkout is managed under the matching task directory',
  (kind, ctx) => {
    const { complete, check } = fixture(ctx, 'merge', kind + '/test')
    complete()
    expect(check({ apply: false })).toMatchObject([{ status: 'eligible' }])
  },
)

test.for(['other/test', 'refactor/another-task', 'fix/nested/test'])(
  'cleanup preserves unrelated branch %s',
  (branch, ctx) => {
    const { complete, check, tree } = fixture(ctx, 'merge', branch)
    complete()
    expect(check()).toMatchObject([{ status: 'pending', reason: 'Unmanaged or retained' }])
    expect(existsSync(tree)).toBe(true)
  },
)

test('GitHub recovery protects branches across pages and rejects incomplete metadata', () => {
  const sha = 'a'.repeat(40)
  const rows = Array.from({ length: 101 }, (_, index) => ({
    name: index ? 'branch-' + index : 'main',
    protected: index === 100,
    sha,
  }))
  const snapshot = () =>
    github('/fixture', (_cwd, command, args) => {
      expect(command).toBe('gh')
      if (args[0] === 'api') {
        if (args[1] === 'repos/klnap/aonida') return '1486042044'
        expect(args).toContain('--paginate')
        expect(args).toContain('--jq')
        expect(args).not.toContain('--slurp')
        return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
      }
      if (args.includes('open'))
        return JSON.stringify([{ baseRefName: 'main', headRefName: 'feat/open' }])
      return '[]'
    })
  const remote = snapshot()
  expect(remote.main).toBe(sha)
  expect(remote.protected).toEqual(new Set(['main', 'branch-100', 'feat/open']))
  delete rows[100].protected
  expect(snapshot).toThrow(/branch metadata/)
})

test.for(['tbd-cms-worktrees', 'other-worktrees'])(
  'the Aonida checkout recognizes only the documented sibling directory (%s)',
  (sibling, ctx) => {
    const { complete, check, tree } = fixture(ctx, 'merge', 'feat/test', sibling)
    complete()
    const status = sibling === 'tbd-cms-worktrees' ? 'eligible' : 'pending'
    expect(check({ apply: false })).toMatchObject([{ status }])
    expect(existsSync(tree)).toBe(true)
  },
)

test('cleanup refuses a different repository using the same GitHub name', () => {
  expect(() => github('/fixture', () => '42')).toThrow(/repository identity/)
})
