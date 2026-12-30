import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import {
  decideInstalledAudit,
  inspectInstalledDependencies,
  knownAdvisories,
  npmBulkPayload,
} from './consumer-dependencies.mjs'

const candidate = { name: 'aonida', version: '9.0.0', archiveSha256: 'a'.repeat(64) }
const advisory = (id) => ({
  name: 'domutils', id: 1, title: 'Known advisory', severity: 'high', vulnerable_versions: '<4.1.0',
  url: 'https://github.com/advisories/' + id,
})

function packageAt(root, path, name, version, dependencies = {}) {
  const directory = join(root, path)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, version, dependencies }))
}

function fixture(nested = true) {
  const root = mkdtempSync(join(tmpdir(), 'aonida-installed-graph-'))
  writeFileSync(join(root, 'bun.lock'), 'lock fixture\n')
  packageAt(root, 'node_modules/aonida', 'aonida', candidate.version,
    nested ? { 'react-email': '^6.11.19', domutils: '^4.1.2' } : { domutils: '^4.1.2' })
  packageAt(root, 'node_modules/domutils', 'domutils', '4.1.2')
  if (nested) {
    packageAt(root, 'node_modules/react-email', 'react-email', '6.11.19', { '@react-email/render': '^2.3.1' })
    packageAt(root, 'node_modules/react-email/node_modules/@react-email/render', '@react-email/render', '2.3.1', { 'html-to-text': '^10.0.1' })
    packageAt(root, 'node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text', 'html-to-text', '10.0.1', { htmlparser2: '^10.1.0' })
    packageAt(root, 'node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text/node_modules/htmlparser2', 'htmlparser2', '10.1.0', { domutils: '^3.2.2' })
    packageAt(root, 'node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text/node_modules/htmlparser2/node_modules/domutils', 'domutils', '3.2.2')
  }
  const graph = inspectInstalledDependencies({
    consumerRoot: root, packageManager: 'bun', packageManagerVersion: '1.4.5',
    artifacts: [candidate], roots: [{ name: 'aonida', role: 'runtime' }],
  })
  return { root, graph }
}

function npmAudit(graph, body, payload = npmBulkPayload(graph), overrides = {}) {
  return decideInstalledAudit({ graph, audit: {
    source: 'npm-bulk', outcome: 'answered', httpStatus: 200,
    lockDigest: graph.lock.sha256, payload, body, ...overrides,
  } })
}

