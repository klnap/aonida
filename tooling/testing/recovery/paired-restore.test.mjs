import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import { createAppHost } from '../../../packages/aonida/src/application/instance.js'
import { compileAppSchema } from '../../../packages/aonida/src/application/app-services.js'
import { Model, text } from '../../../packages/aonida/src/models/declarations.js'
import { compilePostgresSchema } from '../../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema, migrate } from '../../../packages/aonida/src/database/postgres/migrations.js'
import { localStorage } from '../../../packages/providers/storage/local/src/index.js'
import { createAppServices } from '../../../packages/aonida/src/application/app-services.js'
import { postgres } from '../../../packages/aonida/src/database/postgres/index.js'
import { provisionCache } from '../../../packages/aonida/src/database/postgres/content-cache.js'
import { postgresCache, preparePostgresCache } from '../../../packages/aonida/src/providers/cache/postgres.js'
import { aonidaRepositoryRoot, playgroundMigrations } from '../postgres/support.js'
import { expect, test, vi } from 'vite-plus/test'
import {
  assertRecoveryUrls,
  assertRecoveryPoint,
  assertStorageManifest,
  postgresToolEnvironment,
  runPostgresTool,
  storageManifest,
  withPairedRestore,
} from './paired-restore.mjs'

async function schemaSignature(pool, schemaName = 'recovery_fixture') {
  const columns = (await pool.query(`
    SELECT table_schema,table_name,column_name,data_type,is_nullable
    FROM information_schema.columns WHERE table_schema=$1
    ORDER BY table_name,column_name
  `, [schemaName])).rows
  const constraints = (await pool.query(`
    SELECT relation.relname AS table_name, constraint_row.conname, constraint_row.contype, constraint_row.convalidated
    FROM pg_constraint constraint_row JOIN pg_class relation ON relation.oid=constraint_row.conrelid
    JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
    WHERE namespace.nspname=$1 ORDER BY relation.relname,constraint_row.conname
  `, [schemaName])).rows
  const indexes = (await pool.query(`
    SELECT relation.relname AS table_name, pg_get_indexdef(index_row.indexrelid) AS definition
    FROM pg_index index_row JOIN pg_class relation ON relation.oid=index_row.indrelid
    JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
    WHERE namespace.nspname=$1 ORDER BY relation.relname,definition
  `, [schemaName])).rows
  return createHash('sha256').update(JSON.stringify({ columns, constraints, indexes })).digest('hex')
}

test('paired object manifests are stable and fail closed on missing, changed or linked files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aonida-recovery-manifest-'))
  try {
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', 'original.bin'), Buffer.from('original bytes'))
    const manifest = await storageManifest(root)
    expect(manifest.entries).toEqual([{
      path: 'nested/original.bin',
      bytes: 14,
      sha256: createHash('sha256').update('original bytes').digest('hex'),
    }])
    expect(() => assertStorageManifest(manifest, { ...manifest, entries: [] })).toThrow(/inventory or object digest/)
    await rm(join(root, 'nested', 'original.bin'))
    const missing = await storageManifest(root)
    expect(missing).toMatchObject({ entries: [], bytes: 0 })
    expect(() => assertRecoveryPoint({
      expectedSchema: 'schema-at-r', actualSchema: 'schema-at-r',
      expectedMigrations: ['MigrationAtR'], actualMigrations: ['MigrationAtR'],
      expectedStorage: manifest, actualStorage: missing,
    })).toThrow(/object digest/)
    await writeFile(join(root, 'nested', 'original.bin'), 'original bytes')
    await rm(join(root, 'nested', 'original.bin'))
    await symlink('/etc/passwd', join(root, 'nested', 'original.bin'))
    await expect(storageManifest(root)).rejects.toThrow(/symbolic link/)
    expect(() => assertRecoveryPoint({
      expectedSchema: 'schema-at-r', actualSchema: 'incompatible-schema',
      expectedMigrations: ['MigrationAtR'], actualMigrations: ['MigrationAtR'],
      expectedStorage: manifest, actualStorage: manifest,
    })).toThrow(/schema differs/)
    expect(() => assertRecoveryPoint({
      expectedSchema: 'schema-at-r', actualSchema: 'schema-at-r',
      expectedMigrations: ['MigrationAtR'], actualMigrations: ['UnexpectedMigration'],
      expectedStorage: manifest, actualStorage: manifest,
    })).toThrow(/migration history differs/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a paired recovery refuses a source database outside a unique local test database', async () => {
  await expect(withPairedRestore({
    adminUrl: 'postgres://operator:secret@127.0.0.1:56432/postgres',
    sourceUrl: 'postgres://operator:secret@db.example.test/production',
    storageDirectory: tmpdir(),
    run: async () => undefined,
  })).rejects.toThrow(/uniquely named local aonida_test database/)
})

