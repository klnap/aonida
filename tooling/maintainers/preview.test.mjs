import { expect, test, vi } from 'vite-plus/test'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { browserInputs, parsePreviewOptions, previewCheckoutFingerprint, previewEvidenceStatus, previewExecutionMode, previewPassed, previewReadyOrigin, runPreview, samePreviewCheckout, validatePreviewBrowserEvidence, verifyPreviewCheckout, writePreviewEvidence } from '../testing/playground-preview.mjs'
import { createPreviewSession, listPreviewSessions, recoverPreviewSessions, stopPreviewSession, writePreviewSession } from '../testing/preview-sessions.mjs'
import { browserDirectory, cleanupPreviewDockerResources, createRunnerContainerArgs, previewDockerAvailable, previewRunnerImage, runIsolatedPreview, trustedHarnessPaths, workspaceDependencyMounts } from '../testing/preview-runner.mjs'

const revision = 'a'.repeat(40)

function checkout({ branch = 'feat/346-task-preview', head = revision, status = '' } = {}) {
  return command => ({ branch, 'rev-parse': head, status })[command]
}

test('preview evidence requires the task checkout and the complete committed revision', () => {
  expect(() => verifyPreviewCheckout('346', revision, checkout())).not.toThrow()
  expect(() => verifyPreviewCheckout('346', revision.slice(0, 7), checkout())).toThrow('full commit SHA')
  expect(() => verifyPreviewCheckout('346', revision, checkout({ branch: 'feat/3469-preview' }))).toThrow('matching issue worktree')
  expect(() => verifyPreviewCheckout('346', revision, checkout({ head: 'b'.repeat(40) }))).toThrow('matching issue worktree')
  expect(() => verifyPreviewCheckout('346', revision, checkout({ status: ' M app.config.ts' }))).toThrow('checkout changed')
})

