import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { Model, text } from '../../packages/aonida/src/models/declarations.js'
import { migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { createRegisteredMigrations } from '../../packages/aonida/src/database/postgres/registered-owners.js'
import { measureRequiredFields } from '../../packages/aonida/src/database/postgres/impact-counts.js'
import { impactReport, migrationBaseline, migrationChanges } from '../../packages/aonida/src/database/postgres/impact-plan.js'
import { migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

test('a late published gap blocks the generated migration without changing data or history', async () => {
  const fixture = await migrationFolder(undefined, true)
  const schema = (required: boolean) => compileAppSchema({ models: [Model({
    name: 'story', localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: { headline: text({ required }) },
  })] })
  try {
    await withDatabase(async (url, sql) => {
      const options = { url, folder: fixture.folder }
      const before = schema(false)
      const after = schema(true)
      await migrate(options)
      await createRegisteredMigrations(before, { ...options, name: 'Optional' })
      await migrate(options)
      await sql`INSERT INTO story(id, headline, published_at)
        SELECT 'row' || n, CASE WHEN n > 3 THEN 'published' END, now() FROM generate_series(1,12) n`
      await sql`INSERT INTO story_revisions(id,document_id,status,operation,version,snapshot)
        VALUES ('draft','row4','draft','update',2,'{"headline":null}'),
               ('old','row4','historical','update',1,'{"headline":null}')`
      const baseline = migrationBaseline(before)
      const plan = migrationChanges(baseline, migrationBaseline(after))
      const review = async () => impactReport(plan, await measureRequiredFields(url, after, plan.changes))
      expect(await review()).toMatchObject({ status: 'blocked', changes: [
        { measurement: { missingRecords: 3, drafts: 1 } },
      ] })
      const declaration = join(import.meta.dirname, '../../packages/aonida/src/models/declarations.ts')
      const cli = join(import.meta.dirname, '../../packages/aonida/src/cli.ts')
      await writeFile(join(fixture.folder, 'app.config.ts'), `
        import { Model, text } from ${JSON.stringify(declaration)}
        process.stdout.write('consumer startup log')
        export default { database: { url: process.env.DATABASE_URL, migrations: ${JSON.stringify(fixture.folder)} }, models: [Model({
          name: 'story', localization: 'none', lifecycle: { drafts: true, revisions: true },
          schema: { headline: text({ required: true }) },
        })] }
      `)
      await writeFile(join(fixture.folder, 'prior.json'), JSON.stringify({ baseline }))
      const invoke = (command: string, ...args: string[]) => spawnSync('bun', [cli, command, ...args], {
        cwd: fixture.folder, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url },
      })
      const offline = invoke('migration:review', 'prior.json', '--json')
      expect(offline.status).toBe(2)
      expect(JSON.parse(offline.stdout)).toMatchObject({ status: 'unresolved' })
      const connected = invoke('migration:review', 'prior.json', '--database', '--json')
      expect(connected.status).toBe(1)
      expect(JSON.parse(connected.stdout)).toMatchObject({ status: 'blocked', changes: [{ measurement: { missingRecords: 3 } }] })
      const human = invoke('migration:review', 'prior.json', '--database')
      expect(human.status).toBe(1)
      expect(human.stdout + human.stderr).toMatch(/missingRecords.{1,12}3/)
      await sql.begin(async tx => {
        await tx.unsafe('LOCK TABLE story IN ACCESS EXCLUSIVE MODE')
        expect(await review()).toMatchObject({ status: 'unresolved', changes: [
          { measurement: { evidence: 'unknown' } },
        ] })
      })
      await sql`UPDATE story SET headline='backfill' WHERE headline IS NULL`
      expect((await review()).status).toBe('safe')
      const generated = invoke('migration:create', 'Required', '--baseline', 'prior.json')
      expect(generated.status, generated.stdout + generated.stderr).toBe(0)
      expect(generated.stdout + generated.stderr).toMatch(/Created .*Required/)
      const history = () => sql`SELECT name FROM public.mikro_orm_migrations ORDER BY id`
      const recorded = await history()
      await sql`UPDATE story SET headline=NULL WHERE id='row5'`
      await expect(migrate(options)).rejects.toThrow()
      expect(await history()).toEqual(recorded)
      expect(await sql`SELECT id FROM story WHERE headline IS NULL`).toEqual([{ id: 'row5' }])
      await sql`UPDATE story SET headline='fixed' WHERE id='row5'`
      await migrate(options)
      expect(await history()).toHaveLength(recorded.length + 1)
    })
  } finally { await fixture.dispose() }
}, 60000)
