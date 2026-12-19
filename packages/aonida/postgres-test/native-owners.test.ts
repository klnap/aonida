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
      await sql`INSERT INTO cms_content_release (id,name,status,entries,created_by) VALUES (${id},'News','draft','[]',${id})`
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
      expect(result.native).toHaveLength(13)
      expect(await sql`SELECT name FROM aonida_workflows.mikro_orm_migrations`).toEqual([{ name: 'Native0001_workflows' }])
      // Applications may already own a user-defined collection named tags.
      await sql`CREATE TABLE public.tags (id text PRIMARY KEY)`
      // Upgrade an installation that already completed the original native owner transition.
      await sql`DROP TABLE aonida_content.tag_assignments, aonida_content.tags, aonida_content.edit_evidence, aonida_content.field_leases`
      await sql`DELETE FROM aonida_content.mikro_orm_migrations WHERE name IN ('Native0002_content', 'Native0003_content', 'Native0004_content')`
      expect((await migrate({ url, folder })).native).toMatchObject([{ owner: 'native:content', applied: ['Native0002_content', 'Native0003_content', 'Native0004_content'] }])
      expect(await migrate({ url, folder })).toEqual({ adopted: [], applied: [] })
      expect((await sql`SELECT id,name,executed_at FROM mikro_orm_migrations ORDER BY id`).slice(0, original.length)).toEqual(original)
      expect(await sql`SELECT 'aonida_jobs.cms_job_execution'::regclass::oid AS oid`).toEqual([job])
      expect(await sql`SELECT oid, conname, conindid FROM pg_constraint
        WHERE conrelid IN ('auth.cms_user_roles'::regclass,'auth.cms_users'::regclass,'auth.session'::regclass)
        ORDER BY oid`).toEqual(constraints)
      expect(await sql`SELECT a.id AS account,s.id AS session,r.name FROM auth.account a
        JOIN auth.session s USING ("userId") JOIN auth.cms_user_roles g ON g.user_id=s."userId"
        JOIN auth.cms_roles r ON r.id=g.role_id WHERE a.id=${id}`).toEqual([{ account: id, session: id, name: 'Editor' }])
      await expect(sql`DELETE FROM auth.cms_roles WHERE id='editor'`).rejects.toMatchObject({ code: '23001' })
      expect(await sql`SELECT j.id, j.status, u.user_id, r.name, n.idempotency_key FROM aonida_jobs.cms_job_execution j
        JOIN auth.cms_users u ON u.user_id=j.actor_id JOIN aonida_publication.cms_content_release r ON r.created_by=u.user_id
        JOIN aonida_notifications.cms_notifications n ON n.recipient_id=u.user_id WHERE j.id=${id}`)
        .toEqual([{ id, status: 'queued', user_id: id, name: 'News', idempotency_key: 'once' }])
      expect(await sql`SELECT m.storage,m.object_key,r.record_id,t.document_id FROM aonida_media.media m
        JOIN aonida_media.media_reference r ON m.id=r.asset_id JOIN aonida_comments.editorial_comment_threads t ON t.document_id=r.owner_id`)
        .toEqual([{ storage: 'original', object_key: 'kept/key', record_id: 'rev_kept', document_id: 'doc_kept' }])
      expect(await sql`SELECT k.conname FROM pg_constraint k JOIN pg_class s ON s.oid=k.conrelid
        JOIN pg_class t ON t.oid=k.confrelid WHERE k.contype='f' AND s.relnamespace<>t.relnamespace`).toEqual([])
      const db = await postgres({ url, migrations: { folder } }).initialize(compileAppSchema({ models: [] }))
      try {
        expect((await db.operations!.migrationStatus()).owners).toHaveLength(13)
        await sql`CREATE TABLE public.cms_job_execution (id uuid)`
        await expect(migrate({ url, folder })).rejects.toThrow('native:jobs')
        await sql`DROP TABLE public.cms_job_execution`
        await sql`ALTER TABLE aonida_jobs.mikro_orm_migrations RENAME TO displaced`
        expect(await db.operations!.migrationStatus()).toMatchObject({ state: 'incompatible', detail: expect.stringContaining('native:jobs') })
        await expect(migrate({ url, folder })).rejects.toThrow('native:jobs')
        await expect(createApp({ models: [], database: { url, migrations: folder },
          authentication: { baseURL: 'https://app.example.test', secret: crypto.randomUUID() } }, { production: true }))
          .rejects.toMatchObject({ code: 'DATABASE_MIGRATION_ERROR' })
        expect(await sql`SELECT to_regclass('aonida_jobs.mikro_orm_migrations') AS history`).toEqual([{ history: null }])
      } finally { await db.close() }
    })
  } finally { await fixture.dispose() }
}, 30000)
