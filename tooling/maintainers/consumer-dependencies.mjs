import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const packageManagers = new Set(['bun', 'npm', 'pnpm', 'yarn'])
const roles = new Set(['runtime', 'starter', 'test-only'])
const lockfiles = { bun: 'bun.lock', npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }
const packageName = /^(?:@[a-z0-9._-]+\/[a-z0-9._-]+|[a-z0-9._-]+)$/i
const advisoryId = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/
const digestPattern = /^[a-f0-9]{64}$/

export const knownAdvisories = Object.freeze([
  Object.freeze({ package: 'domutils', version: '3.2.2', advisory: 'GHSA-42h4-gpjh-8xhf', severity: 'high' }),
  Object.freeze({ package: 'domutils', version: '3.2.2', advisory: 'GHSA-67qx-9g9r-35qr', severity: 'high' }),
])

const safeReason = (code) => ({ status: 'unverified', reasons: [code] })
const hash = (value) => createHash('sha256').update(value).digest('hex')
const rel = (root, path) => relative(root, path).split(sep).join('/')
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function safePackagePath(value) {
  if (typeof value !== 'string' || !packageName.test(value)) return false
  return !value.split('/').some(part => part === '.' || part === '..')
}

function readPackage(consumerRoot, path) {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() && !stat.isSymbolicLink()) return undefined
    const file = realpathSync(path)
    if (!file.startsWith(consumerRoot + sep) || !lstatSync(file).isFile()) return undefined
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    if (!safePackagePath(manifest.name) || typeof manifest.version !== 'string' || !manifest.version) return undefined
    return { manifest, path: dirname(file) }
  } catch { return undefined }
}

function resolvedPackage(consumerRoot, fromDirectory, dependency) {
  if (!safePackagePath(dependency)) return undefined
  const segments = dependency.split('/')
  // Start at the physical package directory so pnpm sibling links resolve like Node.
  for (let directory = fromDirectory; directory.startsWith(consumerRoot + sep); directory = dirname(directory)) {
    if (directory.endsWith(sep + 'node_modules')) continue
    const found = readPackage(consumerRoot, join(directory, 'node_modules', ...segments, 'package.json'))
    if (found) return found
  }
  return installedPackage(consumerRoot, dependency)
}

function installedPackage(consumerRoot, name) {
  return readPackage(consumerRoot, join(consumerRoot, 'node_modules', ...name.split('/'), 'package.json'))
}

function normalizeManifestDependencies(manifest) {
  const dependencies = []
  for (const [kind, field, optional] of [
    ['runtime', 'dependencies', false],
    ['optional', 'optionalDependencies', true],
    ['peer', 'peerDependencies', Boolean],
  ]) {
    const values = manifest[field]
    if (values === undefined) continue
    if (!plainObject(values)) return undefined
    for (const [name, range] of Object.entries(values)) {
      if (!safePackagePath(name) || typeof range !== 'string' || !range) return undefined
      const peerOptional = kind === 'peer' && manifest.peerDependenciesMeta?.[name]?.optional === true
      dependencies.push({ name, range, kind, optional: typeof optional === 'function' ? peerOptional : optional })
    }
  }
  return dependencies
}