test('local preview evidence is private, attached to git metadata and becomes stale after checkout changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-preview-evidence-'))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  try {
    git('init', '-b', 'feat/346-preview-evidence')
    git('config', 'user.name', 'Preview test')
    git('config', 'user.email', 'preview@example.test')
    await writeFile(join(root, 'fixture.txt'), 'initial')
    git('add', 'fixture.txt')
    git('commit', '-m', 'test fixture')
    const snapshot = previewCheckoutFingerprint(git)
    const evidence = { version: 1, attachedTo: 343, task: 346, revision: snapshot.head, fingerprint: snapshot.fingerprint,
      status: 'browser-passed', scenario: 'editorial' }
    await writePreviewEvidence(root, evidence)
    await expect(previewEvidenceStatus(root, 346)).resolves.toMatchObject({ attachedTo: 343, status: 'browser-passed', stale: false })
    // Matching branch and revision in a foreign repository do not prove ownership.
    await expect(runPreview(['status', '346', '--checkout', root])).rejects.toThrow('registered worktree')
    await expect(runPreview(['346', snapshot.head, '--checkout', root, '--plan'])).rejects.toThrow('registered worktree')
    expect(git('status', '--porcelain')).toBe('')
    await writeFile(join(root, 'fixture.txt'), 'changed')
    await expect(previewEvidenceStatus(root, 346)).resolves.toMatchObject({ status: 'stale', stale: true })
    await writeFile(join(root, 'fixture.txt'), 'initial')
    await expect(previewEvidenceStatus(root, 346)).resolves.toMatchObject({ status: 'browser-passed', stale: false })
    await writeFile(join(root, 'new-input.txt'), 'new')
    await expect(previewEvidenceStatus(root, 346)).resolves.toMatchObject({ status: 'stale', stale: true })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('host execution requires an explicit trusted-host choice', () => {
  expect(previewExecutionMode([])).toBe('isolated-runner')
  expect(previewExecutionMode(['--runner'])).toBe('isolated-runner')
  expect(previewExecutionMode(['--trusted-host'])).toBe('trusted-host')
  expect(() => previewExecutionMode(['--trusted-host', '--runner'])).toThrow('Usage:')
  expect(parsePreviewOptions(['--checkout', '/tmp/task', '--runner', '--plan'])).toEqual({
    execution: 'isolated-runner', planned: true, checkout: '/tmp/task', scenario: 'editorial',
  })
  expect(parsePreviewOptions(['--scenario', 'editorial']).scenario).toBe('editorial')
  expect(() => parsePreviewOptions(['--scenario', 'unknown'])).toThrow('Usage:')
  expect(() => parsePreviewOptions(['--scenario', 'editorial', '--scenario', 'editorial'])).toThrow('Usage:')
  expect(() => parsePreviewOptions(['--checkout', '--plan'])).toThrow('Usage:')
  expect(() => previewExecutionMode(['--runner', '--runner'])).toThrow('Usage:')
})

test('launcher checkout identity ignores trailing separators', () => {
  expect(samePreviewCheckout('/tmp/aonida-preview/', '/tmp/aonida-preview')).toBe(true)
  expect(samePreviewCheckout('/tmp/aonida-preview', '/tmp/aonida-task')).toBe(false)
})

test('Docker cleanup removes only resources with the session label and exact resource name', async () => {
  const instance = '01234567-89ab-cdef-0123-456789abcdef'
  const prefix = 'aonida-preview-0123456789abcdef0123456789abcdef'
  const calls = []
  const run = args => {
    calls.push(args)
    if (args[0] === 'ps') return 'aaaaaaaaaaaa\nbbbbbbbbbbbb\ndddddddddddd'
    if (args[0] === 'network' && args[1] === 'ls') return 'cccccccccccc'
    if (args[0] === 'inspect' || (args[0] === 'network' && args[1] === 'inspect')) {
      const id = args.at(-1)
      return id === 'aaaaaaaaaaaa' ? `${instance} /${prefix}-runner`
        : id === 'bbbbbbbbbbbb' ? `${instance} /${prefix}-postgres-copy`
          : id === 'dddddddddddd' ? `${instance} /${prefix}-postgres`
          : `${instance} ${prefix}-network`
    }
    return ''
  }
  await cleanupPreviewDockerResources(instance, run)
  expect(calls.filter(args => args[0] === 'rm')).toEqual([
    ['rm', '-f', '--volumes', 'aaaaaaaaaaaa'],
    ['rm', '-f', '--volumes', 'dddddddddddd'],
  ])
  expect(calls.filter(args => args[0] === 'network' && args[1] === 'rm')).toEqual([
    ['network', 'rm', 'cccccccccccc'],
  ])
})

test('Docker cleanup fails closed when the owner cannot verify its daemon', async () => {
  await expect(cleanupPreviewDockerResources('01234567-89ab-cdef-0123-456789abcdef', () => {
    throw new Error('docker unavailable')
  })).rejects.toThrow('docker unavailable')
})

test('database allocation failure removes only owned Docker resources and remains safe to clean twice', async () => {
  await withSessionRoot(async sessionRoot => {
    const checkoutRoot = join(sessionRoot, 'checkout')
    const nodeModules = join(checkoutRoot, 'node_modules')
    const chromium = join(nodeModules, 'chromium-1259', 'chrome-linux64', 'chrome')
    const playwrightModule = join(nodeModules, 'playwright', 'index.mjs')
    await mkdir(join(nodeModules, 'playwright'), { recursive: true })
    await mkdir(join(chromium, '..'), { recursive: true })
    await writeFile(playwrightModule, 'export const chromium = {}\n')
    await writeFile(chromium, '#!/bin/sh\nexit 0\n')
    await chmod(chromium, 0o700)

    let runnerAllocated = false
    const calls = []
    let instance
    let resourcePrefix
    const docker = args => {
      calls.push(args)
      if (args[0] === 'run' && args.includes(`${resourcePrefix}-runner`)) { runnerAllocated = true; return 'runner' }
      if (args[0] === 'run') throw new Error('injected database allocation failure')
      if (args[0] === 'info') return 'fixture-daemon'
      if (args[0] === 'ps') return runnerAllocated ? 'aaaaaaaaaaaa\nbbbbbbbbbbbb' : 'bbbbbbbbbbbb'
      if (args[0] === 'inspect') return args.at(-1) === 'aaaaaaaaaaaa'
        ? `${instance} /${resourcePrefix}-runner` : `${instance} /unrelated-service`
      if (args[0] === 'rm' && args.at(-1) === 'aaaaaaaaaaaa') runnerAllocated = false
      if (args[0] === 'network' && args[1] === 'ls') return ''
      return ''
    }
    const session = await createPreviewSession({ task: '346', revision, runner: 'docker', sessionRoot })
    instance = session.instance
    resourcePrefix = `aonida-preview-${instance.replaceAll('-', '')}`
    try {
      await expect(runIsolatedPreview({ session, root: checkoutRoot, trustedRoot: process.cwd(), docker,
        extractWorkspace: async (_root, _revision, workspace) => { await mkdir(join(workspace, 'fixture'), { recursive: true }) },
        browser: { AONIDA_DASHBOARD_PLAYWRIGHT_MODULE: playwrightModule, AONIDA_DASHBOARD_CHROMIUM: chromium },
        input: { task: 346, revision, fixtureVersion: 1, scenario: 'editorial' } })).rejects.toThrow('injected database allocation failure')
      expect(calls.some(args => args[0] === 'start')).toBe(false)
      await expect(stat(join(session.directory, 'workspace', 'node_modules'))).resolves.toBeDefined()
      for (const path of trustedHarnessPaths) await expect(stat(join(session.directory, 'workspace', path))).resolves.toBeDefined()
      expect(calls.some(args => args[0] === 'rm' && args.at(-1) === 'aaaaaaaaaaaa')).toBe(true)
      expect(calls.some(args => args[0] === 'rm' && args.at(-1) === 'bbbbbbbbbbbb')).toBe(false)
      const cleanup = () => cleanupPreviewDockerResources(instance, docker)
      await expect(stopPreviewSession(instance, { sessionRoot, cleanupResources: cleanup })).resolves.toEqual({ instance, state: 'stopped' })
      await expect(stopPreviewSession(instance, { sessionRoot, cleanupResources: cleanup })).resolves.toEqual({ instance, state: 'stopped' })
      expect(calls.filter(args => args[0] === 'info')).toHaveLength(2)
    } finally { await rm(sessionRoot, { recursive: true, force: true }) }
  })
}, 20_000)

test('isolated runner has no public ports, Docker socket, host home, or elevated mode', () => {
  const args = createRunnerContainerArgs({ runner: 'aonida-preview-runner', labels: ['--label', 'owner=test'],
    workspace: '/tmp/workspace', nodeModules: '/tmp/node_modules', bunPath: '/tmp/bun',
    moduleRoot: '/tmp/playwright/node_modules', chromiumRoot: '/tmp/chromium',
    trustedHarness: trustedHarnessPaths.map(path => ({ source: `/trusted/${path}`, destination: `/workspace/${path}` })),
    uid: 1000, gid: 1000 })
  expect(args).toContain('--network')
  expect(args[args.indexOf('--network') + 1]).toBe('none')
  expect(args).toContain('--cap-drop=ALL')
  expect(args).toContain('--security-opt=no-new-privileges')
  expect(args).toContain('--read-only')
  expect(args.some(value => value === '-p' || value === '--publish' || value === '--privileged')).toBe(false)
  expect(args.some(value => value.includes('/var/run/docker.sock') || value.includes('dst=/home') || value.includes('dst=/root'))).toBe(false)
  for (const path of trustedHarnessPaths) expect(args).toContain(`type=bind,src=/trusted/${path},dst=/workspace/${path},readonly`)
})

test('isolated runner mounts workspace dependency links from the exact task checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-workspace-deps-'))
  try {
    await mkdir(join(root, 'packages', 'one', 'node_modules'), { recursive: true })
    await writeFile(join(root, 'package.json'), '{}')
    await writeFile(join(root, 'packages', 'one', 'package.json'), '{}')
    const mounts = await workspaceDependencyMounts(root)
    expect(mounts).toEqual([{ source: join(root, 'packages', 'one', 'node_modules'), destination: '/workspace/packages/one/node_modules' }])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('isolated runner rejects dependency symlinks that escape the checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'preview-workspace-deps-'))
  try {
    await mkdir(join(root, 'packages', 'one', 'node_modules'), { recursive: true })
    await writeFile(join(root, 'packages', 'one', 'package.json'), '{}')
    const outside = await mkdtemp(join(tmpdir(), 'preview-outside-'))
    try {
      await writeFile(join(outside, 'secret'), 'private')
      await symlink(outside, join(root, 'packages', 'one', 'node_modules', 'escaped'))
      await expect(workspaceDependencyMounts(root)).rejects.toThrow('symlinks must stay inside the task checkout')
    } finally { await rm(outside, { recursive: true, force: true }) }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('runner preflight requires Docker and the exact cached runner and database images', () => {
  const calls = []
  expect(previewDockerAvailable(args => { calls.push(args); return '' })).toBe(true)
  expect(calls).toContainEqual(['image', 'inspect', previewRunnerImage])
  expect(calls).toContainEqual(['image', 'inspect', 'postgres:18'])
  expect(previewDockerAvailable(() => { throw new Error('docker unavailable') })).toBe(false)
})

test('browser mounts accept the versioned Chromium and headless-shell layouts', () => {
  expect(browserDirectory('/cache/chromium-1259/chrome-linux64/chrome')).toEqual({
    root: '/cache/chromium-1259', executable: 'chrome-linux64/chrome',
  })
  expect(browserDirectory('/cache/chromium_headless_shell-1259/chrome-linux/headless_shell')).toEqual({
    root: '/cache/chromium_headless_shell-1259', executable: 'chrome-linux/headless_shell',
  })
  expect(() => browserDirectory('/usr/bin/chromium')).toThrow('versioned Chromium')
})

test('a Docker cleanup failure retains its stopping ledger for recovery', async () => {
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, runner: 'docker', sessionRoot: root })
    session.owner = { pid: 987654322, startToken: process.platform === 'linux' ? 'missing-owner' : undefined }
    await writePreviewSession(session, root)
    const failCleanup = vi.fn(async () => { throw new Error('docker unavailable') })
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, isAlive: async () => false,
      cleanupResources: failCleanup })).resolves.toEqual({ instance: session.instance, state: 'running' })
    await expect(readFile(join(session.directory, 'owner.json'), 'utf8')).resolves.toContain('"state":"stopping"')
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, isAlive: async () => false,
      cleanupResources: async () => undefined })).resolves.toEqual({ instance: session.instance, state: 'stopped' })
    expect(failCleanup).toHaveBeenCalledTimes(1)
  })
})

