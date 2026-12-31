import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { migrate, diffSchema } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

for (const drafts of [false, true]) for (const history of [false, true]) {
  test(`localized lifecycle drafts=${drafts} history=${history}`, async () => {
    await withDatabase(async (url, sql) => {
      const model = 'editorial'
      const models = [{ id: model, localization: 'field' as const,
        lifecycle: { drafts, revisions: history ? { max: 2, maxAge: '180d' as const } : false },
        fields: [{ name: 'title', type: 'text' as const, localized: true },
          { name: 'slug', type: 'text' as const, localized: false }] }]
      await migrate({ url, folder: playgroundMigrations })
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const plan = await diffSchema({ url, schema })
      await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
      expect(await diffSchema({ url, schema })).toEqual([])
      const app = await createAppServices({ models, database: postgres({ url }) })
      const api = app.api
      try {
        const created = await api.create({ model, locale: 'en', data: { title: 'First', slug: 'first' } })
        expect(created.version).toBe(1)
        if (!drafts && !history) {
          // Simulate an existing plain model before universal parent versions.
          await sql`ALTER TABLE editorial DROP COLUMN version`
          const upgrade = await diffSchema({ url, schema })
          expect(upgrade).toHaveLength(1)
          expect(upgrade[0]).toMatch(/add( column)? "version".*default 1/i)
          await sql.unsafe(upgrade[0]!)
          expect(await diffSchema({ url, schema })).toEqual([])
          expect((await sql`SELECT version FROM editorial`)[0]!.version).toBe(1)
        }
        const key = { model, locale: 'en', id: created.id }
        expect((await sql`SELECT slug FROM editorial`)[0]!.slug).toBe(drafts ? null : 'first')
        expect(Boolean((await sql`SELECT to_regclass('editorial_revisions') AS name`)[0]!.name)).toBe(history || drafts)
        if (!drafts) {
          await expect(api.publish({ ...key, expectedVersion: 1 })).rejects.toMatchObject({ code: 'PUBLISHING_DISABLED' })
          await expect(api.update({ ...key, mode: 'autosave', data: { title: 'bad' } })).rejects.toMatchObject({ code: 'INVALID_OPERATION' })
        }
        const changed = (drafts: boolean, revisions: boolean) => compilePostgresSchema(compileAppSchema({
          models: models.map(entry => ({ ...entry, lifecycle: { drafts, revisions } })),
        }))
        await expect(diffSchema({ url, schema: changed(!drafts, history) })).rejects.toThrow(/lifecycle transition/)
        const incompatible = await postgres({ url, migrations: { folder: playgroundMigrations } }).initialize(compileAppSchema({
          models: models.map(entry => ({ ...entry, lifecycle: { drafts: !drafts, revisions: history } })),
        }))
        try {
          expect(await incompatible.operations!.migrationStatus()).toMatchObject({
            state: 'incompatible', detail: expect.stringContaining('lifecycle transition'),
          })
        } finally { await incompatible.close?.() }
        if (drafts || history) await expect(diffSchema({ url, schema: changed(drafts, !history) })).rejects.toThrow(/lifecycle transition/)
        expect((await api.findById(key))?.title).toBe('First')
        const missing = await api.find({ model, locale: 'pl', sort: ['title'], pagination: { total: true } })
        expect(missing).toMatchObject({ results: [], pagination: { total: { items: 0 } } })
        expect(await api.count({ model, locale: 'en' })).toBe(1)
        if (created.version === undefined) throw Error('Expected document version')
        let version = created.version
        if (drafts) {
          await api.publish({ ...key, expectedVersion: 1 })
          version = 2
        }
        const pl = await api.createLocale({ ...key, locale: 'pl', expectedVersion: version, data: { title: 'Polska' } })
        if (pl.version === undefined) throw Error('Expected document version')
        version = pl.version
        let protectedId
        if (history) {
          protectedId = (await api.findRevisions(key)).results.at(-1)!.id
          await api.setRevisionCheckpoint({ ...key, revisionId: protectedId, name: 'First' })
        } else await expect(api.findRevisions(key)).rejects.toMatchObject({ code: 'PUBLISHING_DISABLED' })
        let bound: string | undefined
        for (let i = 0; i < 6; i++) {
          const saved = await api.update({ ...key, expectedVersion: version, ...(drafts ? { mode: 'autosave' as const } : {}), data: { title: 'Change ' + i } })
          if (saved.version === undefined) throw Error('Expected document version')
          version = saved.version
          if (drafts && history && i === 0) {
            bound = (await api.findRevisions(key)).results[0]!.id
            const entries = [{ model, documentId: key.id, operation: 'publish', locales: ['en'], revisionIds: [bound], expectedVersion: version }]
            await sql`INSERT INTO public.cms_content_release (id, name, created_by, status, entries)
              VALUES (gen_random_uuid(), 'Review', 'owner', 'draft', ${JSON.stringify(entries)}::jsonb)`
          }
        }
        expect((await api.findById(key))?.title).toBe('Change 5')
        const selection = { model, locale: 'en', sort: ['title'], pagination: { limit: 1, total: true },
          where: { or: [{ title: { eq: 'Change 5' } }, { id: { eq: 'missing' } }] } }
        expect(await api.find(selection)).toMatchObject({ results: [{ id: key.id, title: 'Change 5' }], pagination: { total: { items: 1 } } })
        expect(await api.find({ ...selection, pagination: { page: 2, limit: 1, total: true } })).toMatchObject({ results: [], pagination: { total: { items: 1 } } })
        expect(await api.find({ ...selection, where: { and: [{ slug: { eq: 'absent' } }, selection.where] } }))
          .toMatchObject({ results: [], pagination: { total: { items: 0 } } })
        expect((await api.findById({ ...key, locale: 'pl' }))?.title).toBe('Polska')
        if (version) await expect(api.update({ ...key, expectedVersion: version - 1, data: { title: 'Stale' } })).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        if (drafts) {
          const repeated = await api.update({ ...key, expectedVersion: version, mode: 'autosave', data: { title: 'Change 5' } })
          expect(repeated.version).toBe(version)
          expect((await api.findById({ ...key, stage: 'published' }))?.title).toBe('First')
          expect(await sql`SELECT id FROM editorial_revisions WHERE status='draft' AND locale='en'`).toHaveLength(1)
          await api.publish({ ...key, expectedVersion: version! })
          version = version! + 1
          expect((await api.findById({ ...key, stage: 'published' }))?.title).toBe('Change 5')
        }
        if (history) {
          const rows = await sql`SELECT snapshot FROM editorial_revisions WHERE status='historical' AND locale='en'`
          expect(rows).toHaveLength(bound ? 4 : 3)
          if (bound) {
            expect((await api.findRevision({ ...key, revisionId: bound }))?.snapshot).toMatchObject({ title: 'Change 0' })
            await sql`UPDATE public.cms_content_release SET status='completed' WHERE name='Review'`
          }
          // An age cutoff can prune within the count limit, never a named checkpoint or publication base.
          await sql`UPDATE editorial_revisions SET created_at = NOW() - INTERVAL '181 days' WHERE locale='en'`
          await api.restoreRevision({ ...key, revisionId: protectedId!, expectedVersion: version! })
          expect((await api.findById(key))?.title).toBe('First')
          expect(await sql`SELECT id FROM editorial_revisions WHERE id=${protectedId}`).toHaveLength(1)
          expect(await sql`SELECT id FROM editorial_revisions WHERE locale='en' AND status='historical'
            AND created_at < NOW() - INTERVAL '180 days' AND operation <> 'publish' AND id <> ${protectedId}`).toHaveLength(0)
          if (bound) expect(await sql`SELECT id FROM editorial_revisions WHERE id=${bound}`).toHaveLength(0)
        } else if (drafts) expect(await sql`SELECT id FROM editorial_revisions WHERE status='historical'`).toHaveLength(0)
        if (drafts) {
          const manual = await createAppServices({ models: models.map(entry => ({ ...entry,
            lifecycle: { ...entry.lifecycle, drafts: { autosave: false } } })), database: postgres({ url }) })
          try {
            await expect(manual.api.update({ ...key, data: { title: 'Unexpected' }, mode: 'autosave', expectedVersion: version }))
              .rejects.toMatchObject({ code: 'INVALID_OPERATION' })
            expect((await manual.api.findById(key))?.title).toBe(history ? 'First' : 'Change 5')
          } finally { await manual.close() }
        }
        if (drafts && !history) {
          const polish = { ...key, locale: 'pl' }
          await api.publish({ ...polish, expectedVersion: version! })
          await api.update({ ...key, expectedVersion: version! + 1, data: { slug: 'english' } })
          await api.update({ ...polish, expectedVersion: version! + 2, data: { slug: 'polish' } })
          await api.publish({ ...polish, expectedVersion: version! + 3, includeShared: true })
          await api.update({ ...key, expectedVersion: version! + 4, mode: 'autosave', data: { title: 'Edited' } })
          await expect(api.publish({ ...key, expectedVersion: version! + 5, includeShared: true }))
            .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
          expect(await api.findById({ ...key, stage: 'published' })).toMatchObject({ slug: 'polish' })
          expect(await api.findById(key)).toMatchObject({ slug: 'english', title: 'Edited' })
          expect(await sql`SELECT id FROM editorial_revisions WHERE status='historical'`).toHaveLength(0)
        }
        const extra = await api.create({ model, locale: 'en', data: { title: 'AAA', slug: 'extra' } })
        const broad = { ...selection, where: { or: [{ id: { eq: key.id } }, { title: { eq: 'AAA' } }] } }
        expect(await api.find(broad)).toMatchObject({ results: [{ id: extra.id }], pagination: { total: { items: 2, pages: 2 } } })
        expect(await api.find({ ...broad, pagination: { page: 2, limit: 1, total: true } })).toMatchObject({ results: [{ id: key.id }], pagination: { total: { items: 2 } } })
        expect(await api.count({ model, locale: 'pl' })).toBe(1)
        // A localized sort tie straddles the page boundary. Neither a different
        // translation nor an unpublished draft may inflate the published total.
        const twin = await api.create({ model, locale: 'en', data: { title: 'AAA', slug: 'twin' } })
        const tied = { ...selection, where: { title: { eq: 'AAA' } } }
        const ordered = [extra.id, twin.id].sort()
        expect(await api.find(tied)).toMatchObject({ results: [{ id: ordered[0] }], pagination: { total: { items: 2 } } })
        expect(await api.find({ ...tied, pagination: { page: 2, limit: 1, total: true } })).toMatchObject({ results: [{ id: ordered[1] }], pagination: { total: { items: 2 } } })
        expect(await api.find({ ...tied, pagination: { page: 3, limit: 1, total: true } })).toMatchObject({ results: [], pagination: { total: { items: 2 } } })
        expect(await api.count({ model, locale: 'en', where: tied.where })).toBe(2)
        if (drafts) {
          await api.publish({ model, locale: 'en', id: twin.id, expectedVersion: 1 })
          expect(await api.find({ ...tied, stage: 'published' })).toMatchObject({ results: [{ id: twin.id }], pagination: { total: { items: 1 } } })
          expect(await api.count({ model, locale: 'en', where: tied.where, stage: 'published' })).toBe(1)
        }
        if (!drafts && !history) {
          const base = version!
          const edit = { ...key, mergeDisjoint: true as const, expectedVersion: base }
          await api.update({ ...edit, data: { title: 'English' } })
          const localized = await api.update({ ...edit, locale: 'pl', data: { title: 'Polski' } })
          expect(localized.version).toBe(base + 2)
          const shared = await api.update({ ...edit, data: { slug: 'shared' } })
          await expect(api.update({ ...edit, locale: 'pl', data: { slug: 'competing' } }))
            .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
          expect(await api.findById(key)).toMatchObject({ title: 'English', slug: 'shared' })
          const evidence = await sql`SELECT paths FROM public.edit_evidence WHERE document_id = ${key.id}`
          expect(evidence).toHaveLength(1)
          expect(Object.values(evidence[0]!.paths ?? {})).toEqual(expect.arrayContaining([base + 1, base + 2, base + 3]))
          expect(shared.version).toBe(base + 3)
        }
      } finally { await app.close() }
    })
  }, 60000)
}