// Use the pinned workspace runtime for npm ranges. Keep all package data on stdin.
function satisfiesRanges(pairs) {
  if (!pairs.length) return []
  const output = execFileSync('bun', ['-e',
    'const pairs = JSON.parse(await Bun.stdin.text()); console.log(JSON.stringify(pairs.map(([version, range]) => Bun.semver.satisfies(version, range))))',
  ], { input: JSON.stringify(pairs), encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'] })
  const results = JSON.parse(output)
  if (!Array.isArray(results) || results.length !== pairs.length || results.some(value => typeof value !== 'boolean'))
    throw new Error('RANGE_CHECK_UNAVAILABLE')
  return results
}

/** Read the generated consumer lock and the exact installed dependency paths. */
export function inspectInstalledDependencies({ consumerRoot, packageManager, packageManagerVersion, lockfilePath, artifacts = [], roots = [] } = {}) {
  if (!packageManagers.has(packageManager)) return safeReason('PACKAGE_MANAGER_UNSUPPORTED')
  if (typeof consumerRoot !== 'string' || !consumerRoot || !Array.isArray(artifacts) || !Array.isArray(roots))
    return safeReason('INVALID_INSPECTION_INPUT')
  let root
  try {
    const stat = lstatSync(consumerRoot)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return safeReason('CONSUMER_ROOT_UNSAFE')
    root = realpathSync(consumerRoot)
  } catch { return safeReason('CONSUMER_ROOT_UNAVAILABLE') }
  if (!roots.length || roots.some(item => !plainObject(item) || !safePackagePath(item.name) || !roles.has(item.role)))
    return safeReason('ROOTS_INVALID')
  if (artifacts.some(item => !plainObject(item) || !safePackagePath(item.name) || typeof item.version !== 'string' ||
      !item.version || !digestPattern.test(item.archiveSha256))) return safeReason('ARTIFACTS_INVALID')
  if (packageManagerVersion !== undefined && (typeof packageManagerVersion !== 'string' || !packageManagerVersion))
    return safeReason('PACKAGE_MANAGER_VERSION_INVALID')

  const lockPath = lockfilePath === undefined ? lockfiles[packageManager] : lockfilePath
  if (typeof lockPath !== 'string' || !lockPath) return safeReason('LOCKFILE_PATH_INVALID')
  const absoluteLock = isAbsolute(lockPath) ? resolve(lockPath) : resolve(root, lockPath)
  const lockRelative = rel(root, absoluteLock)
  if (lockRelative.startsWith('../') || lockRelative === '..') return safeReason('LOCKFILE_OUTSIDE_CONSUMER')
  let lock
  try {
    const info = lstatSync(absoluteLock)
    if (!info.isFile() || info.isSymbolicLink()) return safeReason('LOCKFILE_UNSAFE')
    lock = { path: lockRelative, sha256: hash(readFileSync(absoluteLock)) }
  } catch { return safeReason('LOCKFILE_MISSING') }

  const packages = new Map()
  const edges = new Map()
  const reasons = new Set()
  const queue = []
  const rootsNormalized = []
  for (const item of roots) {
    const installed = installedPackage(root, item.name)
    if (!installed || installed.manifest.name !== item.name) {
      reasons.add('ROOT_NOT_INSTALLED')
      continue
    }
    const record = { name: installed.manifest.name, version: installed.manifest.version, path: rel(root, installed.path), roles: new Set([item.role]) }
    packages.set(record.path, record)
    queue.push({ record, manifest: installed.manifest, role: item.role })
    rootsNormalized.push({ name: record.name, version: record.version, path: record.path, role: item.role })
  }
  for (const artifact of artifacts) {
    const installed = installedPackage(root, artifact.name)
    if (!installed || installed.manifest.version !== artifact.version) reasons.add('ARTIFACT_NOT_INSTALLED_AT_CANDIDATE_VERSION')
  }

  const visited = new Set()
  while (queue.length) {
    const { record, manifest, role } = queue.shift()
    const visitKey = record.path + '\0' + role
    if (visited.has(visitKey)) continue
    visited.add(visitKey)
    const dependencies = normalizeManifestDependencies(manifest)
    if (!dependencies) { reasons.add('PACKAGE_DEPENDENCY_METADATA_INVALID'); continue }
    for (const dependency of dependencies) {
      const found = resolvedPackage(root, resolve(root, record.path), dependency.name)
      if (!found) {
        if (!dependency.optional) reasons.add('REACHABLE_DEPENDENCY_MISSING')
        continue
      }
      if (found.manifest.name !== dependency.name) { reasons.add('PACKAGE_NAME_MISMATCH'); continue }
      const toPath = rel(root, found.path)
      const next = packages.get(toPath) ?? { name: found.manifest.name, version: found.manifest.version, path: toPath, roles: new Set() }
      next.roles.add(role)
      packages.set(toPath, next)
      const edgeKey = `${record.path}\0${toPath}\0${dependency.name}\0${role}`
      edges.set(edgeKey, { fromPath: record.path, toPath, name: dependency.name, range: dependency.range,
        kind: dependency.kind, role })
      queue.push({ record: next, manifest: found.manifest, role })
    }
  }

  const packageRows = [...packages.values()].map(item => ({ ...item, roles: [...item.roles].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.path.localeCompare(b.path))
  const edgeRows = [...edges.values()].sort((a, b) => a.fromPath.localeCompare(b.fromPath) || a.toPath.localeCompare(b.toPath) || a.role.localeCompare(b.role))
  try {
    const pairs = edgeRows.map(edge => [packages.get(edge.toPath).version, edge.range])
    if (satisfiesRanges(pairs).includes(false)) reasons.add('DEPENDENCY_VERSION_MISMATCH')
  } catch { reasons.add('RANGE_CHECK_UNAVAILABLE') }
  const targets = {}
  for (const item of packageRows) {
    if (item.name !== 'domutils') continue
    const target = targets.domutils ??= []
    let version = target.find(value => value.version === item.version)
    if (!version) target.push(version = { version: item.version, paths: [], roles: [] })
    version.paths.push(item.path)
    version.roles = [...new Set([...version.roles, ...item.roles])].sort()
  }
  for (const versions of Object.values(targets)) {
    versions.sort((a, b) => a.version.localeCompare(b.version))
    for (const item of versions) item.paths.sort()
  }
  const normalizedArtifacts = artifacts.map(item => ({ ...item,
    installedPaths: packageRows.filter(row => row.name === item.name && row.version === item.version).map(row => row.path).sort() }))
  if (normalizedArtifacts.some(item => item.installedPaths.length === 0)) reasons.add('ARTIFACT_NOT_REACHABLE')
  const graph = {
    status: reasons.size ? 'unverified' : 'complete', packageManager,
    ...(packageManagerVersion ? { packageManagerVersion } : {}), lock, roots: rootsNormalized,
    artifacts: normalizedArtifacts, packages: packageRows, edges: edgeRows, targets,
    reasons: [...reasons].sort(),
  }
  return graph
}

/** Exact package-name/version set submitted to npm's bulk advisory endpoint. */
export function npmBulkPayload(graph) {
  if (graph?.status !== 'complete') return undefined
  const local = new Set((graph.artifacts ?? []).map(item => `${item.name}\0${item.version}`))
  const result = Object.create(null)
  for (const item of graph.packages ?? []) {
    if (local.has(`${item.name}\0${item.version}`)) continue
    const versions = result[item.name] ??= new Set()
    versions.add(item.version)
  }
  return Object.fromEntries(Object.keys(result).sort().map(name => [name, [...result[name]].sort()]))
}

function normalizedPayload(value) {
  if (!plainObject(value)) return undefined
  const entries = []
  for (const name of Object.keys(value).sort()) {
    const versions = value[name]
    if (!safePackagePath(name) || !Array.isArray(versions) ||
        versions.some(version => typeof version !== 'string' || !version)) return undefined
    entries.push([name, [...new Set(versions)].sort()])
  }
  return JSON.stringify(Object.fromEntries(entries))
}

function parseAdvisoryResponse(body, graph) {
  if (!plainObject(body)) throw new Error('AUDIT_REPORT_INVALID')
  const installed = new Map()
  for (const item of graph.packages) {
    const rows = installed.get(item.name) ?? []
    rows.push(item)
    installed.set(item.name, rows)
  }
  const findings = []
  for (const [name, entries] of Object.entries(body)) {
    if (!safePackagePath(name) || !Array.isArray(entries) || !entries.length) throw new Error('AUDIT_ADVISORY_LIST_INVALID')
    const resolved = installed.get(name) ?? []
    if (!resolved.length) throw new Error('AUDIT_PACKAGE_NOT_IN_GRAPH')
    for (const advisory of entries) {
      const idFromUrl = typeof advisory?.url === 'string' ? advisory.url.split('/').at(-1) : undefined
      const id = advisoryId.test(idFromUrl ?? '') ? idFromUrl : undefined
      const severity = advisory?.severity === 'medium' ? 'moderate' : advisory?.severity
      if (!id || !['low', 'moderate', 'high', 'critical'].includes(severity) ||
          typeof advisory.title !== 'string' || !advisory.title ||
          typeof advisory.vulnerable_versions !== 'string' || !advisory.vulnerable_versions ||
          advisory.name !== undefined && advisory.name !== name) throw new Error('AUDIT_ADVISORY_INVALID')
      const matches = satisfiesRanges(resolved.map(item => [item.version, advisory.vulnerable_versions]))
      const affected = resolved.filter((_, index) => matches[index])
      if (!affected.length) throw new Error('AUDIT_VERSION_CONTRADICTION')
      findings.push({ package: name, advisory: id, severity,
        versions: [...new Set(affected.map(item => item.version))].sort(),
        paths: [...new Set(affected.map(item => item.path))].sort(),
        roles: [...new Set(affected.flatMap(item => item.roles))].sort(),
      })
    }
  }
  return findings.sort((a, b) => a.package.localeCompare(b.package) || a.advisory.localeCompare(b.advisory))
}

/** Evaluate only sanitized advisories tied to the exact generated consumer lock and graph. */
export function decideInstalledAudit({ graph, audit } = {}) {
  const reasons = new Set()
  if (graph?.status !== 'complete') reasons.add('INSTALLED_GRAPH_UNVERIFIED')
  if (!plainObject(audit) || !['bun', 'npm-bulk'].includes(audit.source) || !['answered', 'failed'].includes(audit.outcome))
    return { decision: 'unverified', findings: [], reasons: ['AUDIT_INPUT_INVALID'] }
  if (audit.outcome !== 'answered') reasons.add('AUDIT_SOURCE_FAILED')
  if (audit.lockDigest !== graph?.lock?.sha256) reasons.add('AUDIT_LOCK_MISMATCH')
  let findings = []
  try {
    if (audit.source === 'bun') {
      if (![0, 1].includes(audit.exitCode) || typeof audit.stdout !== 'string' || typeof audit.stderr !== 'string')
        throw new Error('AUDIT_EXECUTION_INVALID')
      if (audit.stderr) throw new Error('AUDIT_STDERR_PRESENT')
      const body = JSON.parse(audit.stdout)
      findings = parseAdvisoryResponse(body, graph)
      if (audit.exitCode !== Number(findings.length > 0)) throw new Error('AUDIT_STATUS_CONTRADICTION')
    } else {
      if (audit.httpStatus !== 200 || !plainObject(audit.body) || !plainObject(audit.payload)) throw new Error('AUDIT_SOURCE_UNAVAILABLE')
      const expectedPayload = npmBulkPayload(graph)
      if (!expectedPayload || normalizedPayload(audit.payload) !== normalizedPayload(expectedPayload)) throw new Error('AUDIT_PAYLOAD_MISMATCH')
      findings = parseAdvisoryResponse(audit.body, graph)
    }
  } catch (error) {
    reasons.add(error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message) ? error.message : 'AUDIT_REPORT_INVALID')
  }
  for (const known of knownAdvisories) {
    const affected = graph?.packages?.some(item => item.name === known.package && item.version === known.version)
    if (!affected) continue
    if (!findings.some(item => item.package === known.package && item.advisory === known.advisory &&
      item.severity === known.severity && item.versions.includes(known.version)))
      reasons.add('KNOWN_ADVISORY_COVERAGE_INCOMPLETE')
  }
  if (reasons.size) return { decision: 'unverified', findings, reasons: [...reasons].sort() }
  const blocked = findings.some(item => ['high', 'critical'].includes(item.severity))
  return { decision: blocked ? 'blocked' : 'pass', findings, reasons: [] }
}
