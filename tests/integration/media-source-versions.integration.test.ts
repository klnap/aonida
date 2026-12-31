import { expect, test } from 'vite-plus/test'
import { migrate } from '../../packages/aonida/src/database/postgres/index.js'
import { nativeBaseline } from '../../packages/aonida/src/database/postgres/native-owners.js'
import { migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

test('media history upgrades a consolidated owner once without adopting an unrelated table', async () => {
  const fixture = await migrationFolder(undefined, true, nativeBaseline)
  try {
    await withDatabase(async (url, sql) => {
      const upgrade = () => migrate({ url, folder: fixture.folder })
      await upgrade()
      await sql`INSERT INTO public.media (model, id, storage, object_key, state, created_at)
        VALUES ('asset', 'existing', 'local', 'original', 'ready', now())`
      await sql`DROP TABLE public.media_source_versions`
      await sql`ALTER TABLE public.media DROP COLUMN archived`
      await sql`ALTER TABLE public.media_reference DROP COLUMN source_version`
      await sql`DELETE FROM public.mikro_orm_migrations_native_media WHERE name IN ('Native0002_media','Native0003_media')`
      await sql`CREATE TABLE public.media_source_versions (unrelated text)`
      await expect(upgrade()).rejects.toThrow()
      expect(await sql`SELECT name FROM public.mikro_orm_migrations_native_media ORDER BY id`)
        .toEqual([{ name: 'Native0001_media' }])
      await sql`DROP TABLE public.media_source_versions`
      await upgrade()
      await upgrade()
      expect(await sql`SELECT name FROM public.mikro_orm_migrations_native_media ORDER BY id`)
        .toEqual([{ name: 'Native0001_media' }, { name: 'Native0002_media' }, { name: 'Native0003_media' }])
      expect(await sql`SELECT object_key, state, archived FROM public.media WHERE id='existing'`)
        .toEqual([{ object_key: 'original', state: 'ready', archived: false }])
      expect(await sql`SELECT * FROM public.media_source_versions`).toEqual([])
    })
  } finally { await fixture.dispose() }
}, 60000)
