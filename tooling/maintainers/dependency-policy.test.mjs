import { globSync, readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'
import {
  verifyCommit,
  dep1,
  evaluate,
  exposure,
  parseAudit,
  policyDigest,
} from './dependency-policy.ts'

const raw = (report, status = 1) => ({ status, stdout: JSON.stringify(report), stderr: '' })
const item = (id, severity = 'high') => ({
  id: 1,
  title: 'Test advisory',
  severity,
  vulnerable_versions: '<4.1.0',
  url: 'https://github.com/advisories/' + id,
})
const known = parseAudit(raw({ domutils: dep1.advisories.map((id) => item(id)) }))
const approved = policyDigest()
const before = Date.parse('2027-01-09T22:59:59Z')
const decide = (findings, options = {}) =>
  evaluate(
    findings,
    options.mode ?? 'integration',
    options.workspace ?? true,
    options.approval ?? approved,
    options.graph ?? dep1.exposure,
    options.now ?? before,
  )

test('only the independently reviewed development exposure is eligible until Warsaw midnight', () => {
  expect(decide(known)).toEqual([])
  expect(decide(known, { mode: 'release' })).toEqual(known)
  expect(decide(known, { now: before + 1000 })).toEqual(known)
  expect(decide(known, { now: Date.parse('2026-12-25') })).toEqual(known)
  expect(decide(known, { workspace: false })).toEqual(known)
  expect(() => decide(known, { approval: 'changed-by-pr' })).toThrow(/approval/)
  expect(() => evaluate([], 'integration', true, undefined, '', before)).toThrow(/approval/)
})

test('new High, Critical and different package names cannot share an acceptance', () => {
  for (const finding of [
    { ...known[0], advisory: 'GHSA-abcd-efgh-ijkl' },
    { ...known[1], severity: 'critical' },
    { ...known[0], package: 'other' },
  ])
    expect(decide([...known, finding])).toEqual([finding])
  expect(
    decide(
      [
        { ...known[0], severity: 'moderate' },
        { ...known[1], severity: 'low' },
      ],
      { graph: 'other' },
    ),
  ).toEqual([])
})

test('version, path or exposure changes invalidate the lock and source fingerprint', () => {
  const graph = exposure()
  for (const change of ['domutils@3.2.3', 'another-parent -> domutils@3.2.2']) {
    const changed = exposure((file) =>
      file === 'bun.lock' ? Buffer.from(change) : readFileSync(file),
    )
    expect(changed).not.toBe(graph)
    expect(decide(known, { graph: changed })).toEqual(known)
  }
  expect(dep1.chain.at(-1)).toBe(dep1.package + '@' + dep1.version)
})

test('errors, incomplete findings and unfamiliar responses fail closed', () => {
  expect(parseAudit(raw({}, 0))).toEqual([])
  expect(() => decide(known.slice(1))).toThrow(/Incomplete/)
  for (const invalid of [
    raw({}),
    raw({}, null),
    raw([], 0),
    raw({ error: 'unavailable' }),
    raw({ a: [] }),
    raw({ a: [{}] }),
    raw({ a: [item(dep1.advisories[0], 'unknown')] }),
    raw({ a: [item(dep1.advisories[0])] }, 0),
    { ...raw({}, 0), stderr: 'timeout' },
    { ...raw({}, 0), stdout: '' },
  ])
    expect(() => parseAudit(invalid)).toThrow()
})

test('all publishable workspaces enforce the strict release entry point', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
  expect(scripts['check:release']).toMatch(/^bun run check:dependencies && bun run check:ci &&/)
  expect(scripts['check:dependencies']).toBe(
    'node tooling/maintainers/dependency-policy.ts release',
  )
  for (const dir of ['aonida', 'sdk', 'create-aonida']) {
    const pkg = JSON.parse(readFileSync('packages/' + dir + '/package.json', 'utf8'))
    expect(pkg.scripts.prepublishOnly).toBe('cd ../.. && bun run check:release')
  }
})

test('trusted pre-merge verification cannot accept a substituted policy or ref', () => {
  expect(() => verifyCommit('HEAD', approved)).toThrow(/full commit/)
  expect(() => verifyCommit('', approved)).toThrow(/Unapproved/)
})

test('workspace scripts and architecture gates require independent policy review', () => {
  const { workspaces } = JSON.parse(readFileSync('package.json', 'utf8'))
  const files = globSync(workspaces.map((root) => root + '/package.json'))
  expect(files).toContain('apps/playground/package.json')
  for (const file of [
    ...files,
    '.dependency-cruiser.cjs',
    '.dependency-cruiser-runtime.cjs',
    'tooling/maintainers/native-imports.json',
    'tooling/maintainers/fast-architecture.mjs',
    'tooling/maintainers/workspace-boundaries.test.mjs',
    'tooling/maintainers/verification.test.mjs',
    'tooling/maintainers/affected.test.mjs',
    'vite.config.ts',
    'tsconfig.json',
  ]) {
    const changed = policyDigest(undefined, (path) =>
      path === file ? Buffer.from('{"nx":{"includedScripts":[]}}') : readFileSync(path),
    )
    expect(changed, file).not.toBe(approved)
  }
})