test('a missing browser leaves preview verification explicitly incomplete', async () => {
  await expect(browserInputs({})).resolves.toEqual({
    found: {},
    missing: ['AONIDA_DASHBOARD_PLAYWRIGHT_MODULE', 'AONIDA_DASHBOARD_CHROMIUM'],
  })
})

test('browser success requires one bounded evidence record for this exact instance and revision', () => {
  const expected = { task: 346, revision, fixtureVersion: 1, scenario: 'editorial', instance: '01234567-89ab-cdef-0123-456789abcdef' }
  const result = { ...expected, browser: 'passed', seedDigest: 'c'.repeat(64), actions: { readerApprove: 'denied', reviewerApprove: 'committed' } }
  const output = `build output\n${JSON.stringify(result)}\n`
  expect(validatePreviewBrowserEvidence(JSON.stringify({ ...result, seedDigest: [result.seedDigest] }), expected)).toBeUndefined()
  const evidence = validatePreviewBrowserEvidence(output, expected)
  expect(evidence).toMatchObject({ revision, instance: expected.instance, seedDigest: result.seedDigest, actions: result.actions })
  expect(previewPassed(0, evidence)).toBe(true)
  expect(previewPassed(0, undefined)).toBe(false)
  expect(previewPassed(1, evidence)).toBe(false)
  expect(previewPassed(0, evidence, { failed: true })).toBe(false)
  expect(previewPassed(0, evidence, { cleanupState: 'running' })).toBe(false)
  expect(validatePreviewBrowserEvidence(`${output}${JSON.stringify(result)}\n`, expected)).toBeUndefined()
  expect(validatePreviewBrowserEvidence(output, { ...expected, revision: 'b'.repeat(40) })).toBeUndefined()
  expect(validatePreviewBrowserEvidence('x'.repeat(1024 * 1024 + 1), expected)).toBeUndefined()
})

