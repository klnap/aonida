import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

type Mode = 'integration' | 'release'
type Audit = { status: number | null; stdout: string; stderr: string }
type Finding = { package: string; advisory: string; severity: string }
type Acceptance = {
  scope: 'development-only'
  advisories: string[]
  package: string
  version: string
  chain: string[]
  owner: string
  approved: string
  expires: string
  remediation: string
  assessment: string
  exposure: string
}

export const dep1: Acceptance = {
  scope: 'development-only',
  advisories: ['GHSA-42h4-gpjh-8xhf', 'GHSA-67qx-9g9r-35qr'],
  package: 'domutils',
  version: '3.2.2',
  chain: [
    'react-email@6.11.19',
    '@react-email/render@2.3.1',
    'html-to-text@10.0.1',
    'htmlparser2@10.1.0',
    'domutils@3.2.2',
  ],
  owner: 'klnap',
  approved: '2026-12-27T00:00:00+01:00',
  expires: '2027-01-10T00:00:00+01:00',
  remediation: 'DEP-1 · adopt a compatible upstream fix and verify rendering',
  assessment:
    'Inherited from 75817349. No patched 3.x. React escapes text in fixed templates. Conversion calls parseDocument, never getFeed or removeSubsets.',
  exposure: '9accf1c39f68fbe60013c569e00adb0b5523aef440a5696d3754fdf0acfa4530',
}