test('resolves exact nested copies and paths while excluding exact local candidates from npm audit input', () => {
  const { root, graph } = fixture()
  try {
    expect(graph.status).toBe('complete')
    expect(graph.packageManager).toBe('bun')
    expect(graph.packageManagerVersion).toBe('1.4.5')
    expect(graph.lock.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(graph.artifacts[0].installedPaths).toEqual(['node_modules/aonida'])
    expect(graph.targets.domutils).toEqual([
      { version: '3.2.2', paths: ['node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text/node_modules/htmlparser2/node_modules/domutils'], roles: ['runtime'] },
      { version: '4.1.2', paths: ['node_modules/domutils'], roles: ['runtime'] },
    ])
    const payload = npmBulkPayload(graph)
    expect(payload.aonida).toBeUndefined()
    expect(payload.domutils).toEqual(['3.2.2', '4.1.2'])
    expect(graph.edges.some(edge => edge.name === 'domutils' && edge.kind === 'runtime')).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('blocks a known high nested version and reports only its affected path', () => {
  const { root, graph } = fixture()
  try {
    const result = npmAudit(graph, { domutils: knownAdvisories.map(item => advisory(item.advisory)) })
    expect(result.decision).toBe('blocked')
    expect(result.findings).toHaveLength(2)
    expect(result.findings.map(({ versions, paths, roles }) => ({ versions, paths, roles }))).toEqual([
      {
        versions: ['3.2.2'],
        paths: ['node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text/node_modules/htmlparser2/node_modules/domutils'],
        roles: ['runtime'],
      },
      {
        versions: ['3.2.2'],
        paths: ['node_modules/react-email/node_modules/@react-email/render/node_modules/html-to-text/node_modules/htmlparser2/node_modules/domutils'],
        roles: ['runtime'],
      },
    ])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('passes a complete clean npm response and keeps lower findings visible', () => {
  const { root, graph } = fixture(false)
  try {
    expect(npmAudit(graph, {}).decision).toBe('pass')
    const warning = { domutils: [{ ...advisory('GHSA-1111-2222-3333'), severity: 'moderate', vulnerable_versions: '<5' }] }
    const result = npmAudit(graph, warning)
    for (const vulnerable_versions of ['garbage', '   ', '<5 ||']) {
      const malformed = { domutils: [{ ...warning.domutils[0], vulnerable_versions }] }
      expect(npmAudit(graph, malformed).decision).toBe('unverified')
    }
    expect(result.decision).toBe('pass')
    expect(result.findings[0]).toMatchObject({ package: 'domutils', severity: 'moderate', versions: ['4.1.2'] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('requires complete known-advisory coverage for a reachable affected version', () => {
  const { root, graph } = fixture()
  try {
    const incomplete = npmAudit(graph, { domutils: [advisory(knownAdvisories[0].advisory)] })
    expect(incomplete).toMatchObject({ decision: 'unverified', reasons: ['KNOWN_ADVISORY_COVERAGE_INCOMPLETE'] })
    expect(npmAudit(graph, {}, undefined, { lockDigest: '0'.repeat(64) }).decision).toBe('unverified')
    expect(npmAudit(graph, {}, { domutils: ['3.2.2'] }).reasons).toContain('AUDIT_PAYLOAD_MISMATCH')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('fails closed on unavailable, malformed and contradictory audit responses', () => {
  const { root, graph } = fixture(false)
  try {
    expect(npmAudit(graph, {}, undefined, { outcome: 'failed' })).toMatchObject({ decision: 'unverified', reasons: ['AUDIT_SOURCE_FAILED'] })
    expect(npmAudit(graph, {}, undefined, { httpStatus: 503 }).reasons).toContain('AUDIT_SOURCE_UNAVAILABLE')
    expect(npmAudit(graph, { domutils: [] }).reasons).toContain('AUDIT_ADVISORY_LIST_INVALID')
    const bun = (exitCode, stdout, stderr = '') => decideInstalledAudit({ graph, audit: {
      source: 'bun', outcome: 'answered', exitCode, stdout: JSON.stringify(stdout), stderr, lockDigest: graph.lock.sha256,
    } })
    expect(bun(0, {})).toMatchObject({ decision: 'pass' })
    expect(bun(1, {})).toMatchObject({ decision: 'unverified', reasons: ['AUDIT_STATUS_CONTRADICTION'] })
    expect(bun(0, {}, 'audit failed')).toMatchObject({ decision: 'unverified', reasons: ['AUDIT_STDERR_PRESENT'] })
    const { root: nestedRoot, graph: nestedGraph } = fixture()
    try {
      const report = { domutils: knownAdvisories.map(item => advisory(item.advisory)) }
      const result = decideInstalledAudit({ graph: nestedGraph, audit: {
        source: 'bun', outcome: 'answered', exitCode: 1, stdout: JSON.stringify(report), stderr: '',
        lockDigest: nestedGraph.lock.sha256,
      } })
      expect(result.decision).toBe('blocked')
    } finally { rmSync(nestedRoot, { recursive: true, force: true }) }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('unverified package graphs cannot produce a passing audit decision', () => {
  const { root } = fixture(false)
  try {
    const graph = inspectInstalledDependencies({ consumerRoot: root, packageManager: 'bun',
      artifacts: [candidate], roots: [{ name: 'missing', role: 'starter' }] })
    expect(graph).toMatchObject({ status: 'unverified' })
    expect(graph.reasons).toContain('ROOT_NOT_INSTALLED')
    expect(npmAudit(graph, {}).decision).toBe('unverified')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('resolves pnpm sibling links from the physical package directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'installed-pnpm-'))
  try {
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n')
    const store = 'node_modules/.pnpm/aonida@9.0.0/node_modules'
    packageAt(root, store + '/aonida', 'aonida', candidate.version, { domutils: '^3.2.2' })
    packageAt(root, store + '/domutils', 'domutils', '3.2.2')
    symlinkSync(join(root, store, 'aonida'), join(root, 'node_modules/aonida'), 'junction')
    const graph = inspectInstalledDependencies({ consumerRoot: root, packageManager: 'pnpm',
      artifacts: [candidate], roots: [{ name: 'aonida', role: 'runtime' }] })
    expect(graph.status).toBe('complete')
    expect(graph.targets.domutils[0].paths).toEqual([store + '/domutils'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a matching peer range cannot conceal an incompatible runtime dependency', () => {
  const { root } = fixture(false)
  try {
    writeFileSync(join(root, 'node_modules/aonida/package.json'), JSON.stringify({
      name: candidate.name, version: candidate.version,
      dependencies: { domutils: '^3' }, peerDependencies: { domutils: '*' },
    }))
    const graph = inspectInstalledDependencies({ consumerRoot: root, packageManager: 'bun',
      artifacts: [candidate], roots: [{ name: 'aonida', role: 'runtime' }] })
    expect(graph.reasons).toContain('DEPENDENCY_VERSION_MISMATCH')
    expect(graph.edges).toHaveLength(2)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test.each(['^3.2.2', '<1 ||'])('a clean hoisted version cannot satisfy an incompatible or malformed range: %s', range => {
  const { root } = fixture(false)
  try {
    packageAt(root, 'node_modules/aonida', 'aonida', candidate.version, { domutils: range })
    const graph = inspectInstalledDependencies({ consumerRoot: root, packageManager: 'bun',
      artifacts: [candidate], roots: [{ name: 'aonida', role: 'runtime' }] })
    expect(graph.reasons).toContain('DEPENDENCY_VERSION_MISMATCH')
    expect(npmAudit(graph, {}).decision).toBe('unverified')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('matches new advisories to vulnerable copies only and rejects contradictory evidence', () => {
  const { root, graph } = fixture()
  try {
    const reports = knownAdvisories.map(item => advisory(item.advisory))
    const extra = { ...advisory('GHSA-1111-2222-3333'), vulnerable_versions: '^4.1.0' }
    const result = npmAudit(graph, { domutils: [...reports, extra] })
    expect(result.findings.find(item => item.advisory === 'GHSA-1111-2222-3333')?.versions).toEqual(['4.1.2'])
    const invalid = { ...extra, vulnerable_versions: '<2' }
    expect(npmAudit(graph, { domutils: [...reports, invalid] }).decision).toBe('unverified')
    const contradictory = [{ ...reports[0], vulnerable_versions: '^4.1.0' }, ...reports.slice(1)]
    expect(npmAudit(graph, { domutils: contradictory })).toMatchObject({
      decision: 'unverified', reasons: ['KNOWN_ADVISORY_COVERAGE_INCOMPLETE'],
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
