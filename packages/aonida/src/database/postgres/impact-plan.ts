import { createHash } from 'node:crypto'
import type { CompiledSchema, CompiledField } from '../../models/schema.js'
import { modelOwner } from './registered-owners.js'
import { compilePostgresSchema } from './schema.js'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function semantics(field: CompiledField) {
  return {
    path: field.path, type: field.type, dataType: field.dataType, required: field.required,
    nullable: field.nullable ?? null,
    rules: digest([field.defaultValue === undefined ? [] : [field.defaultValue], field.defaultFrom,
      field.initialize?.toString(), typeof field.requiredWhen === 'function' ? field.requiredWhen.toString() : field.requiredWhen]),
    localized: field.localized, unique: field.unique, targets: field.targets ?? (field.relationTo ? [field.relationTo] : []),
  }
}

export function migrationBaseline(schema: CompiledSchema) {
  const models = compilePostgresSchema(schema).models.map(({ model, document, localized, revisionTable }) => {
    const fields: ReturnType<typeof semantics>[] = []
    function visit(field: CompiledField) {
      fields.push(semantics(field))
      field.fields?.forEach(visit)
      field.blocks?.forEach(block => block.fields.forEach(visit))
    }
    model.fields.forEach(visit)
    return {
      model: model.id, owner: modelOwner(schema, model.id) ?? 'application',
      tables: [document.name, localized?.name, revisionTable].filter((name): name is string => !!name),
      fields: fields.sort((a,b) => a.path.localeCompare(b.path)),
    }
  }).sort((a,b) => a.model.localeCompare(b.model))
  return { format: 1, revision: digest(models), models }
}

type Baseline = ReturnType<typeof migrationBaseline>
type Field = Baseline['models'][number]['fields'][number]
const identifier = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_.:{}[\]-]{1,512}$/.test(value)

export function readBaseline(value: unknown): Baseline | undefined {
  // Baselines are data only. Never import an earlier app config or migration.
  const input = value as Baseline
  if (input?.format !== 1 || !Array.isArray(input.models) || input.revision !== digest(input.models)) return
  const seen = new Set<string>()
  for (const model of input.models) {
    if (!model || !identifier(model.model) || seen.has(model.model) || !identifier(model.owner) ||
        !Array.isArray(model.tables) || !model.tables.every(identifier) || !Array.isArray(model.fields)) return
    seen.add(model.model)
    const paths = new Set<string>()
    for (const field of model.fields) {
      if (!field || !identifier(field.path) || paths.has(field.path) || !identifier(field.type) || !identifier(field.dataType) ||
          (field.nullable !== null && typeof field.nullable !== 'boolean') ||
          typeof field.rules !== 'string' || !/^[a-f0-9]{64}$/.test(field.rules) ||
          !Array.isArray(field.targets) || !field.targets.every(identifier) ||
          [field.required, field.localized, field.unique].some(flag => typeof flag !== 'boolean') ||
          Object.keys(field).some(key => !['path','type','dataType','required','nullable','rules','localized','unique','targets'].includes(key))) return
      paths.add(field.path)
    }
  }
  return input
}

type Change = {
  model: string; owner: string; priorOwner: string; tables: string[]; path: string
  before: Field | null; after: Field | null
  risk: 'owner' | 'required' | 'loss' | 'rewrite' | 'add' | 'relax'
}

export function migrationChanges(previous: Baseline, current: Baseline) {
  const changes: Change[] = []
  const oldModels = new Map(previous.models.map(model => [model.model, model]))
  const newModels = new Map(current.models.map(model => [model.model, model]))
  for (const model of new Set([...oldModels.keys(), ...newModels.keys()])) {
    const prior = oldModels.get(model)
    const next = newModels.get(model)
    const owner = (next ?? prior)!.owner
    const base = { model, owner, priorOwner: prior?.owner ?? owner, tables: [...new Set([...(prior?.tables ?? []), ...(next?.tables ?? [])])] }
    if (prior && next && (owner !== prior.owner || digest(prior.tables) !== digest(next.tables)))
      changes.push({ ...base, path: '', before: null, after: null, risk: digest(prior.tables) === digest(next.tables) ? 'owner' : 'rewrite' })
    const beforeFields = new Map(prior?.fields.map(field => [field.path, field]))
    const afterFields = new Map(next?.fields.map(field => [field.path, field]))
    for (const path of new Set([...beforeFields.keys(), ...afterFields.keys()])) {
      const before = beforeFields.get(path) ?? null
      const after = afterFields.get(path) ?? null
      if (digest(before) === digest(after)) continue
      const risk = !after ? 'loss' : !before ? prior && after.required ? 'rewrite' : 'add'
        : before.localized && !after.localized || before.targets.some(target => !after.targets.includes(target)) ? 'loss'
        : digest({ ...before, required: after.required }) !== digest(after) ? 'rewrite'
        : after.required ? 'required' : 'relax'
      changes.push({ ...base, path, before, after, risk })
    }
  }
  return { revision: digest([previous.revision, current.revision, changes]), changes }
}

type Measurement = { records: number; variants: number; drafts: number }

export function mergesLocales(change: Change) {
  return change.before?.localized === true && change.after?.localized === false
}

export function impactReport(plan: ReturnType<typeof migrationChanges>, counts?: ReadonlyMap<string, Measurement>,
  conflicts?: ReadonlyMap<string, number>) {
  const changes = plan.changes.map(change => {
    const required = change.risk === 'required'
    const key = change.model + '.' + change.path
    const sample = required ? counts?.get(key) : undefined
    const merging = mergesLocales(change)
    const conflictingRecords = merging ? conflicts?.get(key) : undefined
    const structural = change.risk === 'rewrite' || change.risk === 'loss'
    const status = conflictingRecords ? 'blocked' : sample ? sample.records > 0 ? 'blocked' : 'safe'
      : required || structural ? 'unresolved' : 'safe'
    const action = conflictingRecords ? 'Resolve conflicting translations explicitly before merging locales.'
      : merging && !conflicts ? 'Repeat with --database to check for conflicting published translations.'
      : status === 'blocked' ? 'Backfill missing published values and review again.'
      : required && !counts ? 'Repeat with --database to measure published gaps.'
      : required && !sample ? 'Verify database access, storage layout and probe limits.'
      : structural ? 'Review data loss and write an explicit migration. Preserve conflicting translations.'
      : change.risk === 'owner' ? 'Confirm ownership and migration order before adoption.'
      : 'Review the generated migration before applying it.'
    return {
      ...change, status, action,
      measurement: sample ? { evidence: 'exact', missingRecords: sample.records, missingVariants: sample.variants, drafts: sample.drafts }
        : conflictingRecords !== undefined ? { evidence: 'exact', conflictingRecords }
        : { evidence: 'unknown', reason: merging ? conflicts ? 'unavailable' : 'offline'
          : !required ? 'unsupported' : !counts ? 'offline' : 'unavailable' },
    }
  })
  const status = changes.some(change => change.status === 'blocked') ? 'blocked'
    : changes.some(change => change.status === 'unresolved') ? 'unresolved' : 'safe'
  return { revision: plan.revision, status, changes }
}
