import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import type { PublicQuerySchema } from '@aonida/sdk/contracts'

export const publicContractFormat = 'aonida.public-contract'
export const publicContractVersion = 2
const maxCapabilities = 512
const maxSnapshotBytes = 128 * 1024
const filterOperators = new Set(['equals', 'notEquals', 'in', 'contains', 'startsWith', 'endsWith', 'gt', 'gte', 'lt', 'lte', 'exists'])

export interface PublicContractCapability {
  path: string
  type: string
  dataType: string
  relationTo?: string
  hasMany?: boolean
  selectable: true
  filters: string[]
  sortable: boolean
}

export interface PublicContractBaseline {
  format: typeof publicContractFormat
  version: typeof publicContractVersion
  project: string
  projectIdentity: string
  frameworkVersion: string | null
  model: string
  modelAvailable: boolean
  capabilities: PublicContractCapability[]
  unassessed: ['authorization', 'storage', 'downstream-consumers']
}

export interface PublicContractChange {
  change: 'breaking' | 'additive' | 'exposure' | 'unknown'
  path: string
  operation: 'selection' | 'filter' | 'sort' | 'field-semantics' | 'model'
  reason: string
  nextStep: string
}

export interface PublicContractReport {
  status: 'unchanged' | 'changes'
  baseline: { project: string; frameworkVersion: string | null }
  candidate: { project: string; frameworkVersion: string | null }
  model: string
  changes: PublicContractChange[]
  unassessed: PublicContractBaseline['unassessed']
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validString(value: unknown, max = 120): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.trim() !== value) return false
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 127) return false
  }
  return true
}

function normalizedOrigin(origin: string): string {
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'ssh:')
      return `${url.host.toLowerCase()}${url.pathname.replace(/\/$/, '').replace(/\.git$/i, '')}`
  } catch { /* SCP-style and local remotes are handled below. */ }
  const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(origin)
  if (scp) return `${scp[1]!.toLowerCase()}/${scp[2]!.replace(/\/$/, '').replace(/\.git$/i, '')}`
  return origin.replace(/\\/g, '/').replace(/\/$/, '').replace(/\.git$/i, '')
}

function projectIdentity(projectRoot: string): string {
  const root = realpathSync(projectRoot)
  let identity: string
  try {
    const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim()
    if (!origin) throw new Error('Git origin is empty.')
    const prefix = execFileSync('git', ['rev-parse', '--show-prefix'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000,
    }).trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    identity = `git:${normalizedOrigin(origin)}:${prefix}`
  } catch {
    identity = `path:${root}`
  }
  return createHash('sha256').update(identity, 'utf8').digest('hex')
}

function assertCapability(value: unknown): asserts value is PublicContractCapability {
  if (!isRecord(value) || !validString(value.path) || !validString(value.type) || !validString(value.dataType) ||
    value.selectable !== true || !Array.isArray(value.filters) || value.filters.length > 32 ||
    value.filters.some(item => typeof item !== 'string' || !filterOperators.has(item)) || new Set(value.filters).size !== value.filters.length ||
    typeof value.sortable !== 'boolean' || value.relationTo !== undefined && !validString(value.relationTo) ||
    value.hasMany !== undefined && typeof value.hasMany !== 'boolean' ||
    Object.keys(value).some(key => !['path', 'type', 'dataType', 'relationTo', 'hasMany', 'selectable', 'filters', 'sortable'].includes(key))) {
    throw new Error('Invalid public contract capability.')
  }
}