function digest(files: string[], read: (path: string) => Buffer = readFileSync) {
  const hash = createHash('sha256')
  for (const file of [...new Set(files)].sort()) {
    const bytes = read(file)
    hash.update(JSON.stringify([file, bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

// Bind all dependency paths, integrity hashes and code referencing this parser or renderer.
export function exposure(read?: (path: string) => Buffer) {
  const paths = execFileSync(
    'git',
    [
      'grep',
      '--untracked',
      '-lzE',
      'react-email|html-to-text|htmlparser2|domutils|getFeed|parseFeed|removeSubsets|renderReactEmail|toPlainText',
      '--',
      '*.ts',
      '*.tsx',
      '*.mts',
      '*.cts',
      '*.js',
      '*.jsx',
      '*.mjs',
      '*.cjs',
      'package.json',
      '**/package.json',
      ':(exclude)tooling/maintainers/dependency-policy.ts',
      ':(exclude)tooling/maintainers/dependency-policy.test.mjs',
    ],
    { encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean)
  return digest(['bun.lock', 'bunfig.toml', ...paths], read)
}

// The approved value is held outside the checkout. CI only reads it.
export function policyDigest(commit?: string, read: (path: string) => Buffer = readFileSync) {
  if (commit && !/^[0-9a-f]{40}$/.test(commit)) throw Error('Expected full commit SHA')
  const listing = commit
    ? ['ls-tree', '-r', '-z', '--name-only', commit, '--']
    : ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--']
  // ls-tree does not support glob pathspecs. Filter both listings identically.
  const controls = execFileSync('git', listing, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\0')
    .filter(
      (path) =>
        path.startsWith('.github/workflows/') ||
        path.startsWith('.github/actions/') ||
        // Workspace scripts and includedScripts define inferred Nx tasks.
        /^(?:packages|apps\/(?:playground|web))\/.*package\.json$/.test(path) ||
        path === 'nx.json' ||
        path === 'project.json' ||
        path.endsWith('/project.json') ||
        path === 'tooling/maintainers/workspace-build.mjs' ||
        path === 'tooling/maintainers/affected.mjs' ||
        path === 'tooling/maintainers/check-fast.mjs' ||
        path === 'tooling/maintainers/fast-evidence.mjs' ||
        path === 'tooling/maintainers/fast-types.mjs' ||
        path === 'tooling/maintainers/instructions.mjs' ||
        path === 'tsconfig.architecture.json',
    )
  return digest(
    [
      ...controls,
      'tooling/maintainers/dependency-policy.ts',
      'tooling/maintainers/dependency-policy.test.mjs',
      'tooling/maintainers/quality-workflow.test.mjs',
      '.dependency-cruiser.cjs',
      '.dependency-cruiser-runtime.cjs',
      'tooling/maintainers/native-imports.json',
      'tooling/maintainers/fast-architecture.mjs',
      'tooling/maintainers/workspace-boundaries.test.mjs',
      'tooling/maintainers/verification.test.mjs',
      'tooling/maintainers/affected.test.mjs',
      'vite.config.ts',
      'tsconfig.json',
      'docs/quality-gates.md',
      'package.json',
    ],
    commit ? (file) => execFileSync('git', ['show', commit + ':' + file]) : read,
  )
}

// Read only Git objects. Run this from the trusted main checkout before every merge.
export function verifyCommit(commit: string, approval: string | undefined) {
  if (!commit || policyDigest(commit) !== approval) throw Error('Unapproved candidate policy')
}

export function parseAudit({ status, stdout, stderr }: Audit): Finding[] {
  if (stderr || (status !== 0 && status !== 1)) throw Error('Audit execution failed')
  const report = JSON.parse(stdout)
  if (!report || typeof report !== 'object' || Array.isArray(report))
    throw Error('Invalid audit report')
  const findings: Finding[] = []
  for (const [name, entries] of Object.entries(report)) {
    if (!name || !Array.isArray(entries) || !entries.length) throw Error('Invalid advisory list')
    for (const item of entries) {
      if (
        !Number.isSafeInteger(item?.id) ||
        typeof item.title !== 'string' ||
        !item.title ||
        typeof item.vulnerable_versions !== 'string' ||
        !item.vulnerable_versions ||
        !['low', 'moderate', 'medium', 'high', 'critical'].includes(item.severity) ||
        typeof item.url !== 'string' ||
        !/^https:\/\/github\.com\/advisories\/GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/.test(
          item.url,
        )
      )
        throw Error('Invalid advisory')
      findings.push({
        package: name,
        advisory: item.url.split('/').at(-1)!,
        severity: item.severity,
      })
    }
  }
  if (status !== Number(findings.length > 0)) throw Error('Audit exit status contradicts report')
  return findings
}

export function evaluate(
  findings: Finding[],
  mode: Mode,
  workspace: boolean,
  approval: string | undefined,
  fingerprint: string,
  now: number,
) {
  if (mode === 'integration' && approval !== policyDigest())
    throw Error('Independent policy approval required')
  const inherited = workspace && fingerprint === dep1.exposure
  if (
    inherited &&
    !dep1.advisories.every((id) =>
      findings.some(
        (f) =>
          f.package === dep1.package &&
          f.advisory === id &&
          ['high', 'critical'].includes(f.severity),
      ),
    )
  )
    throw Error('Incomplete audit for the reviewed lockfile')
  return findings.filter((f) => {
    if (f.severity !== 'high') return f.severity === 'critical'
    const accepted =
      mode === 'integration' &&
      inherited &&
      dep1.scope === 'development-only' &&
      f.package === dep1.package &&
      dep1.advisories.includes(f.advisory) &&
      now >= Date.parse(dep1.approved) &&
      now < Date.parse(dep1.expires)
    if (accepted) console.log('DEP-1 accepted for development', f.advisory, 'until', dep1.expires)
    return !accepted
  })
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === 'digest') console.log(policyDigest(process.argv[3]))
  else if (mode === 'verify-commit')
    verifyCommit(process.argv[3]!, process.env.APPROVED_POLICY_SHA256)
  else {
    if (mode !== 'integration' && mode !== 'release') throw Error('Expected integration or release')
    for (const cwd of ['.', '.github/clients']) {
      const result = spawnSync('bun', ['audit', '--json'], {
        cwd,
        encoding: 'utf8',
        timeout: 90000,
        maxBuffer: 8 * 1024 * 1024,
      })
      console.log('Raw audit', cwd, result.status, JSON.stringify(result.stdout))
      if (result.stderr) console.error(JSON.stringify(result.stderr))
      try {
        if (result.error) throw result.error
        const findings = parseAudit(result)
        for (const f of findings) {
          if (['low', 'moderate', 'medium'].includes(f.severity))
            console.log(
              'Non-blocking, assess reachability before merge',
              f.package,
              f.advisory,
              f.severity,
            )
        }
        const blocked = evaluate(
          findings,
          mode,
          cwd === '.',
          process.env.APPROVED_POLICY_SHA256,
          cwd === '.' ? exposure() : '',
          Date.now(),
        )
        console.log('Decision', cwd, mode, { findings: findings.length, blocked })
        if (blocked.length) process.exitCode = 1
      } catch (error) {
        console.error('Audit blocked', cwd, error)
        process.exitCode = 1
      }
    }
  }
}
