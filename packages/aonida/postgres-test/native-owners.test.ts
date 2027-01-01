import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { createApp } from '../src/application/instance.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { migrate, postgres } from '../src/database/postgres/index.js'
import { nativeBaseline } from '../src/database/postgres/native-owners.js'
import { migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('adopts populated native tables in place and rolls back a failed transition with its histories', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  const { folder } = fixture
  const last = join(folder, 'orm', nativeBaseline + '.ts')
  try {
    await withDatabase(async (url, sql) => {
      await rename(last, last + '.pending')
      await migrate({ url, folder })
      await rename(last + '.pending', last)
      const id = crypto.randomUUID()
      await sql`INSERT INTO auth."user" (id,name,email,"emailVerified") VALUES (${id},'Owner','owner@example.test',true)`
      await sql`INSERT INTO cms_users (user_id,status) VALUES (${id},'active')`
      await sql`INSERT INTO auth.account (id,"accountId","providerId","userId","updatedAt")
        VALUES (${id},${id},'credential',${id},now())`
      await sql`INSERT INTO auth.session (id,token,"userId","expiresAt","updatedAt")
        VALUES (${id},${crypto.randomUUID()},${id},now()+interval '1 hour',now())`
      await sql`INSERT INTO cms_roles (id,name) VALUES ('editor','Editor')`
      await sql`INSERT INTO cms_user_roles (user_id,role_id) VALUES (${id},'editor')`
      const constraints = await sql`SELECT oid, conname, conindid FROM pg_constraint
        WHERE conrelid IN ('cms_user_roles'::regclass,'cms_users'::regclass,'auth.session'::regclass)
        ORDER BY oid`
      await sql`INSERT INTO cms_job_execution (id,job_name,input,status,scheduled_at,max_attempts,actor_type,actor_id)
        VALUES (${id},'example.run','{}','queued',now(),2,'user',${id})`
      await sql`INSERT INTO cms_content_release (id,name,status,entries,created_by) VALUES (${id},'News','draft',${JSON.stringify([{ model:'story', documentId:'doc-kept', operation:'publish', locales:['en'], expectedVersion:1, includeShared:true }])}::jsonb,${id})`
      await sql`INSERT INTO cms_notifications (id,recipient_id,type,category,data,idempotency_key,created_at)
        VALUES (${id},${id},'mention','comments','{}','once',now())`
      await sql`INSERT INTO editorial_comment_threads (id,model,document_id,anchor_key,anchor,created_at)
        VALUES ('thread','story','doc_kept','body','{}',now())`
      await sql`INSERT INTO media_objects (model,id,storage,object_key,state,kind,created_at)
        VALUES ('asset','asset_kept','original','kept/key','ready','image',now())`
      await sql`INSERT INTO media_references VALUES ('asset','asset_kept','story','doc_kept','revision','rev_kept','','cover')`
      const original = await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`
      const [job] = await sql`SELECT 'cms_job_execution'::regclass::oid AS oid`
      // A late failure must roll back earlier owners as well as the managed Media rename.
      await sql`CREATE TABLE unexpected (actor text REFERENCES cms_users(user_id))`
      await expect(migrate({ url, folder })).rejects.toThrow('native:auth')
      expect(await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`).toEqual(original)
      expect(await sql`SELECT to_regclass('auth.mikro_orm_migrations') AS history, to_regclass('public.media_objects') AS media`)
        .toEqual([{ history: null, media: 'media_objects' }])
      await sql`DROP TABLE unexpected`
      const result = await migrate({ url, folder })
      expect(result.native).toHaveLength(14)
      expect(await sql`SELECT entries, campaign_count FROM public.cms_content_release WHERE id=${id}`).toEqual([{ entries:[{ model:'story', documentId:'doc-kept', operation:'publish', locales:['en'], expectedVersion:1, includeShared:true }], campaign_count:0 }])
      expect(await sql`SELECT name FROM public.mikro_orm_migrations_native_workflows`).toEqual([{ name: 'Native0001_workflows' }])
      expect(await sql`SELECT name FROM public.mikro_orm_migrations_native_operations`).toEqual([{ name: 'Native0001_operations' }])
      // Applications may already own a user-defined collection named tags.
      await sql`CREATE TABLE public.tags (id text PRIMARY KEY)`
      // The forward transition must preserve the public application collection named tags.
      const legacy = await sql`SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname LIKE 'mikro_orm_migrations_native_%' AND relkind='r'`
      expect(legacy).toHaveLength(14)
      await sql`ALTER TABLE public.mikro_orm_migrations_native_content RENAME TO displaced_content`
      await expect(migrate({ url, folder })).rejects.toThrow('native:content')
      await sql`ALTER TABLE public.displaced_content RENAME TO mikro_orm_migrations_native_content`
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
      expect((await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`).slice(0, original.length)).toEqual(original)
      expect(await sql`SELECT 'public.cms_job_execution'::regclass::oid AS oid`).toEqual([job])
      expect(await sql`SELECT oid, conname, conindid FROM pg_constraint
        WHERE conrelid IN ('public.cms_user_roles'::regclass,'public.cms_users'::regclass,'public.session'::regclass)
        ORDER BY oid`).toEqual(constraints)
      expect(await sql`SELECT a.id AS account,s.id AS session,r.name FROM public.account a
        JOIN public.session s USING ("userId") JOIN public.cms_user_roles g ON g.user_id=s."userId"
        JOIN public.cms_roles r ON r.id=g.role_id WHERE a.id=${id}`).toEqual([{ account: id, session: id, name: 'Editor' }])
      await expect(sql`DELETE FROM public.cms_roles WHERE id='editor'`).rejects.toMatchObject({ code: '23001' })
      expect(await sql`SELECT j.id, j.status, u.user_id, r.name, n.idempotency_key FROM public.cms_job_execution j
        JOIN public.cms_users u ON u.user_id=j.actor_id JOIN public.cms_content_release r ON r.created_by=u.user_id
        JOIN public.cms_notifications n ON n.recipient_id=u.user_id WHERE j.id=${id}`)
        .toEqual([{ id, status: 'queued', user_id: id, name: 'News', idempotency_key: 'once' }])
      expect(await sql`SELECT m.storage,m.object_key,r.record_id,t.document_id FROM public.media m
        JOIN public.media_reference r ON m.id=r.asset_id JOIN public.editorial_comment_threads t ON t.document_id=r.owner_id`)
        .toEqual([{ storage: 'original', object_key: 'kept/key', record_id: 'rev_kept', document_id: 'doc_kept' }])
      expect(await sql`SELECT k.conname FROM pg_constraint k JOIN pg_class s ON s.oid=k.conrelid
        JOIN pg_class t ON t.oid=k.confrelid WHERE k.contype='f' AND s.relnamespace<>t.relnamespace`).toEqual([])
      const db = await postgres({ url, migrations: { folder } }).initialize(compileAppSchema({ models: [] }))
      try {
        expect((await db.operations!.migrationStatus()).owners).toHaveLength(14)
        await sql`CREATE TABLE aonida_jobs.cms_job_execution (id uuid)`
        await expect(migrate({ url, folder })).rejects.toThrow('native:jobs')
        await sql`DROP TABLE aonida_jobs.cms_job_execution`
        await sql`ALTER TABLE public.mikro_orm_migrations_native_jobs RENAME TO displaced`
        expect(await db.operations!.migrationStatus()).toMatchObject({ state: 'incompatible', detail: expect.stringContaining('native:jobs') })
        await expect(migrate({ url, folder })).rejects.toThrow('native:jobs')
        await expect(createApp({ models: [], database: { url, migrations: folder },
          authentication: { baseURL: 'https://app.example.test', secret: crypto.randomUUID() } }, { production: true }))
          .rejects.toMatchObject({ code: 'DATABASE_MIGRATION_ERROR' })
        expect(await sql`SELECT to_regclass('public.mikro_orm_migrations_native_jobs') AS history`).toEqual([{ history: null }])
      } finally { await db.close() }
    })
  } finally { await fixture.dispose() }
}, 30000)

test('consolidated locale history upgrades in place and rejects an unrecorded partial extension', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      const folder = fixture.folder
      await migrate({ url, folder })
      // Reconstruct the prior native baseline on this otherwise empty disposable installation.
      await sql`ALTER TABLE cms_content_locales DROP COLUMN language_group, DROP COLUMN fallback_locale`
      await sql`DELETE FROM mikro_orm_migrations_native_localization WHERE name = 'Native0002_locale_routing'`
      await sql`INSERT INTO cms_content_locales (code, label, direction) VALUES ('en-GB', 'English', 'ltr')`
      const original = await sql`SELECT * FROM mikro_orm_migrations_native_localization`
      const locales = await sql`SELECT * FROM cms_content_locales ORDER BY code`
      await sql`ALTER TABLE cms_content_locales ADD COLUMN language_group text`
      await expect(migrate({ url, folder })).rejects.toThrow('native:localization')
      expect(await sql`SELECT * FROM mikro_orm_migrations_native_localization`).toEqual(original)
      await sql`ALTER TABLE cms_content_locales DROP COLUMN language_group`
      await migrate({ url, folder })
      await migrate({ url, folder })
      expect(await sql`SELECT * FROM mikro_orm_migrations_native_localization ORDER BY id`).toEqual([
        ...original, expect.objectContaining({ name: 'Native0002_locale_routing' }),
      ])
      expect(await sql`SELECT * FROM cms_content_locales ORDER BY code`)
        .toEqual(locales.map(locale => ({ ...locale, language_group: null, fallback_locale: null })))
    })
  } finally { await fixture.dispose() }
}, 30000)

test('jobs upgrade retains existing executions, records one receipt and rejects partial storage', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      const folder = fixture.folder
      await migrate({ url, folder })
      await sql`ALTER TABLE cms_job_execution DROP COLUMN priority, DROP COLUMN blocked_by_failure`
      await sql`DELETE FROM mikro_orm_migrations_native_jobs WHERE name = 'Native0002_jobs'`
      const id = crypto.randomUUID()
      await sql`INSERT INTO cms_job_execution (id,job_name,input,status,scheduled_at,max_attempts)
        VALUES (${id},'test.upgrade','{}','queued',now(),3)`
      await migrate({ url, folder })
      await migrate({ url, folder })
      expect(await sql`SELECT priority, blocked_by_failure, status FROM cms_job_execution WHERE id = ${id}`)
        .toEqual([{ priority: 0, blocked_by_failure: null, status: 'queued' }])
      expect(await sql`SELECT name FROM mikro_orm_migrations_native_jobs ORDER BY id`)
        .toEqual([{ name: 'Native0001_jobs' }, { name: 'Native0002_jobs' }])
      await sql`ALTER TABLE cms_job_execution DROP COLUMN blocked_by_failure`
      await expect(migrate({ url, folder })).rejects.toThrow('native:jobs')
    })
  } finally { await fixture.dispose() }
}, 30000)

test('campaign migration preserves consolidated scheduled revision entries and rejects partial storage', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      const folder = fixture.folder
      await migrate({ url, folder })
      await sql`DROP TABLE cms_release_checkpoint, cms_release_member`
      await sql`ALTER TABLE cms_content_release DROP COLUMN campaign_count`
      await sql`DELETE FROM mikro_orm_migrations_native_publication WHERE name IN ('Native0002_publication','Native0003_publication')`
      const id = crypto.randomUUID()
      const entries = [{ model: 'pages', documentId: 'original', locales: ['pl'], operation: 'publish',
        expectedVersion: 4, includeShared: true, revisionIds: ['rev_00000000000000000000000000'] }]
      await sql`INSERT INTO cms_content_release (id, name, status, entries, created_by, scheduled_at, time_zone, execution_id)
        VALUES (${id}, 'Scheduled', 'scheduled', ${JSON.stringify(entries)}::jsonb, 'owner', now(), 'UTC', ${id})`
      await migrate({ url, folder })
      await migrate({ url, folder })
      expect(await sql`SELECT status, entries, execution_id, campaign_count FROM cms_content_release WHERE id = ${id}`)
        .toEqual([{ status: 'scheduled', entries, execution_id: id, campaign_count: 0 }])
      expect(await sql`SELECT name FROM mikro_orm_migrations_native_publication ORDER BY id`)
        .toEqual([{ name: 'Native0001_publication' }, { name: 'Native0002_publication' }, { name: 'Native0003_publication' }])
      await sql`ALTER TABLE cms_release_checkpoint DROP COLUMN author`
      await expect(migrate({ url, folder })).rejects.toThrow('native:publication')
    })
  } finally { await fixture.dispose() }
}, 30000)