export function createPublicContractBaseline(input: {
  project: string
  projectRoot?: string
  frameworkVersion: string | null
  model: string
  schema: PublicQuerySchema
}): PublicContractBaseline {
  if (!validString(input.project) || input.frameworkVersion !== null && !validString(input.frameworkVersion) || !validString(input.model))
    throw new Error('Invalid public contract identity.')
  const model = input.schema.models.find(item => item.id === input.model)
  const capabilities: PublicContractCapability[] = []
  const visit = (fields: PublicQuerySchema['models'][number]['fields'], prefix = '') => {
    for (const field of fields) {
      const path = prefix ? `${prefix}.${field.name}` : field.name
      capabilities.push({ path, type: field.type, dataType: field.dataType, ...(field.relationTo ? { relationTo: field.relationTo } : {}),
        ...(field.hasMany ? { hasMany: true } : {}), selectable: true,
        filters: field.filterable ? [...new Set(field.filter)].sort() : [], sortable: field.sort })
      if (field.fields) visit(field.fields, path)
      for (const block of field.blocks ?? []) visit(block.fields, `${path}.${block.id}`)
      if (capabilities.length > maxCapabilities) throw new Error('Public contract exceeds the supported field limit.')
    }
  }
  if (model) visit(model.fields)
  const baseline: PublicContractBaseline = {
    format: publicContractFormat, version: publicContractVersion, project: input.project,
    projectIdentity: projectIdentity(input.projectRoot ?? process.cwd()),
    frameworkVersion: input.frameworkVersion, model: input.model, modelAvailable: Boolean(model),
    capabilities: capabilities.sort((left, right) => left.path.localeCompare(right.path)),
    unassessed: ['authorization', 'storage', 'downstream-consumers'],
  }
  assertPublicContractBaseline(baseline)
  return baseline
}

export function assertPublicContractBaseline(value: unknown): asserts value is PublicContractBaseline {
  if (!isRecord(value) || value.format !== publicContractFormat || value.version !== publicContractVersion ||
    !validString(value.project) || typeof value.projectIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(value.projectIdentity) ||
    !(value.frameworkVersion === null || validString(value.frameworkVersion)) ||
    !validString(value.model) || typeof value.modelAvailable !== 'boolean' || !Array.isArray(value.capabilities) || value.capabilities.length > maxCapabilities ||
    !value.modelAvailable && Array.isArray(value.capabilities) && value.capabilities.length > 0 ||
    !Array.isArray(value.unassessed) || value.unassessed.length !== 3 || value.unassessed[0] !== 'authorization' ||
    value.unassessed[1] !== 'storage' || value.unassessed[2] !== 'downstream-consumers' ||
    Object.keys(value).some(key => !['format', 'version', 'project', 'projectIdentity', 'frameworkVersion', 'model', 'modelAvailable', 'capabilities', 'unassessed'].includes(key)) ||
    Buffer.byteLength(JSON.stringify(value), 'utf8') > maxSnapshotBytes) {
    throw new Error('Invalid or incompatible public contract baseline.')
  }
  const paths = new Set<string>()
  for (const capability of value.capabilities) {
    assertCapability(capability)
    if (paths.has(capability.path)) throw new Error('Duplicate public contract path.')
    paths.add(capability.path)
  }
}

