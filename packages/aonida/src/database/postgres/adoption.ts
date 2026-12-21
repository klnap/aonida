import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readMigrationStatus } from './migrations.js'
import { createOrm, databaseOf, sql, type Database } from './orm/index.js'
import {
  inventorySql, loadOwnerMigrations, ownerBoundarySql, ownerDependencySql, ownerHistory,
  OwnerMigrationError, runOwner, type OwnerMigrationOptions,
} from './owner-migrations.js'
import type { CompiledSchema } from '../index.js'
import { compilePostgresSchema } from './schema.js'

interface Baseline {
  owner: string
  migration: string
  models: [string, string][]
  objects: { kind: string; identity: string }[]
  fingerprint: string
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function requireMatch(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new OwnerMigrationError('Adoption refused. ' + reason)
}

async function fingerprint(db: Database, objects: Baseline['objects']) {
  const inventory = await db.execute(sql.raw(inventorySql))
  const ids = objects.map(({ kind, identity }) => {
    const row = inventory.find(item => item.kind === kind && item.identity === identity)
    requireMatch(row && ['routine', 'type', 'relation'].includes(kind), 'Missing baseline object.')
    return "('" + kind + "'," + Number(row.oid) + '::oid)'
  })
  requireMatch(ids.length, 'Empty adoption inventory.')
  const selection = 'managed(kind,oid) AS (VALUES ' + ids.join(',') + ')'
  const edges = await db.execute(sql.raw(ownerDependencySql('', selection)))
  requireMatch(!edges.length, 'Resolve cross-owner dependencies.')
  const [snapshot] = await db.execute(sql.raw(ownerBoundarySql('', selection)))
  return digest(snapshot.snapshot)
}

// The package author captures a reference after applying the real first
// migration on a clean database. The application pins that reviewed reference.
export async function adoptOwner(schema: CompiledSchema, entry: OwnerMigrationOptions,
  root: string, mode: 'baseline' | 'dry-run' | 'apply' | 'replay') {
  const { owner, folder } = entry
  const name = owner.slice('module:'.length)
  requireMatch(owner.startsWith('module:') && /^[a-zA-Z0-9_-]+$/.test(name), 'Specify an independent module.')
  const file = join(root, 'adoptions', name + '.json')
  const saved = await readFile(file, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (mode === 'replay' && saved === undefined) return
  const manifest = await loadOwnerMigrations(folder)
  const first = manifest[0]
  requireMatch(first && typeof first.migration.prototype.adopt === 'function', 'The initial migration needs a reviewed adopt() method.')
  const models = schema.owners?.find(item => item.owner === owner)?.models ?? []
  const mapping = compilePostgresSchema(schema).models.filter(item => models.includes(item.model.id))
    .map(item => [item.model.id, item.document.name] as [string, string]).sort()
  requireMatch(mapping.length, 'No model storage selected.')
  const orm = await createOrm({ url: entry.url, maxConnections: 1 })
  try {
    const db = databaseOf(orm.em)
    const [existing] = await db.execute(sql`SELECT to_regclass(${'public.' + ownerHistory(owner)}) AS history`)
    const executed = existing.history ? await db.execute(sql`SELECT name FROM ${sql.identifier('public', ownerHistory(owner))} ORDER BY id`) : []
    const objects = await db.execute(sql`SELECT kind, identity FROM public.aonida_storage_owners
      WHERE owner=${owner} ORDER BY kind COLLATE "C", identity COLLATE "C"`)
    if (mode === 'baseline') {
      requireMatch(executed.length === 1 && executed[0].name === first.name, 'Use an isolated installation at the first package migration.')
      return { owner, migration: first.name, models: mapping, objects, fingerprint: await fingerprint(db, objects) }
    }
    const text = await readFile(join(folder, 'baseline.json'), 'utf8')
    const baseline: Baseline = JSON.parse(text)
    requireMatch(baseline.owner === owner && baseline.migration === first.name, 'Package identity or initial migration changed.')
    const history = async (tx: Database) => (await tx.execute(sql`SELECT name FROM public.mikro_orm_migrations ORDER BY id`)).map(row => row.name)
    const plan = saved ? JSON.parse(saved) : { owner, baseline: digest(text), application: await history(db) }
    requireMatch(plan.owner === owner && plan.baseline === digest(text) && Array.isArray(plan.application) && plan.application.length,
      'Review the committed application transition.')
    if (executed.length) {
      requireMatch(saved && objects.some(item => item.kind === 'adoption' && item.identity === first.name + ':' + owner)
        && executed.every((row, i) => row.name === manifest[i]?.name) &&
        baseline.objects.every(item => objects.some(row => row.kind === item.kind && row.identity === item.identity) || executed.length > 1),
      'Existing history is not the adopted owner.')
      return { owner, state: 'already-adopted' }
    }
    // On replay a newer package may add models after the pinned baseline.
    // Only the original set participates in the transfer.
    const transfer = saved ? baseline.models : mapping
    requireMatch(equal(transfer, baseline.models) && transfer.every(pair => mapping.some(item => equal(item, pair)))
      && !objects.length, 'Model identity or ownership mismatch.')
    const verify = async (tx: Database) => {
      requireMatch((await readMigrationStatus(tx, root)).state === 'up-to-date' &&
        equal((await history(tx)).slice(0, plan.application.length), plan.application), 'Application history mismatch.')
      const identities = await tx.execute(sql`SELECT identity,owner FROM public.aonida_storage_owners WHERE kind='model'`)
      requireMatch(transfer.every(([id, table]) => !identities.some(item => item.identity === table && item.owner !== id)),
        'Existing application model identity differs from the package.')
      const source = await tx.execute(sql`SELECT kind,identity FROM public.aonida_storage_owners WHERE owner='application'`)
      requireMatch(baseline.objects.every(item => source.some(row => row.kind === item.kind && row.identity === item.identity)),
        'Expected application-owned objects.')
      requireMatch(await fingerprint(tx, baseline.objects) === baseline.fingerprint, 'Catalog does not match the reviewed package.')
    }
    await db.transaction(verify, { readOnly: true })
    if (mode === 'dry-run') return { owner, state: 'compatible', models: mapping, migration: first.name }
    if (saved === undefined) {
      await mkdir(join(root, 'adoptions'), { recursive: true })
      await writeFile(file, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' })
    }
    return await runOwner(entry, async tx => {
      await verify(tx)
      for (const { kind, identity } of baseline.objects)
        await tx.execute(sql`UPDATE public.aonida_storage_owners SET owner=${owner}
          WHERE kind=${kind} AND identity=${identity} AND owner='application'`)
      await tx.execute(sql`INSERT INTO public.aonida_storage_owners VALUES ('adoption',${first.name + ':' + owner},${owner})`)
    })
  } finally { await orm.close() }
}
