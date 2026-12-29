import { execFileSync, spawn } from 'node:child_process'
import { localOwner } from './github-ticket.mjs'
import { chmodSync, mkdtempDisposableSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { createClaims, recoveryApproved } from './github-claim.mjs'

function fixture(ctx) {
  const temporary = mkdtempDisposableSync(join(tmpdir(), 'aonida-claim-'))
  ctx.onTestFinished(() => temporary.remove())
  const root = temporary.path
  const remote = join(root, 'remote.git')
  git(root, ['init', '--bare', '--quiet', remote])
  const client = (name) => {
    const cwd = join(root, name)
    mkdirSync(cwd)
    git(root, ['init', '--quiet', cwd])
    git(cwd, ['config', 'user.name', 'Local Account Name'])
    git(cwd, ['config', 'user.email', '12345+test-user@users.noreply.github.com'])
    return { cwd, claims: createClaims({ cwd, remote }) }
  }
  return { root, remote, client }
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
}

function work({ cwd, claims }, action = 'start', pid = process.pid) {
  const key = 'issue-150'
  return claims.work(key, action, (hash) => localOwner(cwd, key, hash, action, pid))
}

test('simultaneous worktrees have one winner and publish no local credentials', async (ctx) => {
  const { remote, client } = fixture(ctx)
  const { cwd } = client('worker')
  const source = `import { createClaims } from ${JSON.stringify(new URL('./github-claim.mjs', import.meta.url).href)}
    import { localOwner } from ${JSON.stringify(new URL('./github-ticket.mjs', import.meta.url).href)}
    const key = 'issue-150'
    createClaims({cwd: process.cwd(), remote: process.argv[1]}).work(key, 'start',
      hash => localOwner(process.cwd(), key, hash, 'start', process.ppid))`
  const contender = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', source, remote], {
        cwd,
        stdio: 'ignore',
      })
      child.once('exit', (code) => resolve(code === 0))
    })
  expect((await Promise.all([contender(), contender()])).filter(Boolean)).toHaveLength(1)
  const ref = 'refs/heads/coordination/issue-150'
  const state = JSON.parse(git(remote, ['show', ref + ':claim.json']))
  expect(state).toEqual({
    version: 1,
    state: 'held',
    ownerHash: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
  expect(git(remote, ['show', '-s', '--format=%ae', ref])).toBe(
    '12345+test-user@users.noreply.github.com',
  )
})

test('resumes a stopped local worker and fences other workers and checkouts', (ctx) => {
  const { client } = fixture(ctx)
  const first = client('first')
  const second = client('second')
  const stopped = Number(execFileSync(process.execPath, ['-p', 'process.pid']))
  const original = work(first, 'start', stopped)
  expect(() => work(second)).toThrow('No matching')
  const resumed = work(first)
  expect(git(first.cwd, ['rev-parse', resumed + '^'])).toBe(original)
  expect(() => work(first)).toThrow('worker holds')
  expect(() => work(first, 'handoff')).toThrow('worker holds')
  expect(() => work(first, 'release', stopped)).toThrow('worker holds')
  expect(() => work(second, 'release')).toThrow('No matching')
  work(first, 'release')
  work(second)
})

test('legacy ownership needs a confirmed handoff and unsafe files fail closed', (ctx) => {
  const { client } = fixture(ctx)
  const first = client('first')
  const key = 'issue-150'
  const token = 'a'.repeat(64)
  first.claims.work(key, 'start', () => token)
  const dir = join(first.cwd, '.git', 'aonida-tickets')
  mkdirSync(dir, { mode: 0o700 })
  const file = join(dir, 'b'.repeat(32))
  writeFileSync(file, JSON.stringify({ key, token }), { mode: 0o600 })
  expect(() => work(first)).toThrow('No matching')
  work(first, 'handoff')
  work(first, 'release')
  work(first)
  chmodSync(dir, 0o755)
  expect(() => work(first)).toThrow('Unsafe')
})

test('rejects invalid keys, private identities and disconnected remotes', (ctx) => {
  const { root, remote, client } = fixture(ctx)
  const first = client('worker')
  expect(() => first.claims.work('planning-DX-01', 'start')).toThrow('Invalid coordination key')
  git(first.cwd, ['config', 'user.email', 'personal@example.invalid'])
  expect(() => work(first)).toThrow('GitHub noreply')
  renameSync(remote, join(root, 'offline.git'))
  expect(() => work(first)).toThrow('Git coordination operation failed')
})

test('lost tickets require explicit owner approval for this issue and exact claim revision', () => {
  const oid = 'a'.repeat(40)
  const comment = {
    user: { login: 'klnap' },
    issue_url: 'https://api.github.com/repos/klnap/aonida/issues/42',
    body: 'Approve reservation recovery at ' + oid,
  }
  const check = (patch) =>
    recoveryApproved('issue-42', oid, 7, (path) => {
      expect(path).toBe('repos/klnap/aonida/issues/comments/7')
      return { ...comment, ...patch }
    })
  expect(check({})).toBe(true)
  expect(check({ user: { login: 'someone' } })).toBe(false)
  expect(check({ issue_url: comment.issue_url + '0' })).toBe(false)
  expect(check({ body: 'Approve reservation recovery at ' + 'b'.repeat(40) })).toBe(false)
})

test('unknown worker lifetime prevents automatic takeover but allows completion', (ctx) => {
  const { client } = fixture(ctx)
  const first = client('first')
  work(first, 'start', null)
  expect(() => work(first, 'start', null)).toThrow('Confirm')
  work(first, 'release', null)
  work(first)
})