export function comparePublicContracts(baselineInput: unknown, candidate: PublicContractBaseline): PublicContractReport {
  assertPublicContractBaseline(baselineInput)
  assertPublicContractBaseline(candidate)
  if (baselineInput.project !== candidate.project) throw new Error('Public contract baseline belongs to a different project.')
  if (baselineInput.projectIdentity !== candidate.projectIdentity)
    throw new Error('Public contract baseline belongs to a different project origin.')
  if (!baselineInput.frameworkVersion || !candidate.frameworkVersion || baselineInput.frameworkVersion !== candidate.frameworkVersion)
    throw new Error('Public contract framework versions are incompatible or unverified.')
  if (baselineInput.model !== candidate.model) throw new Error('Public contract model does not match the requested model.')
  const before = new Map(baselineInput.capabilities.map(item => [item.path, item]))
  const after = new Map(candidate.capabilities.map(item => [item.path, item]))
  const changes: PublicContractChange[] = []
  if (baselineInput.modelAvailable && !candidate.modelAvailable) {
    changes.push({ change: 'breaking', path: candidate.model, operation: 'model', reason: 'The model is no longer available in the public query projection.', nextStep: 'Restore public model availability or update its consumers.' })
  } else if (!baselineInput.modelAvailable && candidate.modelAvailable) {
    changes.push({ change: 'exposure', path: candidate.model, operation: 'model', reason: 'The model is newly available in the public query projection.', nextStep: 'Review whether the model should be exposed publicly.' })
  }
  for (const old of baselineInput.modelAvailable && candidate.modelAvailable ? baselineInput.capabilities : []) {
    const current = after.get(old.path)
    if (!current) {
      if (old.type === 'relationship') {
        changes.push({ change: 'unknown', path: old.path, operation: 'field-semantics', reason: 'A relationship is missing from the public projection; field removal and target availability cannot be distinguished.', nextStep: 'Review the relationship declaration and target exposure manually.' })
        continue
      }
      changes.push({ change: 'breaking', path: old.path, operation: 'selection', reason: 'The previously public field is no longer available.', nextStep: 'Restore the public field or update its consumers.' })
      continue
    }
    if (old.type !== current.type || old.dataType !== current.dataType || old.relationTo !== current.relationTo || old.hasMany !== current.hasMany) {
      changes.push({ change: 'unknown', path: old.path, operation: 'field-semantics', reason: 'The public field shape changed; compatibility is not assessed by this comparison.', nextStep: 'Review the field and its consumers manually.' })
      continue
    }
    if (old.selectable && !current.selectable) changes.push({ change: 'breaking', path: old.path, operation: 'selection', reason: 'The field can no longer be selected.', nextStep: 'Restore public selection or update consumers.' })
    for (const operator of old.filters.filter(item => !current.filters.includes(item)))
      changes.push({ change: 'breaking', path: old.path, operation: 'filter', reason: `The ${operator} filter operator is no longer available.`, nextStep: 'Restore the operator or update affected filters.' })
    for (const operator of current.filters.filter(item => !old.filters.includes(item)))
      changes.push({ change: 'additive', path: old.path, operation: 'filter', reason: `The ${operator} filter operator is newly available.`, nextStep: 'No action required for existing consumers.' })
    if (old.sortable && !current.sortable) changes.push({ change: 'breaking', path: old.path, operation: 'sort', reason: 'The field can no longer be used for sorting.', nextStep: 'Restore sorting or update affected queries.' })
    if (!old.sortable && current.sortable) changes.push({ change: 'additive', path: old.path, operation: 'sort', reason: 'The field is newly available for sorting.', nextStep: 'No action required for existing consumers.' })
  }
  for (const field of candidate.capabilities) {
    if (before.has(field.path)) continue
    changes.push({ change: 'exposure', path: field.path, operation: 'selection', reason: 'A field is newly present in the public query projection.', nextStep: 'Review whether this field should be exposed publicly.' })
    for (const operator of field.filters) {
      changes.push({ change: 'exposure', path: field.path, operation: 'filter', reason: `The ${operator} filter is newly available in the public query projection.`, nextStep: 'Review whether this filter capability should be exposed publicly.' })
    }
    if (field.sortable) {
      changes.push({ change: 'exposure', path: field.path, operation: 'sort', reason: 'The field is newly available for sorting in the public query projection.', nextStep: 'Review whether this sorting capability should be exposed publicly.' })
    }
  }
  changes.sort((left, right) => left.path.localeCompare(right.path) || left.operation.localeCompare(right.operation) || left.change.localeCompare(right.change))
  return { status: changes.length ? 'changes' : 'unchanged', baseline: { project: baselineInput.project, frameworkVersion: baselineInput.frameworkVersion },
    candidate: { project: candidate.project, frameworkVersion: candidate.frameworkVersion }, model: candidate.model, changes,
    unassessed: candidate.unassessed }
}

export function parsePublicContractBaseline(text: string): PublicContractBaseline {
  if (Buffer.byteLength(text, 'utf8') > maxSnapshotBytes) throw new Error('Public contract baseline exceeds the supported size.')
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('Public contract baseline is not valid JSON.') }
  assertPublicContractBaseline(value)
  return value
}

export function renderPublicContractReport(report: PublicContractReport): string {
  if (report.status === 'unchanged') return `Public contract for ${report.model} is unchanged. Authorization, storage and downstream consumers are unassessed.`
  const limit = 12
  const lines = (['breaking', 'unknown', 'exposure', 'additive'] as const)
    .flatMap(kind => report.changes.filter(change => change.change === kind))
    .slice(0, limit)
    .map(change => `${change.change}: ${change.path} (${change.operation}) — ${change.reason} ${change.nextStep}`)
  if (report.changes.length > limit)
    lines.push(`${report.changes.length - limit} more changes. Use --json for the complete comparison.`)
  return [`Public contract changes for ${report.model}:`, ...lines, 'Authorization, storage and downstream consumers are unassessed.'].join('\n')
}
