import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { compilePostgresSchema, diffSchema, migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { Model, text } from '../../packages/aonida/src/models/declarations.js'
import { fakeStorage } from '../../packages/aonida/src/testing/fakes.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'
import { fixtureOwner } from './fixture-owner.js'

test('durable storage promotes only verified rendition objects and cleans a failed promotion', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const models = [Model({ name: 'asset', localization: 'none', upload: true, schema: { title: text({ required: false }) } })]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })

    const backing = fakeStorage().adapter
    const reservations: { requestedKey: string; state: string; objectKey: string }[] = []
    const storage = {
      ...backing,
      id: 'durable-remote-fixture',
      durable: true,
      async put(input: Parameters<typeof backing.put>[0]) {
        const [row] = await sql`SELECT state, object_key FROM public.media_renditions WHERE state = 'staged'`
        if (row) reservations.push({ requestedKey: input.key, state: String(row.state), objectKey: String(row.object_key) })
        return backing.put(input)
      },
    }
    const host = await createAppHost({
      models,
      database: { url, migrations: playgroundMigrations },
      providers: { storage: { default: storage } },
      media: { serverProcessor: {
        identity: 'durable-promotion-test-v1',
        async process(source) { return source },
        async captureVideoPoster() { throw new Error('Unexpected video processing') },
      } },
    }, { production: false })
    try {
      const { actor } = await fixtureOwner(host)
      const options = { actor }
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
      const { document } = await host.app.media.upload({ file: new File([bytes], 'source.png', { type: 'image/png' }) }, options)
      const asset = { model: 'asset', id: document.id }
      const input = { ...asset, recipe: { kind: 'image', output: { format: 'image/png' } } } as const

      await sql.unsafe(`CREATE FUNCTION reject_durable_rendition_promotion() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.state = 'staged' AND NEW.state = 'ready' THEN RAISE EXCEPTION 'injected durable promotion failure'; END IF;
          RETURN NEW;
        END $$`)
      await sql.unsafe(`CREATE TRIGGER reject_durable_rendition_promotion BEFORE UPDATE ON public.media_renditions
        FOR EACH ROW EXECUTE FUNCTION reject_durable_rendition_promotion()`)
      await expect(host.app.media.createServerRendition(input, options)).rejects.toMatchObject({ code: 'DATABASE_TRANSACTION_ERROR' })
      expect(reservations).toHaveLength(1)
      expect(reservations[0]).toMatchObject({ state: 'staged' })
      expect(reservations[0]!.requestedKey).toBe(reservations[0]!.objectKey)
      expect(await sql`SELECT state FROM public.media_renditions`).toEqual([])
      expect(await backing.stat(reservations[0]!.requestedKey)).toBeNull()
      expect(await host.app.media.renditions(asset, options)).toEqual([])

      await sql.unsafe('DROP TRIGGER reject_durable_rendition_promotion ON public.media_renditions')
      await sql.unsafe('DROP FUNCTION reject_durable_rendition_promotion()')
      const rendition = await host.app.media.createServerRendition(input, options)
      expect(reservations).toHaveLength(2)
      expect(reservations[1]).toMatchObject({ state: 'staged' })
      expect(reservations[1]!.requestedKey).toBe(reservations[1]!.objectKey)
      const [promoted] = await sql`SELECT state, storage, object_key FROM public.media_renditions WHERE rendition_id = ${rendition.renditionId}`
      expect(promoted).toEqual({ state: 'ready', storage: storage.id, object_key: reservations[1]!.requestedKey })
      expect(await backing.stat(reservations[1]!.requestedKey)).not.toBeNull()
      expect(Buffer.from(await new Response((await host.app.media.get({ ...asset, renditionId: rendition.renditionId }, options))!.body).arrayBuffer())).toEqual(bytes)
      expect(Buffer.from(await new Response((await host.app.media.get(asset, options))!.body).arrayBuffer())).toEqual(bytes)
    } finally { await host.close() }
  })
}, 30_000)