test('PostgreSQL commands discard inherited connection overrides and suppress raw stderr', async () => {
  expect(postgresToolEnvironment({ PATH: '/usr/bin', PGHOSTADDR: '203.0.113.7', PGSERVICE: 'unexpected', PGPASSWORD: 'inherited' }, 'drill-secret'))
    .toEqual({ PATH: '/usr/bin', PGPASSWORD: 'drill-secret', PGSSLMODE: 'disable' })
  await expect(runPostgresTool('/bin/sh', ['-c', 'echo raw-restore-error >&2; exit 17']))
    .rejects.toThrow('sh failed (17).')
  await expect(runPostgresTool('/bin/sh', ['-c', 'echo raw-restore-error >&2; exit 17']))
    .rejects.not.toThrow(/raw-restore-error/)
})

const adminUrl = process.env.AONIDA_RECOVERY_ADMIN_URL
test.skipIf(!adminUrl)('paired restore keeps the recovery point, access revocations and external effect ledger separate', async () => {
  const sourceName = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const sourceUrl = new URL(sourceName, adminUrl).href
  assertRecoveryUrls(adminUrl, sourceUrl)
  const admin = new Pool({ connectionString: adminUrl, max: 1 })
  const scratch = await mkdtemp(join(tmpdir(), 'aonida-recovery-fixture-'))
  const sourceStorage = join(scratch, 'source-objects')
  await mkdir(sourceStorage)
  const original = Buffer.from('%PDF-1.4\nrecovery-point\n%%EOF\n')
  const replacement = Buffer.from('%PDF-1.4\nafter-recovery-point\n%%EOF\n')
  await writeFile(join(sourceStorage, 'asset.bin'), original)
  let sourceCreated = false
  const externalAccepted = new Set()
  const revokedActors = new Set()
  try {
    await admin.query(`CREATE DATABASE "${sourceName}"`)
    sourceCreated = true
    const source = new Pool({ connectionString: sourceUrl, max: 1 })
    try {
      await source.query(`
        CREATE SCHEMA recovery_fixture;
        CREATE TABLE recovery_fixture.documents (id text, locale text, published_title text, draft_title text, version integer, PRIMARY KEY (id, locale));
        CREATE TABLE recovery_fixture.asset_reference (document_id text, asset_id text, position integer, PRIMARY KEY (document_id, position));
        CREATE TABLE recovery_fixture.access (actor_id text PRIMARY KEY, active boolean NOT NULL);
        CREATE TABLE recovery_fixture.outbox (id text PRIMARY KEY, status text NOT NULL);
        CREATE TABLE recovery_fixture.jobs (id text PRIMARY KEY, status text NOT NULL, attempts integer NOT NULL);
        CREATE TABLE recovery_fixture.migration_history (name text PRIMARY KEY);
        INSERT INTO recovery_fixture.documents VALUES
          ('article-one','en','Public EN','Draft EN',4), ('article-one','pl','Public PL','Draft PL',4);
        INSERT INTO recovery_fixture.asset_reference VALUES ('article-one','asset-one',0);
        INSERT INTO recovery_fixture.access VALUES ('actor-revoked-after-snapshot',true);
        INSERT INTO recovery_fixture.outbox VALUES ('message-accepted-after-snapshot','pending');
        INSERT INTO recovery_fixture.jobs VALUES ('safe-pending-job','pending',0);
        INSERT INTO recovery_fixture.migration_history VALUES ('Migration20261228000000_initial');
      `)
      const expectedSchema = await schemaSignature(source)
      const expectedMigrations = (await source.query('SELECT name FROM recovery_fixture.migration_history')).rows.map(row => row.name)
      const effectSink = []
      const result = await withPairedRestore({
        adminUrl,
        sourceUrl,
        storageDirectory: sourceStorage,
        temporaryDirectory: scratch,
        command: async (executable, args, options) => {
          if (executable === 'pg_restore') {
            // Snapshot files and the database archive are now fixed at R. These source mutations
            // model a revocation and accepted external delivery after R.
            await source.query("UPDATE recovery_fixture.access SET active=false WHERE actor_id='actor-revoked-after-snapshot'")
            await source.query("UPDATE recovery_fixture.outbox SET status='accepted' WHERE id='message-accepted-after-snapshot'")
            await source.query("UPDATE recovery_fixture.documents SET published_title='Changed after snapshot' WHERE locale='en'")
            externalAccepted.add('message-accepted-after-snapshot')
            revokedActors.add('actor-revoked-after-snapshot')
            await writeFile(join(sourceStorage, 'asset.bin'), replacement)
          }
          return runPostgresTool(executable, args, options)
        },
        run: async restored => {
          const target = new Pool({ connectionString: restored.databaseUrl, max: 1 })
          try {
            const docs = (await target.query('SELECT * FROM recovery_fixture.documents ORDER BY locale')).rows
            expect(docs).toEqual([
              { id: 'article-one', locale: 'en', published_title: 'Public EN', draft_title: 'Draft EN', version: 4 },
              { id: 'article-one', locale: 'pl', published_title: 'Public PL', draft_title: 'Draft PL', version: 4 },
            ])
            expect((await target.query('SELECT * FROM recovery_fixture.asset_reference')).rows)
              .toEqual([{ document_id: 'article-one', asset_id: 'asset-one', position: 0 }])
            expect(await storageManifest(restored.storageDirectory)).toEqual(restored.manifest)
            expect(await target.query('SELECT name FROM recovery_fixture.migration_history'))
              .toMatchObject({ rows: [{ name: 'Migration20261228000000_initial' }] })
            assertRecoveryPoint({
              expectedSchema,
              actualSchema: await schemaSignature(target),
              expectedMigrations,
              actualMigrations: (await target.query('SELECT name FROM recovery_fixture.migration_history')).rows.map(row => row.name),
              expectedStorage: restored.manifest,
              actualStorage: await storageManifest(restored.storageDirectory),
            })
            expect(revokedActors.has('actor-revoked-after-snapshot')).toBe(true)
            const effectiveAccess = actorId => !revokedActors.has(actorId)
            expect(effectiveAccess('actor-revoked-after-snapshot')).toBe(false)
            const outbox = (await target.query('SELECT id, status FROM recovery_fixture.outbox')).rows
            for (const effect of outbox) if (!externalAccepted.has(effect.id) && effect.status === 'pending') effectSink.push(effect.id)
            const jobs = (await target.query("SELECT id, status FROM recovery_fixture.jobs WHERE status='pending'")).rows
            for (const job of jobs) {
              effectSink.push(job.id)
              await target.query("UPDATE recovery_fixture.jobs SET status='completed', attempts=attempts+1 WHERE id=$1 AND status='pending'", [job.id])
            }
            expect(effectSink).toEqual(['safe-pending-job'])
            expect((await target.query('SELECT attempts,status FROM recovery_fixture.jobs WHERE id=$1', ['safe-pending-job'])).rows)
              .toEqual([{ attempts: 1, status: 'completed' }])
            const updated = await target.query("UPDATE recovery_fixture.documents SET draft_title='Recovered edit', version=version+1 WHERE id='article-one' AND locale='pl' AND version=4 RETURNING version")
            expect(updated.rows).toEqual([{ version: 5 }])
            expect((await target.query('SELECT locale,published_title,draft_title,version FROM recovery_fixture.documents ORDER BY locale')).rows)
              .toEqual([
                { locale: 'en', published_title: 'Public EN', draft_title: 'Draft EN', version: 4 },
                { locale: 'pl', published_title: 'Public PL', draft_title: 'Recovered edit', version: 5 },
              ])
            expect(await storageManifest(restored.storageDirectory)).toMatchObject({ entries: [{ path: 'asset.bin', sha256: createHash('sha256').update(original).digest('hex') }] })
            return { snapshotElapsedMs: restored.snapshotElapsedMs, restoreElapsedMs: restored.restoreElapsedMs }
          } finally { await target.end() }
        },
      })
      expect(result.snapshotElapsedMs).toBeGreaterThanOrEqual(0)
      expect(result.restoreElapsedMs).toBeGreaterThanOrEqual(0)
      console.log(JSON.stringify({ recoveryDrill: 'paired-local-postgres-and-objects', ...result }))
      expect(externalAccepted.has('message-accepted-after-snapshot')).toBe(true)
    } finally { await source.end() }
  } finally {
    try {
      if (sourceCreated) await admin.query('DROP DATABASE "' + sourceName + '"')
    } finally {
      await admin.end()
      await rm(scratch, { recursive: true, force: true })
    }
  }
}, 60_000)