async function withSessionRoot(run) {
  const root = await mkdtemp(join(tmpdir(), 'aonida-preview-test-'))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('session ownership is private, stale recovery is scoped, and stop is idempotent', async () => {
  await withSessionRoot(async root => {
    const unrelated = join(root, 'unrelated.txt')
    await writeFile(unrelated, 'keep')
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    expect((await stat(session.directory)).mode & 0o777).toBe(0o700)
    expect((await stat(join(session.directory, 'owner.json'))).mode & 0o777).toBe(0o600)
    session.owner = { pid: 987654321, startToken: process.platform === 'linux' ? 'missing-owner' : undefined }
    await writePreviewSession(session, root)
    await expect(listPreviewSessions({ sessionRoot: root, isAlive: async () => false })).resolves.toMatchObject([
      { instance: session.instance, state: 'recoverable', ownerAlive: false },
    ])
    await expect(recoverPreviewSessions({ sessionRoot: root, isAlive: async () => false })).resolves.toEqual([
      { instance: session.instance, state: 'stopped' },
    ])
    await expect(stopPreviewSession(session.instance, { sessionRoot: root })).resolves.toEqual({ instance: session.instance, state: 'stopped' })
    await expect(recoverPreviewSessions({ sessionRoot: root, isAlive: async () => false })).resolves.toEqual([])
    await expect(readFile(unrelated, 'utf8')).resolves.toBe('keep')
  })
})

test('CLI status, stop and recover use only the disposable owned session directory', async () => {
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      await expect(runPreview(['status'], { sessionRoot: root })).resolves.toBe(0)
      expect(JSON.parse(log.mock.calls.at(-1)[0]).sessions).toMatchObject([{ instance: session.instance, state: 'starting' }])
      await expect(runPreview(['stop', session.instance], { sessionRoot: root })).resolves.toBe(0)
      expect(JSON.parse(log.mock.calls.at(-1)[0])).toEqual({ instance: session.instance, state: 'stopped' })
      await expect(runPreview(['stop', session.instance], { sessionRoot: root })).resolves.toBe(0)
      await expect(runPreview(['recover'], { sessionRoot: root })).resolves.toBe(0)
      await expect(runPreview(['status', 'extra'], { sessionRoot: root })).rejects.toThrow('Usage:')
      await expect(runPreview(['stop', session.instance, '--plan'], { sessionRoot: root })).rejects.toThrow('Usage:')
    } finally { log.mockRestore() }
  })
})

