import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempDisposableSync, mkdirSync, renameSync } from 'node:fs'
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

function token() {
  return randomBytes(32).toString('hex')
}

function contender(cwd, remote, key, value) {
  const source = `import { createClaims, recoveryApproved } from ${JSON.stringify(new URL('./github-claim.mjs', import.meta.url).href)}; try { createClaims({ cwd: process.argv[1], remote: process.argv[2] }).acquire(process.argv[3], process.env.CLAIM_TOKEN); process.exit(0) } catch { process.exit(1) }`
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, cwd, remote, key], {
      env: { ...process.env, CLAIM_TOKEN: value },
      stdio: 'ignore',
    })
    child.once('error', () => resolve(false))
    child.once('exit', (code) => resolve(code === 0))
  })
}

test('simultaneous issue contenders produce one permanent fast-forward owner', async (ctx) => {
  const { remote, client } = fixture(ctx)
  const first = client('first')
  const second = client('second')
  const firstToken = token()
  const secondToken = token()
  const results = await Promise.all([
    contender(first.cwd, remote, 'issue-150', firstToken),
    contender(second.cwd, remote, 'issue-150', secondToken),
  ])
  expect(results.filter(Boolean)).toHaveLength(1)

  const record = first.claims.inspect('issue-150')
  expect(record).toMatchObject({ state: 'held' })
  const winner = results[0] ? first : second
  const winnerToken = results[0] ? firstToken : secondToken
  const loser = results[0] ? second : first
  const loserToken = results[0] ? secondToken : firstToken
  expect(winner.claims.assertOwner('issue-150', winnerToken)).toBe(true)
  expect(() => loser.claims.acquire('issue-150', loserToken)).toThrow(/already held/)
  expect(() => loser.claims.release('issue-150', loserToken)).toThrow(/current holder/)
  expect(() => winner.claims.release('issue-150', token())).toThrow(/current holder/)
  expect(() =>
    winner.claims.recover('issue-150', token(), '0'.repeat(40), 'reviewed: stale recovery attempt'),
  ).toThrow(/current held oid/)

  const replacementToken = token()
  const recovery = winner.claims.recover(
    'issue-150',
    replacementToken,
    record.oid,
    'reviewed: previous owner abandoned this issue claim',
    { previousToken: winnerToken },
  )
  expect(winner.claims.assertOwner('issue-150', replacementToken)).toBe(true)
  expect(() => winner.claims.assertOwner('issue-150', winnerToken)).toThrow(
    /could not be confirmed/,
  )
  expect(git(winner.cwd, ['rev-parse', `${recovery}^`])).toBe(record.oid)

  const publicState = git(winner.cwd, ['show', `${recovery}:claim.json`])
  expect(publicState).not.toContain(firstToken)
  expect(publicState).not.toContain(secondToken)
  const commitText = git(winner.cwd, ['show', '-s', '--format=%an <%ae>%n%cn <%ce>%n%B', recovery])
  expect(commitText).toContain('12345+test-user@users.noreply.github.com')
  expect(commitText).not.toContain(winner.cwd)
  expect(commitText).not.toContain(firstToken)
  expect(commitText).not.toContain(secondToken)
  expect(git(winner.cwd, ['ls-tree', '-r', '--name-only', recovery])).toBe('claim.json')
})

test('planning bindings remain permanent and issue claims can be released', (ctx) => {
  const { client } = fixture(ctx)
  const { claims } = client('worker')
  const planningToken = token()
  claims.acquire('planning-DX-01', planningToken)
  claims.bind('planning-DX-01', planningToken, 150)
  expect(claims.inspect('planning-DX-01')).toMatchObject({ state: 'bound', number: 150 })
  expect(() => claims.release('planning-DX-01', planningToken)).toThrow(/current holder/)
  expect(() => claims.acquire('planning-DX-01', token())).toThrow(/already held/)

  const issueToken = token()
  claims.acquire('issue-150', issueToken)
  claims.release('issue-150', issueToken)
  expect(claims.inspect('issue-150')).toMatchObject({ state: 'released' })
  const nextToken = token()
  claims.acquire('issue-150', nextToken)
  expect(claims.assertOwner('issue-150', nextToken)).toBe(true)
})

test('abandoned claims need explicit recovery and disconnects fail closed', (ctx) => {
  const { root, client } = fixture(ctx)
  const { cwd, claims } = client('worker')
  const owner = token()
  claims.acquire('issue-151', owner)
  const held = claims.inspect('issue-151')
  expect(() => claims.acquire('issue-151', token())).toThrow(/already held/)

  const missingRemote = join(root, 'offline.git')
  git(root, ['init', '--bare', '--quiet', missingRemote])
  const disconnected = createClaims({ cwd, remote: missingRemote })
  const movedRemote = join(root, 'renamed.git')
  renameSync(missingRemote, movedRemote)
  expect(() => disconnected.inspect('issue-151')).toThrow(/Git coordination operation failed/)
  renameSync(movedRemote, missingRemote)
  expect(claims.inspect('issue-151')).toMatchObject({ state: 'held', oid: held.oid })
  expect(() => claims.recover('issue-151', token(), held.oid, 'not reviewed')).toThrow(
    /explicit reviewed reason/,
  )
  expect(() =>
    claims.recover(
      'issue-151',
      token(),
      '0'.repeat(40),
      'reviewed: the ref may have changed concurrently',
    ),
  ).toThrow(/current held oid/)

  const next = token()
  const reason = 'reviewed: the original worker was abandoned'
  expect(() => claims.recover('issue-151', next, held.oid, reason)).toThrow('approval')
  expect(() =>
    claims.recover('issue-151', next, held.oid, reason, { previousToken: token() }),
  ).toThrow('approval')
  expect(claims.assertOwner('issue-151', owner)).toBe(true)
  claims.recover('issue-151', next, held.oid, reason, { previousToken: owner })
  expect(claims.assertOwner('issue-151', next)).toBe(true)
})

test('refuses to create a public commit with a non GitHub author address', (ctx) => {
  const { client } = fixture(ctx)
  const { cwd, claims } = client('worker')
  git(cwd, ['config', 'user.email', 'personal@example.invalid'])
  expect(() => claims.acquire('issue-152', token())).toThrow(/GitHub noreply addresses/)
  expect(claims.inspect('issue-152')).toBeNull()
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

test('a reviewed handoff between distinct Git identities fences the old writer', (ctx) => {
  const { client } = fixture(ctx)
  const first = client('original')
  const second = client('successor')
  git(second.cwd, ['config', 'user.email', '67890+successor@users.noreply.github.com'])
  const original = token()
  const replacement = token()
  const key = 'issue-150'
  first.claims.acquire(key, original)
  const held = second.claims.inspect(key)
  expect(() => second.claims.acquire(key, replacement)).toThrow(/already held/)
  const handoff = second.claims.recover(
    key,
    replacement,
    held.oid,
    'reviewed: original checkout preserved and writer stopped',
    { previousToken: original },
  )
  expect(git(second.cwd, ['show', '-s', '--format=%ae', handoff])).toBe(
    '67890+successor@users.noreply.github.com',
  )
  expect(() => first.claims.release(key, original)).toThrow(/current holder/)
  second.claims.release(key, replacement)
  expect(first.claims.inspect(key).state).toBe('released')
})
