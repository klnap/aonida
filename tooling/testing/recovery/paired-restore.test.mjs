import { inspectAccess, readPolicy, replaceIntegration } from './credential-policy.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import { createAppHost } from '../../../packages/aonida/src/application/instance.js'
import { compileAppSchema } from '../../../packages/aonida/src/application/app-services.js'
import { Model, media as mediaField, text } from '../../../packages/aonida/src/models/declarations.js'
import { compilePostgresSchema } from '../../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema, migrate } from '../../../packages/aonida/src/database/postgres/migrations.js'
import { localStorage } from '../../../packages/providers/storage/local/src/index.js'
import { createAppServices } from '../../../packages/aonida/src/application/app-services.js'
import { postgres } from '../../../packages/aonida/src/database/postgres/index.js'
import { provisionCache } from '../../../packages/aonida/src/database/postgres/content-cache.js'
import { postgresCache, preparePostgresCache } from '../../../packages/aonida/src/providers/cache/postgres.js'
import { Job } from '../../../packages/modules/jobs/jobs.js'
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
      // One monotonic clock records acknowledged writes independently of the dump.
      const atPoint = performance.now()
      let lastConfirmed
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
            lastConfirmed = performance.now()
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
            if (lastConfirmed === undefined) throw new Error('Missing post-snapshot write acknowledgement.')
            return {
              snapshotId: restored.snapshotId,
              snapshotElapsedMs: restored.snapshotElapsedMs,
              restoreElapsedMs: restored.restoreElapsedMs,
              observedWriteGapMs: Math.round(lastConfirmed - atPoint),
              sinceSnapshotMs: lastConfirmed - restored.snapshotCompletedAt,
              verifiedRecoveryMs: Math.round(performance.now() - lastConfirmed),
            }
          } finally { await target.end() }
        },
      })
      expect(result.snapshotId).toMatch(/^[a-f0-9]{64}$/)
      expect(result.sinceSnapshotMs).toBeGreaterThan(0)
      expect(result.observedWriteGapMs).toBeGreaterThanOrEqual(result.sinceSnapshotMs)
      expect(result.verifiedRecoveryMs).toBeGreaterThan(0)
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
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const original = Buffer.concat([pixel, Buffer.from('original')])
  const changed = Buffer.concat([pixel, Buffer.from('post-snapshot')])
  const models = [
    Model({ name: 'asset', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'story', localization: 'field', lifecycle: { drafts: true, revisions: true },
      schema: { title: text({ localized: true }), gallery: mediaField({ many: true, to: 'asset' }) } }),
  ]
  const baseURL = 'http://127.0.0.1:4178'
  const credentials = { email: 'recovery-owner@example.test', password: crypto.randomUUID() }
  const secret = crypto.randomUUID()
  const deliveryLedgerPath = join(scratch, 'external-effects.json')
  const accessDecisionPath = join(scratch, 'current-access.json')
  const dispatchCalls = []
  const acceptedDeliveries = []
  const externalEffectLedger = []
  const jobSink = []
  const emailMessages = []
  let dispatchPhase = 'source'
  const safeJob = Job({
    name: 'recovery.safe',
    input: { parse(value) {
      if (value?.marker !== 'safe-pending-job') throw new Error('Unexpected recovery job input.')
      return { marker: value.marker }
    } },
    maxAttempts: 1,
    async run({ input }) {
      jobSink.push(input.marker)
      return { marker: input.marker }
    },
  })
  const hostConfig = url => ({
    models,
    modules: [{ name: 'recovery', jobs: [safeJob] }],
    database: { url, migrations: playgroundMigrations },
    providers: {
      storage: { default: localStorage({ directory: sourceStorage }) },
      email: { name: 'recovery-capture', delivers: true, defaultFrom: 'recovery@example.test',
        async send(message) { emailMessages.push(message); return { accepted: true } } },
    },
    media: { serverProcessor: {
      identity: 'paired-recovery-png-processor-v1',
      async process(source) { return source },
      async captureVideoPoster() { throw new Error('Unexpected video in recovery fixture.') },
    } },
    delivery: { outbox: {
      source: 'https://recovery.test/',
      targets: ['accepted-target', 'uncertain-target'],
      dispatcher: { async dispatch({ events, targets }) {
        const results = targets.map(target => {
          const eventId = events[0].id
          dispatchCalls.push({ phase: dispatchPhase, eventId, target })
          if (dispatchPhase === 'source' && target === 'uncertain-target') {
            const result = { target, status: 'unknown', error: { code: 'DELIVERY_OUTCOME_UNKNOWN', message: 'Receipt was lost.' } }
            externalEffectLedger.push({ eventId, target, outcome: result.status })
            return result
          }
          acceptedDeliveries.push({ phase: dispatchPhase, eventId, target })
          const result = { target, status: 'accepted' }
          if (dispatchPhase === 'source') externalEffectLedger.push({ eventId, target, outcome: result.status })
          return result
        })
        return { status: results.every(result => result.status === 'accepted') ? 'accepted' : 'partial', results }
      } },
    } },
    authentication: { baseURL, secret, emailOtp: true },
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
    const signIn = (host, identity = credentials) => host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
      method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
      body: JSON.stringify(identity),
    }), '127.0.0.1')
    const requestEmailCode = host => host.authentication.handle(new Request(baseURL + '/api/auth/email-otp/send-verification-otp', {
      method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
      body: JSON.stringify({ email: editorCredentials.email, type: 'sign-in' }),
    }), '127.0.0.1')
    const signedIn = await signIn(sourceHost)
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    const authenticated = await sourceHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))
    expect(authenticated.status).toBe('ok')
    const access = { actor: authenticated.actor }
    const revocations = join(scratch, 'revocations.json')
    const userId = authenticated.actor.id.replace(/^user:/, '')

    const accessManagement = sourceHost.services.accessManagement
    const withdrawnRole = await accessManagement.createRole({
      name: 'Recovery direct writer', actorId: userId,
      permissions: ['documents:write', 'model.story:update', 'field.story.title:write'],
    })
    const retainedRole = await accessManagement.createRole({
      name: 'Recovery team reader', actorId: userId,
      permissions: ['documents:read', 'model.story:read', 'field.story.title:read'],
    })
    const retainedTeam = await accessManagement.createTeam({ name: 'Recovery editors' })
    await accessManagement.changeTeamRoles({ teamId: retainedTeam.id, addRoleIds: [retainedRole.id], removeRoleIds: [], actorId: userId })
    const editorCredentials = { email: 'recovery-editor@example.test', password: crypto.randomUUID() + 'A9!' }
    const invitation = await accessManagement.createInvitation({
      email: editorCredentials.email, roleIds: [withdrawnRole.id], teamIds: [retainedTeam.id],
      expiresInDays: 1, actorId: userId,
    })
    const editorId = await sourceHost.authentication.establishInvitedAccount({
      ...editorCredentials, firstName: 'Recovery', lastName: 'Editor',
    })
    await accessManagement.acceptInvitation({
      token: invitation.token, userId: editorId, firstName: 'Recovery', lastName: 'Editor',
    })
    const editorSignedIn = await signIn(sourceHost, editorCredentials)
    const editorCookie = editorSignedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    const editorResult = await sourceHost.authentication.roleActor(new Request(baseURL + '/api/admin/bootstrap', {
      headers: { cookie: editorCookie, origin: baseURL },
    }))
    expect(editorResult.status).toBe('ok')
    if (editorResult.status !== 'ok') throw new Error('Invited recovery editor did not authenticate.')
    const expectedTeamPermissions = ['documents:read', 'field.story.title:read', 'model.story:read']
    const initialEditorAccess = await accessManagement.resolveUser(editorId)
    expect(initialEditorAccess?.permissions).toEqual(expect.arrayContaining([
      ...expectedTeamPermissions, 'documents:write', 'model.story:update', 'field.story.title:write',
    ]))
    const uploaded = await sourceHost.app.media.upload({ file: new File([original], 'recovery.png', { type: 'image/png' }) }, access)
    const asset = { model: 'asset', id: uploaded.document.id }
    const expectedSourceVersion = (await sourceHost.app.media.inspect(asset, access)).sourceVersion
    const uploadedPixel = await sourceHost.app.media.upload({ file: new File([pixel], 'recovery-pixel.png', { type: 'image/png' }) }, access)
    const pixelAsset = { model: 'asset', id: uploadedPixel.document.id }
    const rendition = await sourceHost.app.media.createServerRendition({ ...pixelAsset,
      recipe: { kind: 'image', output: { format: 'image/png' } } }, access)
    expect(rendition.renditionId).toBeTruthy()
    const gallery = [
      { asset: { model: 'asset', assetId: asset.id, caption: 'Document' } },
      { asset: { model: 'asset', assetId: pixelAsset.id, caption: 'Pixel' } },
    ]
    const story = await sourceHost.services.api.create({ model: 'story', locale: 'en', data: { title: 'Public English', gallery } })
    const publishedEn = await sourceHost.services.api.publish({ model: 'story', id: story.id, locale: 'en', expectedVersion: story.version })
    const translated = await sourceHost.services.api.createLocale({ model: 'story', id: story.id, locale: 'pl',
      expectedVersion: publishedEn.version, data: { title: 'Public Polish' } })
    const publishedPl = await sourceHost.services.api.publish({ model: 'story', id: story.id, locale: 'pl', expectedVersion: translated.version })
    const draftPl = await sourceHost.services.api.update({ model: 'story', id: story.id, locale: 'pl',
      expectedVersion: publishedPl.version, data: { title: 'Polish draft' } })
    expect(draftPl.gallery).toMatchObject(gallery)
    const references = async (host, actor) => Promise.all([asset, pixelAsset].map(async item => {
      const usage = await host.app.media.usage(item, actor)
      expect(usage.total).toBeGreaterThan(0)
      return usage.docs.filter(row => row.scope !== 'revision').map(({ id, path, scope, locale }) => ({ id, path, scope, locale }))
    }))
    const expectedReferences = await references(sourceHost, access)
    const queuedSafeJob = await sourceHost.app.jobs.enqueue(safeJob.name, { marker: 'safe-pending-job' })
    const outboxEvent = {
      specversion: '1.0', id: randomUUID(), source: 'https://recovery.test/',
      type: 'tbd.cms.content.changed.v1', time: new Date().toISOString(), subject: 'recovery/outbox-event',
      data: { model: 'story', id: story.id, locale: 'en', change: 'updated', before: null, after: null },
    }
    await sourceHost.services.database.transaction(tx => tx.outbox.append([outboxEvent]))
    const source = new Pool({ connectionString: sourceUrl, max: 1 })
    try {
      const renditionVersion = async pool => (await pool.query(
        "SELECT file->>'renditionKey' AS key FROM public.media_renditions WHERE asset_id=$1 AND rendition_id=$2",
        [pixelAsset.id, rendition.renditionId])).rows[0]?.key
      const versionKey = await renditionVersion(source)
      expect(versionKey).toMatch(/^[a-f0-9]{64}$/)
      const expectedSchema = await schemaSignature(source, 'public')
      const expectedMigrations = (await source.query('SELECT name FROM public.mikro_orm_migrations ORDER BY id')).rows.map(row => row.name)
    const challengeResponse = await requestEmailCode(sourceHost)
    expect(challengeResponse.status).toBe(200)
    const challengeCookie = challengeResponse.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    const challengeCode = />([0-9]{8})</.exec(emailMessages.at(-1)?.html ?? '')?.[1]
    expect(challengeCode).toBeTruthy()
    const [outstandingChallenge] = (await source.query(`SELECT id, "expiresAt" FROM public.verification
      WHERE identifier = $1`, ['mailbox:' + editorId])).rows
    expect(outstandingChallenge?.id).toBeTruthy()
    // Keep a future expiry so recovery proves deliberate retirement, not natural timeout.
    await source.query(`UPDATE public.verification SET "expiresAt" = clock_timestamp() + interval '1 hour' WHERE id = $1`, [outstandingChallenge.id])
    const challengeDecisionPath = join(scratch, 'outstanding-challenge.json')
    const challengeDecision = {
      installation: sourceName,
      snapshot: { id: story.id, version: draftPl.version },
      userId: editorId,
      challengeId: outstandingChallenge.id,
      expiresAfterRecoveryPoint: true,
    }
      const grant = {
        name: 'Recovery integration', kind: 'secret', expiresInDays: 1,
        permissions: ['content:read', 'content:draft', 'documents:read'],
        locales: ['pl'], models: ['story'],
        fieldGrants: [{ model: 'story', fields: [{ path: 'title', read: true, write: false }] }],
      }
      const originalKey = await sourceHost.authentication.createCredential(userId, grant)
      const decision = {
        installation: sourceName,
        snapshot: { id: story.id, version: draftPl.version },
        sessions: [userId, editorId],
        integration: { retiredId: originalKey.id, grant },
      }
      const titles = 'models/story/documents?locale=pl&fields=title'
      const verifyTitles = async (host, key) => {
        const response = await inspectAccess(host, baseURL, key, titles)
        expect(response.status).toBe(200)
        expect(response.results).toMatchObject([{ title: 'Polish draft' }])
        expect(response.results[0]).not.toHaveProperty('gallery')
      }
      await verifyTitles(sourceHost, originalKey)
      const result = await withPairedRestore({
        adminUrl,
        sourceUrl,
        storageDirectory: sourceStorage,
        temporaryDirectory: scratch,
        command: async (executable, args, options) => {
          if (executable === 'pg_restore') {
            const changedTitle = await sourceHost.services.api.update({ model: 'story', id: story.id, locale: 'pl',
              expectedVersion: draftPl.version, data: { title: 'Changed after recovery point' } })
            expect(changedTitle.title).toBe('Changed after recovery point')
            const newer = await sourceHost.app.media.replace({
              ...asset, expectedSourceVersion, file: new File([changed], 'changed.png', { type: 'image/png' }),
            }, access)
            expect(newer.sourceVersion).not.toBe(expectedSourceVersion)
            const newerFile = await sourceHost.app.media.get(asset, access)
            expect(Buffer.from(await new Response(newerFile.body).arrayBuffer())).toEqual(changed)
            await sourceHost.authentication.revokeUserSessions(userId)
            expect(await sourceHost.authentication.revokeCredential(originalKey.id)).toBe(true)
            // This approved role withdrawal is held outside the database snapshot and replayed on restore.
            await accessManagement.assignRoles({ userId: editorId, roleIds: [], actorId: userId })
            await writeFile(accessDecisionPath, JSON.stringify({
              installation: sourceName,
              snapshot: { id: story.id, version: draftPl.version },
              userId: editorId,
              withdrawnRoleId: withdrawnRole.id,
              retainedTeamId: retainedTeam.id,
              retainedRoleId: retainedRole.id,
              expectedPermissions: expectedTeamPermissions,
            }), { flag: 'wx', mode: 0o600 })
            await writeFile(challengeDecisionPath, JSON.stringify(challengeDecision), { flag: 'wx', mode: 0o600 })
            await writeFile(revocations, JSON.stringify(decision), { flag: 'wx', mode: 0o600 })
            dispatchPhase = 'source'
            const delivered = await sourceHost.app.processOutbox({ limit: 10 })
            expect(delivered).toMatchObject({ accepted: 1, retrying: 1 })
            const sourceDeliveries = (await source.query(`SELECT target,status,last_outcome FROM public.content_outbox_delivery
              WHERE event_id=$1 ORDER BY target`, [outboxEvent.id])).rows
            expect(sourceDeliveries).toEqual([
              { target: 'accepted-target', status: 'accepted', last_outcome: 'accepted' },
              { target: 'uncertain-target', status: 'pending', last_outcome: 'unknown' },
            ])
            const ledger = externalEffectLedger.filter(entry => entry.eventId === outboxEvent.id)
            expect(ledger).toEqual([
              { eventId: outboxEvent.id, target: 'accepted-target', outcome: 'accepted' },
              { eventId: outboxEvent.id, target: 'uncertain-target', outcome: 'unknown' },
            ])
            await writeFile(deliveryLedgerPath, JSON.stringify({ eventId: outboxEvent.id, targets: ledger }),
              { flag: 'wx', mode: 0o600 })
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
            const baseConfig = hostConfig(restored.databaseUrl)
            const targetConfig = { ...baseConfig, providers: {
              ...baseConfig.providers, storage: { default: localStorage({ directory: restored.storageDirectory }) },
            } }
            restoredHost = await createAppHost(targetConfig, { root: aonidaRepositoryRoot, production: false })
            // No listener is exposed until the external revocation ledger has been replayed.
            expect(await restoredHost.authentication.listUserSessions(userId)).toHaveLength(1)
            const policy = readPolicy(await readFile(revocations, 'utf8'), decision)
            const snapshot = await restoredHost.services.api.findById({
              model: 'story', id: policy.snapshot.id, locale: 'pl',
            })
            expect(snapshot.version).toBe(policy.snapshot.version)
            for (const revoked of policy.sessions)
              await restoredHost.authentication.revokeUserSessions(revoked)
            expect(await restoredHost.authentication.listUserSessions(userId)).toHaveLength(0)
            expect(await restoredHost.authentication.listUserSessions(editorId)).toHaveLength(0)
            const accessDecision = JSON.parse(await readFile(accessDecisionPath, 'utf8'))
            expect(accessDecision).toEqual({
              installation: sourceName,
              snapshot: { id: story.id, version: draftPl.version },
              userId: editorId,
              withdrawnRoleId: withdrawnRole.id,
              retainedTeamId: retainedTeam.id,
              retainedRoleId: retainedRole.id,
              expectedPermissions: expectedTeamPermissions,
            })
            const restoredAccessManagement = restoredHost.services.accessManagement
            const challengeDecisionObserved = JSON.parse(await readFile(challengeDecisionPath, 'utf8'))
            expect(challengeDecisionObserved).toEqual(challengeDecision)
            const restoredChallenge = (await targetPool.query(`SELECT id, "expiresAt" > clock_timestamp() AS live
              FROM public.verification WHERE id = $1 AND identifier = $2`, [challengeDecisionObserved.challengeId, 'mailbox:' + challengeDecisionObserved.userId])).rows
            expect(restoredChallenge).toEqual([{ id: outstandingChallenge.id, live: true }])
            // Operator retirement uses the externally recorded row identity and confirms it was still live.
            const retiredChallenge = await targetPool.query(`DELETE FROM public.verification
              WHERE id = $1 AND identifier = $2 AND "expiresAt" > clock_timestamp() RETURNING id`,
            [challengeDecisionObserved.challengeId, 'mailbox:' + challengeDecisionObserved.userId])
            expect(retiredChallenge.rows).toEqual([{ id: outstandingChallenge.id }])
            const staleCode = await restoredHost.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email-otp', {
              method: 'POST', headers: { origin: baseURL, cookie: challengeCookie, 'content-type': 'application/json' },
              body: JSON.stringify({ email: editorCredentials.email, otp: challengeCode }),
            }), '127.0.0.1')
            expect(staleCode.status).toBe(400)
            const deliveryCountBeforeFreshChallenge = emailMessages.length
            const freshChallenge = await requestEmailCode(restoredHost)
            expect(freshChallenge.status).toBe(200)
            expect(emailMessages.length).toBe(deliveryCountBeforeFreshChallenge + 1)
            expect(/>([0-9]{8})</.test(emailMessages.at(-1)?.html ?? '')).toBe(true)
            const freshChallengeRows = (await targetPool.query(`SELECT id, "expiresAt" > clock_timestamp() AS live FROM public.verification
              WHERE identifier = $1`, ['mailbox:' + editorId])).rows
            expect(freshChallengeRows).toHaveLength(1)
            expect(freshChallengeRows[0]).toMatchObject({ live: true })
            expect(freshChallengeRows[0].id).not.toBe(retiredChallenge.rows[0].id)
            expect((await restoredAccessManagement.resolveUser(editorId))?.permissions).toContain('field.story.title:write')
            for (let attempt = 0; attempt < 2; attempt++)
              await restoredAccessManagement.assignRoles({ userId: accessDecision.userId, roleIds: [], actorId: userId })
            expect((await restoredAccessManagement.resolveUser(editorId))?.permissions).toEqual(expectedTeamPermissions)
            expect((await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))).status)
              .not.toBe('ok')
            expect((await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie: editorCookie } }))).status)
              .not.toBe('ok')
            const replacement = await replaceIntegration(restoredHost.authentication, userId, policy.integration)
            await restoredHost.close()
            restoredHost = await createAppHost(targetConfig, { root: aonidaRepositoryRoot, production: false })
            await replaceIntegration(restoredHost.authentication, userId, policy.integration, replacement)
            const freshEditorSession = await signIn(restoredHost, editorCredentials)
            const freshEditorCookie = freshEditorSession.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            const freshEditor = await restoredHost.authentication.roleActor(new Request(baseURL + '/api/admin/bootstrap', {
              headers: { cookie: freshEditorCookie, origin: baseURL },
            }))
            expect(freshEditor.status).toBe('ok')
            if (freshEditor.status !== 'ok') throw new Error('Recovery editor could not sign in after reconciliation.')
            expect(freshEditor.actor.permissions).toEqual(expectedTeamPermissions)
            expect((await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl' }, { actor: freshEditor.actor }))?.title)
              .toBe('Polish draft')
            await expect(restoredHost.app.api.update({ model: 'story', id: story.id, locale: 'pl',
              expectedVersion: draftPl.version, data: { title: 'Denied after role withdrawal' } }, { actor: freshEditor.actor }))
              .rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
            expect((await restoredHost.services.api.findById({ model: 'story', id: story.id, locale: 'pl' }))?.title)
              .toBe('Polish draft')
            expect(await inspectAccess(restoredHost, baseURL, originalKey, titles)).toEqual({ status: 401 })
            await verifyTitles(restoredHost, replacement)
            expect(await inspectAccess(restoredHost, baseURL, replacement, 'project')).toEqual({ status: 403 })
            const freshResponse = await signIn(restoredHost)
            const freshCookie = freshResponse.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            const freshAuth = await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie: freshCookie } }))
            expect(freshAuth.status).toBe('ok')
            const freshAccess = { actor: freshAuth.actor }
            const galleryOrder = value => value.map(item => [item.asset.assetId, item.asset.caption])
            const expectedGalleryOrder = [[asset.id, 'Document'], [pixelAsset.id, 'Pixel']]
            dispatchPhase = 'restored'
            const ledger = JSON.parse(await readFile(deliveryLedgerPath, 'utf8'))
            const verifyLedger = evidence => {
              if (evidence?.eventId !== outboxEvent.id || evidence.targets?.length !== 2 ||
                  evidence.targets.some(entry => entry.eventId !== outboxEvent.id) ||
                  !evidence.targets.some(entry => entry.target === 'accepted-target' && entry.outcome === 'accepted') ||
                  !evidence.targets.some(entry => entry.target === 'uncertain-target' && entry.outcome === 'unknown'))
                throw new Error('Unconfirmed recovery ledger. Keep delivery fenced.')
            }
            expect(() => verifyLedger({ ...ledger, targets: ledger.targets.slice(1) })).toThrow(/fenced/)
            expect(() => verifyLedger({ ...ledger, eventId: randomUUID() })).toThrow(/fenced/)
            verifyLedger(ledger)
            expect(ledger.targets).toEqual([
              { eventId: ledger.eventId, target: 'accepted-target', outcome: 'accepted' },
              { eventId: ledger.eventId, target: 'uncertain-target', outcome: 'unknown' },
            ])
            const restoredDeliveries = (await targetPool.query(`SELECT target,status,attempts FROM public.content_outbox_delivery
              WHERE event_id=$1 ORDER BY target`, [ledger.eventId])).rows
            expect(restoredDeliveries).toEqual([
              { target: 'accepted-target', status: 'pending', attempts: 0 },
              { target: 'uncertain-target', status: 'pending', attempts: 0 },
            ])
            // Apply the verified two-target ledger together before admitting any worker.
            const reconciled = await targetPool.query(`UPDATE public.content_outbox_delivery
              SET status=CASE WHEN target='accepted-target' THEN 'accepted' ELSE 'exhausted' END,
                  last_outcome=CASE WHEN target='accepted-target' THEN 'accepted' ELSE 'unknown' END,
                  attempts=1,finished_at=clock_timestamp(),
                  last_error_code=CASE WHEN target='uncertain-target' THEN 'RECOVERY_QUARANTINED' END
              WHERE event_id=$1 AND target IN ('accepted-target','uncertain-target') AND status='pending'`, [ledger.eventId])
            expect(reconciled.rowCount).toBe(2)
            expect(await restoredHost.app.processOutbox({ limit: 10 })).toMatchObject({ accepted: 0, retrying: 0, exhausted: 0 })
            expect(dispatchCalls.filter(call => call.phase === 'restored')).toEqual([])
            expect((await targetPool.query(`SELECT target,status,last_outcome FROM public.content_outbox_delivery
              WHERE event_id=$1 ORDER BY target`, [ledger.eventId])).rows).toEqual([
              { target: 'accepted-target', status: 'accepted', last_outcome: 'accepted' },
              { target: 'uncertain-target', status: 'exhausted', last_outcome: 'unknown' },
            ])

            expect(await restoredHost.app.jobs.get(queuedSafeJob.id)).toMatchObject({ status: 'queued', attempts: 0 })
            expect(await restoredHost.app.jobs.processBatch()).toMatchObject({ completed: 1 })
            expect(await restoredHost.app.jobs.get(queuedSafeJob.id)).toMatchObject({ status: 'succeeded', attempts: 1 })
            expect(await restoredHost.app.jobs.processBatch()).toMatchObject({ completed: 0 })
            expect(jobSink).toEqual(['safe-pending-job'])

            // Consult the fake provider's acceptance records separately from the lost response.
            expect(acceptedDeliveries.filter(call => call.eventId === ledger.eventId)).toEqual([
              { phase: 'source', eventId: ledger.eventId, target: 'accepted-target' },
            ])
            dispatchPhase = 'manual'
            expect(await restoredHost.services.database.outbox.retry({
              eventId: ledger.eventId, target: 'uncertain-target',
            })).toMatchObject({ retried: true })
            expect(await restoredHost.app.processOutbox({ limit: 10 })).toMatchObject({ accepted: 1, retrying: 0 })
            expect(acceptedDeliveries.filter(call => call.phase === 'manual')).toEqual([
              { phase: 'manual', eventId: ledger.eventId, target: 'uncertain-target' },
            ])
            expect(dispatchCalls.filter(call => call.target === 'accepted-target')).toEqual([
              { phase: 'source', eventId: ledger.eventId, target: 'accepted-target' },
            ])
            expect((await targetPool.query(`SELECT target,status,last_outcome FROM public.content_outbox_delivery
              WHERE event_id=$1 ORDER BY target`, [ledger.eventId])).rows).toEqual([
              { target: 'accepted-target', status: 'accepted', last_outcome: 'accepted' },
              { target: 'uncertain-target', status: 'accepted', last_outcome: 'accepted' },
            ])
            expect((await restoredHost.app.media.reconcile({}, freshAccess)).issues).toEqual([])
            expect(await references(restoredHost, freshAccess)).toEqual(expectedReferences)
            const published = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl', stage: 'published' }, freshAccess)
            expect(published).toMatchObject({ title: 'Public Polish' })
            expect(galleryOrder(published.gallery)).toEqual(expectedGalleryOrder)
            const draft = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl' }, freshAccess)
            expect(draft).toMatchObject({ title: 'Polish draft', version: draftPl.version })
            expect(galleryOrder(draft.gallery)).toEqual(expectedGalleryOrder)
            await expect(restoredHost.app.media.get(pixelAsset)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
            const mediaFile = await restoredHost.app.media.get(asset, freshAccess)
            expect(Buffer.from(await new Response(mediaFile.body).arrayBuffer())).toEqual(original)
            expect((await restoredHost.app.media.inspect(asset, freshAccess)).sourceVersion).toBe(expectedSourceVersion)
            const pixelFile = await restoredHost.app.media.get(pixelAsset, freshAccess)
            expect(Buffer.from(await new Response(pixelFile.body).arrayBuffer())).toEqual(pixel)
            expect(await renditionVersion(targetPool)).toBe(versionKey)
            const renditionFile = await restoredHost.app.media.get({ ...pixelAsset, renditionId: rendition.renditionId }, freshAccess)
            expect(Buffer.from(await new Response(renditionFile.body).arrayBuffer())).toEqual(pixel)
            const edited = await restoredHost.app.api.update({ model: 'story', id: story.id, locale: 'pl',
              expectedVersion: draft.version, data: { title: 'Edited after recovery' } }, freshAccess)
            expect(edited).toMatchObject({ title: 'Edited after recovery', version: draft.version + 1 })
            const reloaded = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl' }, freshAccess)
            expect(reloaded).toMatchObject({ title: 'Edited after recovery', version: draft.version + 1 })
            expect(galleryOrder(reloaded.gallery)).toEqual(expectedGalleryOrder)
            expect(await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'pl', stage: 'published' }, freshAccess))
              .toMatchObject({ title: 'Public Polish', gallery: published.gallery })
            const english = await restoredHost.app.api.findById({ model: 'story', id: story.id, locale: 'en' }, freshAccess)
            expect(english).toMatchObject({ title: 'Public English' })
            expect(galleryOrder(english.gallery)).toEqual(expectedGalleryOrder)
            expect(await references(restoredHost, freshAccess)).toEqual(expectedReferences)
            expect((await restoredHost.app.auth.authenticate(new Request(baseURL + '/', { headers: { cookie } }))).status).not.toBe('ok')
            expect(dispatchCalls.filter(call => call.target === 'accepted-target')).toHaveLength(1)
            expect(jobSink).toEqual(['safe-pending-job'])
            expect(await storageManifest(restored.storageDirectory)).toEqual(restored.manifest)
            return {
              snapshotElapsedMs: restored.snapshotElapsedMs, restoreElapsedMs: restored.restoreElapsedMs,
              revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: aonidaRepositoryRoot, encoding: 'utf8' }).trim(),
              integration: { retired: 401, titleRead: 200, projectRead: 403, activeReplacements: 1 },
            }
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

test('the recovery policy rejects missing categories, mismatched snapshots and unexpected material', () => {
  const policy = { installation: 'source', snapshot: { version: 3 }, sessions: ['owner'], integration: { retiredId: 'old' } }
  for (const key of Object.keys(policy)) {
    const incomplete = { ...policy, [key]: undefined }
    expect(() => readPolicy(JSON.stringify(incomplete), policy)).toThrow(key)
  }
  expect(() => readPolicy(JSON.stringify({ ...policy, snapshot: { version: 4 } }), policy)).toThrow('snapshot')
  expect(() => readPolicy(JSON.stringify({ ...policy, extra: true }), policy)).toThrow('Unexpected')
})
