import { createAppServices } from 'aonida/internal'
import { expect, test } from 'vite-plus/test'
import { importExportModule } from "../../packages/modules/content-transfer/module.js"
import { migrate, postgres } from 'aonida/database/postgres'
import { migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

test('native user references resolve active identities and preserve historical values after deactivation', async () => {
  const migrations = await migrationFolder(undefined, true)
  try {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: migrations.folder })
      await sql.unsafe(`CREATE TABLE public.notes (
        id text PRIMARY KEY, version integer NOT NULL DEFAULT 1, title text, reviewer text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      )`)
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES
        ('identity-active', 'Active Editor', 'identity-active@example.test', false),
        ('identity-inactive', 'Inactive Editor', 'identity-inactive@example.test', false)`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name) VALUES
        ('identity-active', 'Active', 'Editor'), ('identity-inactive', 'Inactive', 'Editor')`
      await sql`UPDATE public.cms_users SET status = 'inactive' WHERE user_id = 'identity-inactive'`
      const runtime = await createAppServices({ models: [
        { id: 'members', localization: 'none', fields: [{ name: 'name', type: 'text' }] },
        { id: 'legacy-notes', localization: 'none', fields: [{ name: 'reviewers', type: 'userReference', relationTo: 'members', hasMany: true }] },
        { id: 'notes', localization: 'none', content: { public: true }, fields: [
        { name: 'title', type: 'text', content: { public: true } },
        { name: 'reviewer', type: 'userReference', content: { public: true } },
      ] },
      ], modules: [importExportModule], database: postgres({ url, maxConnections: 4 }) })
      try {
        expect(runtime.schema.models.find(model => model.id === 'legacy-notes')?.fields[0]).toMatchObject({
          type: 'relationship', dataType: 'relationship', relationTo: 'members', hasMany: true,
        })
        expect((await runtime.accessManagement.lookupActiveUsers()).map(user => user.id)).toEqual(['identity-active'])
        const created = await runtime.api.create({ model: 'notes', data: { title: 'Identity lookup', reviewer: 'identity-active' } })
        await expect(runtime.content.query({ operation: 'findById', model: 'notes', id: created.id, select: { reviewer: true } }))
          .resolves.toMatchObject({ reviewer: 'identity-active' })
        const authorization = { assertModel() {}, assertDocument() {}, assertFields() {} }
        const exported = await runtime.importExport!.exportFile({ model: 'notes', format: 'json', ids: [created.id], fields: ['reviewer'], authorization })
        const file = JSON.parse(new TextDecoder().decode(exported.bytes)) as { documents: Array<{ id?: string }> }
        delete file.documents[0]!.id
        const imported = await runtime.importExport!.importFile({
          bytes: new TextEncoder().encode(JSON.stringify(file)), filename: 'identity-reference.json',
          model: 'notes', mode: 'create', authorization,
        })
        expect(imported.items[0]?.outcome).toBe('created')
        expect((await runtime.api.findById({ model: 'notes', id: imported.items[0]!.id! }))?.reviewer).toBe('identity-active')
        await expect(runtime.api.create({ model: 'notes', data: { title: 'Inactive', reviewer: 'identity-inactive' } })).rejects.toThrow('active user')
        await expect(runtime.api.create({ model: 'notes', data: { title: 'Missing', reviewer: 'identity-missing' } })).rejects.toThrow('active user')
        const [column] = await sql`SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'notes' AND column_name = 'reviewer'`
        expect(column?.data_type).toBe('text')
        await sql`UPDATE public.cms_users SET status = 'inactive' WHERE user_id = 'identity-active'`
        expect(await runtime.accessManagement.lookupActiveUsers()).toEqual([])
        if (created.version === undefined) throw Error('Expected a versioned note before updating it.')
        const preserved = await runtime.api.update({ model: 'notes', id: created.id, expectedVersion: created.version, data: { title: 'Preserved' } })
        expect(preserved).toMatchObject({ reviewer: 'identity-active', version: created.version + 1 })
        if (preserved.version === undefined) throw Error('Expected an updated note version before testing denial.')
        await expect(runtime.api.update({ model: 'notes', id: created.id, expectedVersion: preserved.version, data: { reviewer: 'identity-inactive' } })).rejects.toThrow('active user')
      } finally { await runtime.close() }
    })
  } finally { await migrations.dispose() }
}, 180_000)