test('trusted-host CLI rejects a different task checkout before starting a session', async () => {
  await withSessionRoot(async sessionRoot => {
    const taskCheckout = await mkdtemp(join(tmpdir(), 'aonida-task-checkout-'))
    try {
      await expect(runPreview(['346', revision, '--trusted-host', '--checkout', taskCheckout], { sessionRoot }))
        .rejects.toThrow('Trusted-host execution must use the launcher checkout.')
      await expect(listPreviewSessions({ sessionRoot })).resolves.toEqual([])
    } finally { await rm(taskCheckout, { recursive: true, force: true }) }
  })
})

test('an expired session is recovered and cleaned after its owner exits', async () => {
  await withSessionRoot(async root => {
    const now = Date.now()
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root, leaseMs: 1, now })
    session.owner = { pid: 50008, startToken: 'expired-owner' }
    await writePreviewSession(session, root)
    const live = new Set([50008])
    const signals = []
    const isAlive = async pid => live.has(pid)
    await expect(listPreviewSessions({ sessionRoot: root, now: now + 2, isAlive })).resolves.toMatchObject([
      { instance: session.instance, state: 'expired', ownerAlive: true },
    ])
    await expect(recoverPreviewSessions({ sessionRoot: root, now: now + 2, isAlive,
      signal: (pid, value) => { signals.push([pid, value]); live.delete(pid) } })).resolves.toEqual([
      { instance: session.instance, state: 'stopped' },
    ])
    expect(signals).toEqual([[50008, 'SIGTERM']])
    await expect(listPreviewSessions({ sessionRoot: root, isAlive })).resolves.toEqual([])
  })
})

test('stop signals only the owned process and child group before removing the session', async () => {
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    session.owner = { pid: 50001, startToken: 'owner-start' }
    session.child = { pid: 50002, startToken: 'child-start' }
    await writePreviewSession(session, root)
    const live = new Map([[50001, true], [50002, true]])
    const signals = []
    const signal = (pid, value) => {
      signals.push([pid, value])
      if (pid === 50001) live.set(50001, false)
      if (pid === -50002) live.set(50002, false)
    }
    const isAlive = async (pid, token) => token === (pid === 50001 ? 'owner-start' : 'child-start') && live.get(pid) === true
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, signal, isAlive, waitMs: 20, intervalMs: 1,
      isGroupAlive: async (pid, token) => isAlive(pid, token), wait: async () => undefined })).resolves.toEqual({ instance: session.instance, state: 'stopped' })
    expect(signals).toEqual([[50001, 'SIGTERM'], [-50002, 'SIGTERM']])
    await expect(listPreviewSessions({ sessionRoot: root, isAlive })).resolves.toEqual([])
  })
})

