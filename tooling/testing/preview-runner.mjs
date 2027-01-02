import { randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { processGroupIsAlive, processStartToken } from './preview-sessions.mjs'

export const previewRunnerImage = 'mcr.microsoft.com/playwright:v1.65.2-resolute'
export const trustedHarnessPaths = Object.freeze([
  'apps/playground/scripts/task-preview.ts',
  'apps/playground/scripts/dashboard-regression.ts',
  'apps/playground/scripts/dashboard-task-preview.mjs',
])
const ownershipLabel = 'com.aonida.preview.instance'

export function previewDockerAvailable(run = dockerSync) {
  try {
    run(['info', '--format', '{{.ServerVersion}}'])
    run(['image', 'inspect', previewRunnerImage])
    run(['image', 'inspect', 'postgres:18'])
    return true
  } catch { return false }
}

export async function runIsolatedPreview({ session, root, trustedRoot, dependencyRoot = root, browser, input, onChildStart, onChildOutput, timeoutMs = 600_000,
  docker = dockerSync, extractWorkspace = extractCheckoutArchive }) {
  const instance = session.instance
  const workspace = join(session.directory, 'workspace')
  await mkdir(workspace, { mode: 0o700 })
  await extractWorkspace(root, session.revision, workspace)
  await sanitizePreviewWorkspace(workspace)
  for (const path of trustedHarnessPaths) {
    const destination = join(workspace, path)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    try { await writeFile(destination, '', { flag: 'wx', mode: 0o600 }) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }

  const nodeModules = await realpath(join(dependencyRoot, 'node_modules'))
  const expectedModules = join(await realpath(dependencyRoot), 'node_modules')
  if (nodeModules !== expectedModules) throw new Error('The task checkout node_modules must stay inside its checkout.')
  await assertSafeDependencyTree(nodeModules, await realpath(dependencyRoot))
  const packageDependencyMounts = await workspaceDependencyMounts(dependencyRoot)
  await mkdir(join(workspace, 'node_modules'), { recursive: true, mode: 0o700 })
  for (const mount of packageDependencyMounts) {
    if (!mount.destination.startsWith('/workspace/')) throw new Error('Workspace dependency mount destination is invalid.')
    await mkdir(join(workspace, mount.destination.slice('/workspace/'.length)), { recursive: true, mode: 0o700 })
  }
  const modulePath = await realpath(browser.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE)
  const moduleAnchor = `${sep}node_modules${sep}`
  const marker = modulePath.lastIndexOf(moduleAnchor)
  if (marker < 0) throw new Error('The Playwright module must be inside node_modules for isolated preview.')
  const moduleRoot = modulePath.slice(0, marker + moduleAnchor.length - 1)
  const moduleRelative = modulePath.slice(marker + moduleAnchor.length)
  const chromiumPath = await realpath(browser.AONIDA_DASHBOARD_CHROMIUM)
  const { root: chromiumRoot, executable: chromiumRelative } = browserDirectory(chromiumPath)
  const bunPath = await realpath(execFileSync('which', ['bun'], { encoding: 'utf8' }).trim())
  if (!trustedRoot) throw new Error('An isolated preview needs a trusted launcher checkout for its browser harness.')
  const trustedHarness = await Promise.all(trustedHarnessPaths.map(async path => {
    const source = await realpath(join(trustedRoot, path))
    return { source, destination: `/workspace/${path}` }
  }))
  const resourceName = `aonida-preview-${instance.replaceAll('-', '')}`
  const runner = `${resourceName}-runner`
  const database = `${resourceName}-postgres`
  const labels = ['--label', `${ownershipLabel}=${instance}`]
  try {
    const password = randomBytes(24).toString('hex')
    docker(createRunnerContainerArgs({ runner, labels, workspace, nodeModules, packageDependencyMounts, bunPath, moduleRoot, chromiumRoot,
      trustedHarness, uid: process.getuid?.() ?? 65534, gid: process.getgid?.() ?? 65534 }))

    docker(['run', '-d', '--name', database, ...labels, '--network', `container:${runner}`,
      '--log-driver', 'none', '--env', 'POSTGRES_USER=postgres', '--env', `POSTGRES_PASSWORD=${password}`,
      '--env', 'POSTGRES_DB=postgres', 'postgres:18'])
    await waitForPostgres(database)

    const adminUrl = `postgres://postgres:${password}@127.0.0.1:5432/postgres`
    const taskDatabase = `aonida_verification_${instance.replaceAll('-', '').slice(0, 12)}`
    const env = {
      AONIDA_DASHBOARD_PLAYWRIGHT_MODULE: `/opt/aonida-playwright/node_modules/${moduleRelative}`,
      AONIDA_DASHBOARD_CHROMIUM: `/opt/aonida-chromium/${chromiumRelative}`,
      AONIDA_PLAYGROUND_PREVIEW: JSON.stringify({ ...input, instance }),
      AONIDA_TEST_POSTGRES_ADMIN_URL: adminUrl,
      AONIDA_TEST_POSTGRES_HOST: '127.0.0.1:5432',
      AONIDA_VERIFICATION_DATABASE: '1',
      DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:5432/${taskDatabase}`,
      CI: '1',
      HOME: '/tmp',
      PATH: '/usr/local/bin:/usr/bin:/bin',
      TMPDIR: '/tmp',
    }
    const args = ['exec']
    for (const [key, value] of Object.entries(env)) args.push('--env', `${key}=${value}`)
    args.push('--workdir', '/workspace', runner, 'bun', 'run', '--no-env-file', 'apps/playground/scripts/task-preview.ts')
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    child.stdout.on('data', chunk => onChildOutput?.(chunk, 'stdout'))
    child.stderr.on('data', chunk => onChildOutput?.(chunk, 'stderr'))
    const startToken = await processStartToken(child.pid)
    if (process.platform === 'linux' && !startToken) {
      await cleanupPreviewDockerResources(instance)
      throw new Error('Cannot record a safe process identity for the isolated preview child.')
    }
    let timedOut = false
    let finished = false
    let escalation
    const deadline = setTimeout(async () => {
      timedOut = true
      await signalGroup(child.pid, startToken, 'SIGTERM')
      if (!finished) escalation = setTimeout(() => { void signalGroup(child.pid, startToken, 'SIGKILL') }, 5000)
    }, timeoutMs)
    try {
      const closed = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', (status, receivedSignal) => resolve([status, receivedSignal]))
      })
      await Promise.resolve(onChildStart?.({ pid: child.pid, startToken, instance }))
      const [code, signal] = await closed
      finished = true
      return timedOut ? 124 : code ?? (signal === 'SIGINT' ? 130 : 143)
    } catch (error) {
      await signalGroup(child.pid, startToken, 'SIGTERM')
      throw error
    } finally {
      finished = true
      clearTimeout(deadline)
      clearTimeout(escalation)
    }
  } finally {
    await cleanupPreviewDockerResources(instance, docker)
  }
}

async function extractCheckoutArchive(root, revision, workspace) {
  const archive = execFileSync('git', ['-C', root, 'archive', '--format=tar', revision], {
    encoding: 'buffer', timeout: 30_000, maxBuffer: 256 * 1024 * 1024,
  })
  execFileSync('tar', ['-xf', '-', '-C', workspace], { input: archive, stdio: ['pipe', 'ignore', 'pipe'], timeout: 30_000 })
}

export function browserDirectory(executablePath) {
  const parts = executablePath.split(sep)
  const index = parts.findIndex(part => /^(?:chromium|chromium_headless_shell|chrome-headless-shell)-\d+$/.test(part))
  if (index < 0 || !['chrome', 'headless_shell', 'chrome-headless-shell'].includes(parts.at(-1))) {
    throw new Error('The Chromium executable must be inside a versioned Chromium or headless browser directory.')
  }
  const root = parts.slice(0, index + 1).join(sep) || sep
  const executable = relative(root, executablePath)
  if (!executable || executable.startsWith(`..${sep}`)) throw new Error('The Chromium executable path is invalid.')
  return { root, executable }
}

export function createRunnerContainerArgs({ runner, labels, workspace, nodeModules, packageDependencyMounts = [], bunPath, moduleRoot, chromiumRoot, trustedHarness = [], uid, gid }) {
  const args = ['run', '-d', '--name', runner, ...labels, '--network', 'none',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256', '--memory=6g', '--cpus=3',
      '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=2g,mode=1777', '--shm-size=1g',
      '--user', `${uid}:${gid}`,
      '--mount', `type=bind,src=${workspace},dst=/workspace`,
      '--mount', `type=bind,src=${nodeModules},dst=/workspace/node_modules,readonly`,
      '--mount', `type=bind,src=${bunPath},dst=/usr/local/bin/bun,readonly`,
      '--mount', `type=bind,src=${moduleRoot},dst=/opt/aonida-playwright/node_modules,readonly`,
      '--mount', `type=bind,src=${chromiumRoot},dst=/opt/aonida-chromium,readonly`]
  for (const mount of packageDependencyMounts) args.push('--mount', `type=bind,src=${mount.source},dst=${mount.destination},readonly`)
  for (const mount of trustedHarness) args.push('--mount', `type=bind,src=${mount.source},dst=${mount.destination},readonly`)
  args.push('--workdir', '/workspace', '--entrypoint', '/bin/sleep', previewRunnerImage, 'infinity')
  return args
}

export async function workspaceDependencyMounts(root) {
  const checkout = await realpath(root)
  const mounts = []
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    if (directory !== checkout && entries.some(entry => entry.isFile() && entry.name === 'package.json')) {
      try {
        const path = join(directory, 'node_modules')
        const info = await lstat(path)
        if (info.isDirectory() && !info.isSymbolicLink()) {
          const source = await realpath(path)
          const relativePath = relative(checkout, source)
          if (!relativePath || relativePath.startsWith('..') || relativePath.includes(`${sep}..${sep}`))
            throw new Error('Workspace package dependencies must stay inside the task checkout.')
          await assertSafeDependencyTree(source, checkout)
          mounts.push({ source, destination: `/workspace/${relative(checkout, directory).split(sep).join('/')}/node_modules` })
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || ['.git', '.nx', 'dist', 'node_modules', 'coverage', '.cache'].includes(entry.name)) continue
      await visit(join(directory, entry.name))
    }
  }
  await visit(checkout)
  return mounts
}

async function assertSafeDependencyTree(root, checkout) {
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (/^\.env(?:$|\.)/.test(entry.name) && !/^\.env\.(?:example|sample|template)(?:\.|$)/.test(entry.name)) {
        throw new Error('Preview dependency trees cannot contain live environment files.')
      }
      if (entry.isSymbolicLink()) {
        const target = await realpath(path)
        const rel = relative(checkout, target)
        if (!rel || rel.startsWith('..') || rel.includes(`${sep}..${sep}`))
          throw new Error('Preview dependency symlinks must stay inside the task checkout.')
      } else if (entry.isDirectory()) await visit(path)
    }
  }
  await visit(root)
}

export async function cleanupPreviewDockerResources(instance, run = dockerSync) {
  if (!/^[a-f0-9-]{36}$/.test(instance ?? '')) throw new Error('Invalid preview ownership label.')
  run(['info', '--format', '{{.ServerVersion}}'])
  const filter = `label=${ownershipLabel}=${instance}`
  const containers = listDockerIds(['ps', '-aq', '--filter', filter], run)
  for (const id of containers) {
    if (!await dockerResourceMatches('container', id, instance, run)) continue
    run(['rm', '-f', '--volumes', id])
  }
  const networks = listDockerIds(['network', 'ls', '-q', '--filter', filter], run)
  for (const id of networks) {
    if (!await dockerResourceMatches('network', id, instance, run)) continue
    run(['network', 'rm', id])
  }
}

async function waitForPostgres(container) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      dockerSync(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres'], { timeout: 3000 })
      return
    } catch { await new Promise(resolve => setTimeout(resolve, 250)) }
  }
  throw new Error('The isolated preview database did not become ready.')
}

function listDockerIds(args, run) {
  return run(args).split(/\s+/).filter(value => /^[a-f0-9]{12,64}$/.test(value))
}

async function dockerResourceMatches(kind, id, instance, run) {
  const label = kind === 'container' ? `{{index .Config.Labels "${ownershipLabel}"}}` : `{{index .Labels "${ownershipLabel}"}}`
  const command = kind === 'container' ? ['inspect'] : ['network', 'inspect']
  const [observed, rawName] = run([...command, '--format', `${label} {{.Name}}`, id]).split(/\s+/)
  const prefix = `aonida-preview-${instance.replaceAll('-', '')}`
  const name = rawName?.replace(/^\//, '')
  return observed === instance && (kind === 'container'
    ? name === prefix + '-runner' || name === prefix + '-postgres'
    : name === prefix + '-network')
}

function dockerSync(args, options = {}) {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, ...options }).trim()
  } catch (error) {
    throw new Error(`Docker ${args[0]} operation failed.`, { cause: error })
  }
}

async function sanitizePreviewWorkspace(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isSymbolicLink()) throw new Error('Preview archives must not contain symbolic links.')
    if (entry.isDirectory()) {
      await sanitizePreviewWorkspace(path)
      continue
    }
    if (/^\.env(?:$|\.)/.test(entry.name) && !/^\.env\.(?:example|sample|template)(?:\.|$)/.test(entry.name)) {
      await rm(path, { force: true })
    }
  }
}

async function signalGroup(pid, startToken, signal) {
  if (!Number.isSafeInteger(pid) || pid < 1) return
  if (!await processGroupIsAlive(pid, startToken)) return
  try { process.kill(-pid, signal) }
  catch (error) { if (error.code !== 'ESRCH') throw error }
}