test('unlocalized drafts retain their publication base without accumulating history', async () => {
  await withDatabase(async (url, sql) => {
    const model = 'brief'
    const models = [{ id: model, localization: 'none' as const, lifecycle: { drafts: true, revisions: false },
      fields: [{ name: 'title', type: 'text' as const }] }]
    await migrate({ url, folder: playgroundMigrations })
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      const { api } = app
      const { id } = await api.create({ model, data: { title: 'Initial' } })
      const key = { model, id }
      const snapshots = async () => [...await sql`SELECT snapshot, base_snapshot FROM brief_revisions WHERE document_id = ${id}`]
      await api.update({ ...key, expectedVersion: 1, data: { title: 'Ready' } })
      expect(await snapshots()).toEqual([{ snapshot: { title: 'Ready' }, base_snapshot: null }])
      await api.publish({ ...key, expectedVersion: 2 })
      expect(await snapshots()).toEqual([])
      await api.update({ ...key, expectedVersion: 3, data: { title: 'Pending' } })
      expect(await snapshots()).toEqual([{ snapshot: { title: 'Pending' }, base_snapshot: { title: 'Ready' } }])
      expect(await api.findById({ ...key, stage: 'published' })).toMatchObject({ title: 'Ready' })
      await api.discardDraft({ ...key, expectedVersion: 4 })
      expect(await api.findById(key)).toMatchObject({ title: 'Ready' })
      expect(await api.unpublish({ ...key, expectedVersion: 5 })).toBe(true)
      expect(await api.findById({ ...key, stage: 'published' })).toBeNull()
      expect(await api.findById(key)).toMatchObject({ title: 'Ready' })
      expect(await snapshots()).toEqual([{ snapshot: { title: 'Ready' }, base_snapshot: { title: 'Ready' } }])
    } finally { await app.close() }
  })
}, 60000)
