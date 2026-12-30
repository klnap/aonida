import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { inspectInstalledDependencies, decideInstalledAudit, npmBulkPayload } from './consumer-dependencies.mjs'

const run = promisify(execFile)
const registry = 'https://registry.npmjs.org'
const lockNames = { bun: 'bun.lock', npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

async function advisoryReport(graph, publicNames) {
  const payload = npmBulkPayload(graph)
  if (!Object.keys(payload).length || Object.keys(payload).some(name => !publicNames.has(name)))
    throw new Error('Unconfirmed public dependency')
  const response = await fetch(registry + '/-/npm/v1/security/advisories/bulk', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error('Advisory service unavailable')
  return { source: 'npm-bulk', outcome: 'answered', httpStatus: response.status, payload, body: await response.json() }
}

async function bunReport({ cwd, env }) {
  // The installation registry is read-only and has no advisory endpoint.
  const result = await run('bun', ['audit', '--json'], {
    cwd, env: { PATH: env.PATH, HOME: cwd, npm_config_registry: registry, BUN_CONFIG_REGISTRY: registry },
    timeout: 90_000, maxBuffer: 8 << 20,
  }).then(output => ({ ...output, code: 0 }), error => error)
  return { source: 'bun', outcome: 'answered', exitCode: result.code, stdout: result.stdout, stderr: result.stderr }
}

export async function auditConsumer(manager, options, packages, publicNames, packageManagerVersion) {
  const { cwd } = options
  const lockfilePath = join(cwd, lockNames[manager])
  const artifacts = [...packages].map(([name, { manifest, archive }]) => ({
    name, version: manifest.version, archiveSha256: digest(archive),
  }))
  const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
  const roots = Object.keys(manifest.dependencies).map(name => ({
    name, role: name === 'aonida' || name === '@aonida/sdk' ? 'runtime'
      : name === 'create-aonida' || name === '@t3-oss/env-core' ? 'starter' : 'test-only',
  }))
  const input = { consumerRoot: cwd, packageManager: manager, packageManagerVersion, lockfilePath, artifacts, roots }
  const graph = inspectInstalledDependencies(input)
  const decisions = []
  if (graph.status === 'complete') {
    try {
      const reports = [await advisoryReport(graph, publicNames)]
      if (manager === 'bun') reports.push(await bunReport(options))
      const after = inspectInstalledDependencies(input)
      if (JSON.stringify(graph) !== JSON.stringify(after)) throw new Error('Consumer changed during audit')
      for (const report of reports) {
        const audit = { ...report, lockDigest: graph.lock.sha256 }
        decisions.push({ source: audit.source, ...decideInstalledAudit({ graph, audit }) })
      }
      if (manager === 'bun' && decisions.every(result => result.decision !== 'unverified') &&
          !isDeepStrictEqual(decisions[0].findings, decisions[1].findings))
        decisions.push({ decision: 'unverified', reasons: ['AUDIT_SOURCE_CONTRADICTION'] })
    } catch { decisions.push({ decision: 'unverified', reasons: ['audit-unavailable'] }) }
  }
  const passed = decisions.length > 0 && decisions.every(result => result.decision === 'pass')
  return { graph, decisions, passed }
}