test.skipIf(!adminUrl)('restored Aonida content, media and authenticated draft edits work through app APIs', async () => {
  const sourceName = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const sourceUrl = new URL(sourceName, adminUrl).href
  assertRecoveryUrls(adminUrl, sourceUrl)
  const admin = new Pool({ connectionString: adminUrl, max: 1 })
  const scratch = await mkdtemp(join(tmpdir(), 'aonida-recovery-app-'))
  const sourceStorage = join(scratch, 'source-objects')
  await mkdir(sourceStorage)
  const original = Buffer.from('%PDF-1.4\nAonida restored object\n%%EOF\n')
  const changed = Buffer.from('%PDF-1.4\npost-snapshot object\n%%EOF\n')
  const models = [
    Model({ name: 'asset', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'story', localization: 'field', lifecycle: { drafts: true, revisions: true },
      schema: { title: text({ localized: true }) } }),
  ]
  const baseURL = 'http://127.0.0.1:4178'
  const credentials = { email: 'recovery-owner@example.test', password: crypto.randomUUID() }
  const secret = crypto.randomUUID()
  const hostConfig = url => ({
    models,
    database: { url, migrations: playgroundMigrations },
    providers: { storage: { default: localStorage({ directory: sourceStorage }) } },
    authentication: { baseURL, secret },
  })
  let sourceCreated = false
  let sourceHost
  try {
    await admin.query(`CREATE DATABASE "${sourceName}"`)
    sourceCreated = true
    await migrate({ url: sourceUrl, folder: playgroundMigrations })
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const schemaPool = new Pool({ connectionString: sourceUrl, max: 1 })
    const schemaClient = await schemaPool.connect()
    try {
      await schemaClient.query('BEGIN')
      for (const statement of await diffSchema({ url: sourceUrl, schema })) await schemaClient.query(statement)
      await schemaClient.query('COMMIT')
    } catch (error) {
      await schemaClient.query('ROLLBACK')
      throw error
    } finally {
      schemaClient.release()
      await schemaPool.end()
    }
    sourceHost = await createAppHost(hostConfig(sourceUrl), { root: aonidaRepositoryRoot, production: false })
    await sourceHost.authentication.provisionSuperAdmin({ name: 'Recovery Owner', ...credentials })
    const signIn = host => host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
      method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
      body: JSON.stringify(credentials),
    }), '127.0.0.1')
    const signedIn = await signIn(sourceHost)
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    const authenticated = await sourceHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))
    expect(authenticated.status).toBe('ok')
    const access = { actor: authenticated.actor }
    const revocations = join(scratch, 'revocations.json')
    const userId = authenticated.actor.id.replace(/^user:/, '')
    const uploaded = await sourceHost.app.media.upload({ file: new File([original], 'recovery.pdf', { type: 'application/pdf' }) }, access)
    const asset = { model: 'asset', id: uploaded.document.id }
    const story = await sourceHost.services.api.create({ model: 'story', locale: 'en', data: { title: 'Public English' } })
    const publishedEn = await sourceHost.services.api.publish({ model: 'story', id: story.id, locale: 'en', expectedVersion: story.version })
    const translated = await sourceHost.services.api.createLocale({ model: 'story', id: story.id, locale: 'pl',
      expectedVersion: publishedEn.version, data: { title: 'Public Polish' } })
    const publishedPl = await sourceHost.services.api.publish({ model: 'story', id: story.id, locale: 'pl', expectedVersion: translated.version })
    const draftPl = await sourceHost.services.api.update({ model: 'story', id: story.id, locale: 'pl',
      expectedVersion: publishedPl.version, data: { title: 'Polish draft' } })
    const source = new Pool({ connectionString: sourceUrl, max: 1 })
    try {
      const expectedSchema = await schemaSignature(source, 'public')
      const expectedMigrations = (await source.query('SELECT name FROM public.mikro_orm_migrations ORDER BY id')).rows.map(row => row.name)
      const result = await withPairedRestore({
        adminUrl,
        sourceUrl,
        storageDirectory: sourceStorage,
        temporaryDirectory: scratch,
        command: async (executable, args, options) => {
          if (executable === 'pg_restore') {
            await sourceHost.authentication.revokeUserSessions(userId)
            await writeFile(revocations, JSON.stringify([userId]), { flag: 'wx', mode: 0o600 })
            await writeFile(join(sourceStorage, 'after-snapshot.bin'), changed)
          }
          return runPostgresTool(executable, args, options)
        },
        run: async restored => {
          const targetPool = new Pool({ connectionString: restored.databaseUrl, max: 1 })
          let restoredHost
          try {
            const actualMigrations = (await targetPool.query('SELECT name FROM public.mikro_orm_migrations ORDER BY id')).rows.map(row => row.name)
            const actualSchema = await schemaSignature(targetPool, 'public')
            assertRecoveryPoint({ expectedSchema, actualSchema, expectedMigrations,
              actualMigrations, expectedStorage: restored.manifest, actualStorage: await storageManifest(restored.storageDirectory) })
            const targetConfig = { ...hostConfig(restored.databaseUrl), providers: { storage: { default: localStorage({ directory: restored.storageDirectory }) } } }
            restoredHost = await createAppHost(targetConfig, { root: aonidaRepositoryRoot, production: false })
            // No listener is exposed until the external revocation ledger has been replayed.
            expect(await restoredHost.authentication.listUserSessions(userId)).toHaveLength(1)
            for (const revoked of JSON.parse(await readFile(revocations, 'utf8')))
              await restoredHost.authentication.revokeUserSessions(revoked)
            expect(await restoredHost.authentication.listUserSessions(userId)).toHaveLength(0)
            expect((await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))).status)
              .not.toBe('ok')
            const freshResponse = await signIn(restoredHost)
            const freshCookie = freshResponse.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            const freshAuth = await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie: freshCookie } }))
            expect(freshAuth.status).toBe('ok')
            const freshAccess = { actor: freshAuth.actor }
            const published = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl', stage: 'published' }, freshAccess)
            expect(published).toMatchObject({ title: 'Public Polish' })
            const draft = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl' }, freshAccess)
            expect(draft).toMatchObject({ title: 'Polish draft', version: draftPl.version })
            const mediaFile = await restoredHost.app.media.get(asset, freshAccess)
            expect(Buffer.from(await new Response(mediaFile.body).arrayBuffer())).toEqual(original)
            const edited = await restoredHost.app.api.update({ model: 'story', id: story.id, locale: 'pl',
              expectedVersion: draft.version, data: { title: 'Edited after recovery' } }, freshAccess)
            expect(edited).toMatchObject({ title: 'Edited after recovery', version: draft.version + 1 })
            expect(await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'en' }, freshAccess))
              .toMatchObject({ title: 'Public English' })
            expect(await storageManifest(restored.storageDirectory)).toEqual(restored.manifest)
            return { snapshotElapsedMs: restored.snapshotElapsedMs, restoreElapsedMs: restored.restoreElapsedMs }
          } finally {
            await restoredHost?.close()
            await targetPool.end()
          }
        },
      })
      expect(result.snapshotElapsedMs).toBeGreaterThanOrEqual(0)
      expect(result.restoreElapsedMs).toBeGreaterThanOrEqual(0)
      console.log(JSON.stringify({ recoveryDrill: 'aonida-app-api-content-auth-media', ...result }))
    } finally { await source.end() }
  } finally {
    await sourceHost?.close()
    try {
      if (sourceCreated) await admin.query('DROP DATABASE "' + sourceName + '"')
    } finally {
      await admin.end()
      await rm(scratch, { recursive: true, force: true })
    }
  }
}, 60_000)