test('recovery terminates an owned child group after its preview owner has crashed', async () => {
  await withSessionRoot(async root => {
    const unrelated = join(root, 'unrelated.txt')
    await writeFile(unrelated, 'keep')
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    session.owner = { pid: 50004, startToken: 'dead-owner' }
    session.child = { pid: 50005, startToken: 'orphan-child' }
    await writePreviewSession(session, root)
    const live = new Map([[50005, true]])
    const signals = []
    const isAlive = async (pid, token) => token === 'orphan-child' && live.get(pid) === true
    await expect(recoverPreviewSessions({ sessionRoot: root, isAlive,
      isGroupAlive: async (pid, token) => isAlive(pid, token),
      signal: (pid, value) => { signals.push([pid, value]); if (pid === -50005) live.set(50005, false) },
      waitMs: 20, intervalMs: 1, wait: async () => undefined })).resolves.toEqual([
      { instance: session.instance, state: 'stopped' },
    ])
    expect(signals).toEqual([[-50005, 'SIGTERM']])
    await expect(readFile(unrelated, 'utf8')).resolves.toBe('keep')
  })
})

test('a session from another host is retained without signaling its process IDs', async () => {
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    session.host = 'another-host'
    session.owner = { pid: 50006, startToken: 'foreign-owner' }
    await writePreviewSession(session, root)
    const signal = vi.fn()
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, signal })).resolves.toEqual({
      instance: session.instance,
      state: 'foreign',
    })
    expect(signal).not.toHaveBeenCalled()
    await expect(listPreviewSessions({ sessionRoot: root })).resolves.toMatchObject([
      { instance: session.instance, state: 'foreign', ownerAlive: false },
    ])
  })
})

test('malformed Linux child identity fails closed without signaling or deleting its ledger', async () => {
  if (process.platform !== 'linux') return
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    session.child = { pid: 50007 }
    await expect(writePreviewSession(session, root)).rejects.toThrow('Preview child ownership record is invalid.')
    const ledger = join(session.directory, 'owner.json')
    const valid = await readFile(ledger, 'utf8')
    await writeFile(ledger, JSON.stringify({ ...session, child: { pid: 50007, startToken: '' } }) + '\n', { mode: 0o600 })
    const signal = vi.fn()
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, signal })).rejects.toThrow('Preview child ownership record is invalid.')
    expect(signal).not.toHaveBeenCalled()
    await expect(readFile(ledger, 'utf8')).resolves.not.toBe(valid)
  })
})

test('an active owner that ignores termination keeps its ownership record', async () => {
  await withSessionRoot(async root => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot: root })
    session.owner = { pid: 50003, startToken: 'owner-start' }
    await writePreviewSession(session, root)
    const signals = []
    const isAlive = async () => true
    await expect(stopPreviewSession(session.instance, { sessionRoot: root, signal: (pid, value) => signals.push([pid, value]),
      isAlive, isGroupAlive: isAlive, waitMs: 1, intervalMs: 1, wait: async () => undefined })).resolves.toEqual({ instance: session.instance, state: 'running' })
    expect(signals).toEqual([[50003, 'SIGTERM'], [50003, 'SIGKILL']])
    await expect(listPreviewSessions({ sessionRoot: root, isAlive })).resolves.toMatchObject([
      { instance: session.instance, state: 'stopping', ownerAlive: true },
    ])
  })
})

test('archive links cannot redirect trusted harness setup outside the disposable workspace', async () => {
  await withSessionRoot(async sessionRoot => {
    const session = await createPreviewSession({ task: '346', revision, sessionRoot })
    const outside = join(sessionRoot, 'outside')
    await mkdir(outside)
    const docker = vi.fn()
    await expect(runIsolatedPreview({
      session, docker,
      extractWorkspace: async (_root, _revision, workspace) => symlink(outside, join(workspace, 'apps'), 'dir'),
    })).rejects.toThrow('symbolic links')
    expect(docker).not.toHaveBeenCalled()
    await expect(stat(join(outside, 'playground'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

test('readiness reports only the matching instance and a valid loopback port', () => {
  const marker = port => JSON.stringify({ previewReady: 'current', port, url: 'https://example.test' })
  expect(previewReadyOrigin(marker(4040), 'old')).toBeUndefined()
  for (const port of [0, -1, 65536, 1.5, '443']) expect(previewReadyOrigin(marker(port), 'current')).toBeUndefined()
  expect(previewReadyOrigin('building\n' + marker(4040), 'current')).toBe('http://127.0.0.1:4040')
})