test.skipIf(!adminUrl)('restore rotates the persisted Content cache epoch and rejects an old late fill', async () => {
  const sourceName = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const cacheName = `aonida_test_${randomUUID().replaceAll('-', '')}`
  const sourceUrl = new URL(sourceName, adminUrl).href
  const cacheUrl = new URL(cacheName, adminUrl).href
  assertRecoveryUrls(adminUrl, sourceUrl)
  assertRecoveryUrls(adminUrl, cacheUrl)
  const admin = new Pool({ connectionString: adminUrl, max: 1 })
  const scratch = await mkdtemp(join(tmpdir(), 'aonida-recovery-cache-'))
  const sourceStorage = join(scratch, 'source-objects')
  await mkdir(sourceStorage)
  const models = [{ id: 'stories', localization: 'none', content: { public: true }, lifecycle: { drafts: true, revisions: true },
    fields: [{ name: 'title', type: 'text', content: { public: true } }] }]
  const compiled = compileAppSchema({ models })
  const physical = compilePostgresSchema(compiled)
  const oldNamespace = 'recovery-before-' + randomUUID()
  const newNamespace = 'recovery-after-' + randomUUID()
  const secret = randomUUID() + randomUUID()
  let sourceCreated = false
  let cacheCreated = false
  let writer
  try {
    await admin.query(`CREATE DATABASE "${sourceName}"`)
    sourceCreated = true
    await admin.query(`CREATE DATABASE "${cacheName}"`)
    cacheCreated = true
    await migrate({ url: sourceUrl, folder: playgroundMigrations })
    const schemaPool = new Pool({ connectionString: sourceUrl, max: 1 })
    const schemaClient = await schemaPool.connect()
    try {
      await schemaClient.query('BEGIN')
      for (const statement of await diffSchema({ url: sourceUrl, schema: physical })) await schemaClient.query(statement)
      await schemaClient.query('COMMIT')
    } catch (error) {
      await schemaClient.query('ROLLBACK')
      throw error
    } finally {
      schemaClient.release()
      await schemaPool.end()
    }
    await provisionCache(sourceUrl, compiled)
    await preparePostgresCache(cacheUrl)
    const open = (url, namespace) => createAppServices({
      models,
      database: postgres({ url }),
      providers: { cache: postgresCache({ url: cacheUrl, namespace, secret, timeoutMs: 500 }) },
    })
    writer = await createAppServices({ models, database: postgres({ url: sourceUrl }) })
    const created = await writer.api.create({ model: 'stories', data: { title: 'At recovery point' } })
    await writer.api.publish({ model: 'stories', id: created.id, expectedVersion: created.version })
    const request = { model: 'stories', select: { title: true } }
    const source = new Pool({ connectionString: sourceUrl, max: 1 })
    try {
      const expectedSchema = await schemaSignature(source, 'public')
      const expectedMigrations = (await source.query('SELECT name FROM public.mikro_orm_migrations ORDER BY id')).rows.map(row => row.name)
      const [snapshotEpoch] = (await source.query('SELECT epoch::text FROM public.aonida_cache_history WHERE singleton')).rows.map(row => row.epoch)
      const restore = await withPairedRestore({
        adminUrl,
        sourceUrl,
        storageDirectory: sourceStorage,
        temporaryDirectory: scratch,
        run: async restored => {
          const targetPool = new Pool({ connectionString: restored.databaseUrl, max: 1 })
          const releaseValidation = Promise.withResolvers()
          let reader
          let recovered
          try {
            const actualMigrations = (await targetPool.query('SELECT name FROM public.mikro_orm_migrations ORDER BY id')).rows.map(row => row.name)
            assertRecoveryPoint({ expectedSchema, actualSchema: await schemaSignature(targetPool, 'public'), expectedMigrations,
              actualMigrations, expectedStorage: restored.manifest, actualStorage: await storageManifest(restored.storageDirectory) })
            const [restoredEpoch] = (await targetPool.query('SELECT epoch::text FROM public.aonida_cache_history WHERE singleton')).rows.map(row => row.epoch)
            expect(restoredEpoch).toBe(snapshotEpoch)
            // Simulate cutover after a source read, before its fill. Pause outside
            // the version lookup timeout and use the real target version on resume.
            reader = await open(sourceUrl, oldNamespace)
            const warmRequest = { ...request, operation: 'findById', id: created.id }
            await reader.content.query(warmRequest)
            await reader.content.query(warmRequest)
            expect((await reader.diagnostics()).cache).toMatchObject({ fills: 1, hits: 1 })
            const contentDB = reader.database.content
            const read = contentDB.read.bind(contentDB)
            const readyToValidate = Promise.withResolvers()
            vi.spyOn(contentDB, 'read').mockImplementationOnce(async (...args) => {
              const result = await read(...args)
              readyToValidate.resolve()
              await releaseValidation.promise
              return result
            })
            const oldRead = reader.content.query(request)
            await Promise.race([readyToValidate.promise, oldRead.then(() => { throw new Error('Old read skipped version revalidation.') })])
            await provisionCache(restored.databaseUrl, compiled)
            const [rotatedEpoch] = (await targetPool.query('SELECT epoch::text FROM public.aonida_cache_history WHERE singleton')).rows.map(row => row.epoch)
            expect(rotatedEpoch).not.toBe(restoredEpoch)
            recovered = await open(restored.databaseUrl, newNamespace)
            vi.spyOn(contentDB, 'version').mockImplementationOnce(ids => recovered.database.content.version(ids))
            releaseValidation.resolve()
            expect(await oldRead).toMatchObject({ results: [{ title: 'At recovery point' }] })
            expect((await reader.diagnostics()).cache).toMatchObject({ fills: 1, aborted: 1, invalidations: 1 })
            expect(await recovered.content.query(request)).toMatchObject({ results: [{ title: 'At recovery point' }] })
            expect((await recovered.diagnostics()).cache).toMatchObject({ fills: 1, misses: 1 })
            expect(await recovered.content.query(request)).toMatchObject({ results: [{ title: 'At recovery point' }] })
            expect((await recovered.diagnostics()).cache).toMatchObject({ hits: 1, fills: 1 })
            const cachePool = new Pool({ connectionString: cacheUrl, max: 1 })
            try {
              const { rows } = await cachePool.query(
                'SELECT count(*)::int AS count FROM public.aonida_cache_results WHERE namespace=$1',
                [oldNamespace],
              )
              expect(rows[0].count).toBe(1)
            } finally { await cachePool.end() }
            // Negative control only. Normal admission uses the new namespace above.
            const isolatedProbe = await open(restored.databaseUrl, oldNamespace)
            try {
              await isolatedProbe.content.query(warmRequest)
              expect((await isolatedProbe.diagnostics()).cache).toMatchObject({ hits: 0, misses: 1, fills: 1 })
            } finally { await isolatedProbe.close() }
            return { snapshotElapsedMs: restored.snapshotElapsedMs, restoreElapsedMs: restored.restoreElapsedMs }
          } finally {
            releaseValidation.resolve()
            await Promise.all([reader?.close(), recovered?.close()])
            await targetPool.end()
          }
        },
      })
      expect(restore.snapshotElapsedMs).toBeGreaterThanOrEqual(0)
      expect(restore.restoreElapsedMs).toBeGreaterThanOrEqual(0)
    } finally { await source.end() }
  } finally {
    await writer?.close()
    try {
      if (sourceCreated) await admin.query('DROP DATABASE "' + sourceName + '"')
      if (cacheCreated) await admin.query('DROP DATABASE "' + cacheName + '"')
    } finally {
      await admin.end()
      await rm(scratch, { recursive: true, force: true })
    }
  }
}, 60_000)
