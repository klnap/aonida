import { expect, test } from 'vite-plus/test'
import { randomUUID } from 'node:crypto'
import { mediaSourceVersion } from '../../packages/modules/media/source-version.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import {
  compilePostgresSchema,
  diffSchema,
  migrate,
} from '../../packages/aonida/src/database/postgres/index.js'
import { Model, text } from '../../packages/aonida/src/models/declarations.js'
import { fakeStorage } from '../../packages/aonida/src/testing/fakes.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

test('media reads keep the recorded provider after the default changes across restart', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const models = [
      Model({
        name: 'asset',
        localization: 'none',
        upload: true,
        schema: { title: text({ required: false }) },
      }),
    ]
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const plan = await diffSchema({ url, schema })
    await sql.begin(async (tx) => {
      for (const statement of plan) await tx.unsafe(statement)
    })
    const originalBacking = fakeStorage('storage-original')
    const nextBacking = fakeStorage('storage-next')
    const original = { ...originalBacking.adapter, async close() {} }
    const next = { ...nextBacking.adapter, async close() {} }
    const credentials = { email: 'storage-owner@example.test', password: randomUUID() }
    const signIn = async (host: Awaited<ReturnType<typeof createAppHost>>) => {
      const origin = 'http://127.0.0.1:4178'
      const response = await host.authentication.handle(
        new Request(origin + '/api/auth/sign-in/email', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(credentials),
        }),
        '127.0.0.1',
      )
      if (!response.ok) throw new Error('Storage identity fixture sign-in failed.')
      const cookie = response.headers
        .getSetCookie()
        .map((item) => item.split(';', 1)[0])
        .join('; ')
      const auth = await host.app.auth.authenticate(new Request(origin, { headers: { cookie } }))
      if (auth.status !== 'ok') throw new Error('Storage identity fixture authentication failed.')
      return auth.actor
    }
    let loseMigrationResponse = true
    let corruptMigrationRead = true
    let replaceAfterMigrationRead: (() => Promise<void>) | undefined
    const retryableNext = {
      ...next,
      async put(input: Parameters<typeof next.put>[0]) {
        const result = await next.put(input)
        if (loseMigrationResponse && input.key.startsWith('aonida-migration-')) {
          loseMigrationResponse = false
          throw new Error('simulated lost copy acknowledgement')
        }
        return result
      },
      async get(input: Parameters<typeof next.get>[0]) {
        const result = await next.get(input)
        if (result && corruptMigrationRead && input.key.startsWith('aonida-migration-')) {
          corruptMigrationRead = false
          return { ...result, body: new ReadableStream<Uint8Array>({
            start(controller) { controller.enqueue(new Uint8Array(result.size)); controller.close() },
          }) }
        }
        if (result && input.key.startsWith('aonida-migration-') && replaceAfterMigrationRead) {
          const replace = replaceAfterMigrationRead
          replaceAfterMigrationRead = undefined
          await replace()
        }
        return result
      },
    }
    const open = (
      defaultStorage: typeof original,
      storage: { original?: typeof original; next?: typeof next },
    ) =>
      createAppHost(
        {
          models,
          database: { url, migrations: playgroundMigrations },
          providers: { storage: { default: defaultStorage, ...storage } },
        },
        { production: false },
      )

    const first = await open(original, { next })
    let id: string
    let key: string
    let unmigratedId: string
    let unmigratedKey: string
    let replacedSourceVersion: string
    let replacedSourceKey: string
    let sharedId: string
    let renditionId: string
    let renditionKey: string
    try {
      await first.authentication.provisionSuperAdmin({ name: 'Storage Owner', ...credentials })
      const actor = await signIn(first)
      const bytes = imageBytes
      const uploaded = await first.app.media.upload(
        { file: new File([bytes], 'original.png', { type: 'image/png' }) },
        { actor },
      )
      id = uploaded.document.id
      const [record] =
        await sql`SELECT storage, object_key FROM public.media WHERE model = 'asset' AND id = ${id}`
      expect(record).toMatchObject({ storage: 'storage-original' })
      if (!record || typeof record.object_key !== 'string')
        throw Error('Expected persisted original key')
      key = record.object_key
      const rendition = await first.app.media.createRendition({
        model: 'asset', id, recipe: { kind: 'image', output: { format: 'image/png' } },
        body: new File([imageBytes], 'preview.png', { type: 'image/png' }).stream(), filename: 'preview.png',
      }, { actor })
      renditionId = rendition.renditionId
      const [storedRendition] = await sql`SELECT storage, object_key FROM public.media_renditions WHERE model = 'asset' AND asset_id = ${id} AND rendition_id = ${renditionId}`
      expect(storedRendition?.storage).toBe('storage-original')
      if (typeof storedRendition?.object_key !== 'string') throw Error('Expected persisted rendition key.')
      renditionKey = storedRendition.object_key
      const unmigrated = await first.app.media.upload(
        {
          file: new File([Buffer.from('unmigrated original bytes')], 'unmigrated.txt', {
            type: 'text/plain',
          }),
        },
        { actor },
      )
      unmigratedId = unmigrated.document.id
      const [unmigratedRecord] =
        await sql`SELECT object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      if (typeof unmigratedRecord?.object_key !== 'string') throw new Error('Missing original object key.')
      unmigratedKey = unmigratedRecord.object_key
      const shared = await first.app.media.upload(
        { file: new File([bytes], 'original.txt', { type: 'text/plain' }) },
        { actor },
      )
      sharedId = shared.document.id
      await sql`UPDATE public.media SET object_key = ${key} WHERE model = 'asset' AND id = ${sharedId}`

      await next.put({
        key,
        body: new Blob(['different provider bytes']).stream(),
        contentType: 'text/plain',
        filename: 'collision.txt',
        maxBytes: 1024,
      })
      await next.put({
        key: renditionKey,
        body: new Blob(['different rendition bytes']).stream(),
        contentType: 'image/png',
        filename: 'collision.png',
        maxBytes: 1024,
      })
    } finally {
      await first.close()
    }

    const restarted = await open(retryableNext, { original })
    try {
      const actor = await signIn(restarted)
      const stored = await restarted.app.media.get({ model: 'asset', id: id! }, { actor })
      expect(stored).not.toBeNull()
      expect(Buffer.from(await new Response(stored!.body).arrayBuffer())).toEqual(
        imageBytes,
      )
      const storedRendition = await restarted.app.media.get({ model: 'asset', id: id!, renditionId: renditionId! }, { actor })
      expect(storedRendition).not.toBeNull()
      expect(Buffer.from(await new Response(storedRendition!.body).arrayBuffer())).toEqual(imageBytes)
      expect(originalBacking.calls.all).toContainEqual(
        expect.objectContaining({ method: 'get', key: key! }),
      )
      expect(originalBacking.calls.all).toContainEqual(
        expect.objectContaining({ method: 'get', key: renditionKey! }),
      )
      expect(
        nextBacking.calls.all.filter((call) => call.method === 'get' && call.key === key!),
      ).toEqual([])
      expect(
        nextBacking.calls.all.filter((call) => call.method === 'get' && call.key === renditionKey!),
      ).toEqual([])

      originalBacking.calls.clear()
      nextBacking.calls.clear()
      const inventory = await restarted.app.media.planStorageMigration({ destination: 'storage-next' }, { actor })
      expect(inventory.some(item => item.status === 'missing-mapping')).toBe(false)
      expect(inventory.map(item => [item.id, item.status]).sort(([left], [right]) => left!.localeCompare(right!))).toEqual([
        [id!, 'ready'], [unmigratedId!, 'ready'], [sharedId!, 'ready'],
      ].sort(([left], [right]) => left!.localeCompare(right!)))
      expect(originalBacking.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toEqual([])
      expect(nextBacking.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toEqual([])
      const sourceMetadata = await original.stat(key!)
      expect(sourceMetadata).not.toBeNull()
      originalBacking.calls.clear()
      nextBacking.calls.clear()
      const plan = await restarted.app.media.migrateStorage(
        {
          model: 'asset',
          id: id!,
          destination: 'storage-next',
          sourceStorage: 'storage-original',
          sourceKey: key!,
          expectedSourceVersion: mediaSourceVersion(sourceMetadata!),
          dryRun: true,
        },
        { actor },
      )
      expect(plan.status).toBe('would-migrate')
      expect(
        originalBacking.calls.all.filter(
          (call) => call.method === 'put' || call.method === 'delete',
        ),
      ).toEqual([])
      expect(
        nextBacking.calls.all.filter((call) => call.method === 'put' || call.method === 'delete'),
      ).toEqual([])
      const migrationInput = {
        model: 'asset', id: id!, destination: 'storage-next', sourceStorage: 'storage-original',
        sourceKey: key!, expectedSourceVersion: mediaSourceVersion(sourceMetadata!),
      }
      await expect(restarted.app.media.migrateStorage(migrationInput, { actor })).rejects.toThrow(
        'Storage provider could not complete migration verification.',
      )
      await expect(restarted.app.media.migrateStorage(migrationInput, { actor })).rejects.toThrow(
        'The destination copy content does not match the source.',
      )
      const [unchanged] = await sql`SELECT storage, object_key FROM public.media WHERE model = 'asset' AND id = ${id}`
      expect(unchanged).toEqual({ storage: 'storage-original', object_key: key! })
      const migrated = await restarted.app.media.migrateStorage(
        migrationInput,
        { actor },
      )
      expect(migrated.status).toBe('migrated')
      expect(nextBacking.calls.all.filter(call => call.method === 'put' && call.key === migrated.destinationKey)).toHaveLength(1)
      const [migratedRecord] =
        await sql`SELECT storage, object_key FROM public.media WHERE model = 'asset' AND id = ${id}`
      expect(migratedRecord).toEqual({
        storage: 'storage-next',
        object_key: migrated.destinationKey,
      })
      const migratedBytes = await restarted.app.media.get({ model: 'asset', id: id! }, { actor })
      expect(Buffer.from(await new Response(migratedBytes!.body).arrayBuffer())).toEqual(
        imageBytes,
      )
      const copiesAfterFirst = nextBacking.calls.all.filter(call => call.method === 'put').length
      const sharedSource = inventory.find(item => item.id === sharedId)!
      expect(sharedSource.sourceKey).toBe(key)
      const sharedMigration = await restarted.app.media.migrateStorage({
        model: 'asset', id: sharedId!, destination: 'storage-next',
        sourceStorage: sharedSource.sourceStorage, sourceKey: sharedSource.sourceKey,
        expectedSourceVersion: sharedSource.sourceVersion!,
      }, { actor })
      expect(sharedMigration.status).toBe('migrated')
      expect(nextBacking.calls.all.filter(call => call.method === 'put')).toHaveLength(copiesAfterFirst)
      const copiesBeforeRepeat = nextBacking.calls.all.filter(call => call.method === 'put').length
      const repeated = await restarted.app.media.migrateStorage(
        {
          model: 'asset',
          id: id!,
          destination: 'storage-next',
          sourceStorage: 'storage-original',
          sourceKey: key!,
          expectedSourceVersion: mediaSourceVersion(sourceMetadata!),
        },
        { actor },
      )
      expect(repeated.status).toBe('already-migrated')
      expect(nextBacking.calls.all.filter(call => call.method === 'put')).toHaveLength(copiesBeforeRepeat)

      const conflictSource = inventory.find(item => item.id === unmigratedId)!
      replaceAfterMigrationRead = async () => {
        await restarted.app.media.replace({
          model: 'asset', id: unmigratedId!, expectedSourceVersion: conflictSource.sourceVersion!,
          file: new File([Buffer.from('concurrent replacement bytes')], 'replacement.txt', { type: 'text/plain' }),
        })
      }
      const conflicted = await restarted.app.media.migrateStorage({
        model: 'asset', id: unmigratedId!, destination: 'storage-next',
        sourceStorage: conflictSource.sourceStorage, sourceKey: conflictSource.sourceKey,
        expectedSourceVersion: conflictSource.sourceVersion!,
      }, { actor })
      expect(conflicted.status).toBe('source-changed')
      const [afterConflict] = await sql`SELECT storage, object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      expect(afterConflict?.storage).toBe('storage-original')
      expect(afterConflict?.object_key).not.toBe(conflictSource.sourceKey)
      replacedSourceVersion = conflictSource.sourceVersion!
      replacedSourceKey = conflictSource.sourceKey
      const retained = await restarted.app.media.get(
        { model: 'asset', id: unmigratedId!, sourceVersion: replacedSourceVersion },
        { actor },
      )
      expect(retained).not.toBeNull()
      expect(Buffer.from(await new Response(retained!.body).arrayBuffer())).toEqual(
        Buffer.from('unmigrated original bytes'),
      )

      const uploaded = await restarted.app.media.upload(
        { file: new File([Buffer.from('new provider bytes')], 'new.txt', { type: 'text/plain' }) },
        { actor },
      )
      const [record] =
        await sql`SELECT storage FROM public.media WHERE model = 'asset' AND id = ${uploaded.document.id}`
      expect(record).toEqual({ storage: 'storage-next' })
      await sql`DELETE FROM public.media WHERE model = 'asset' AND id = ${sharedId}`
      const missingMapping = await restarted.app.media.planStorageMigration({ destination: 'storage-next' }, { actor })
      expect(missingMapping.find(item => item.id === sharedId)?.status).toBe('missing-mapping')
      expect(missingMapping.find(item => item.id === sharedId)?.sourceVersion).toBeUndefined()
    } finally {
      await restarted.close()
    }

    const inaccessibleOriginal = { ...original, async stat() { throw new Error('private provider diagnostic') } }
    const policyMismatchNext = { ...next, capabilities: { ...next.capabilities, publiclyReadable: true } }
    const policyHost = await open(policyMismatchNext, { original: inaccessibleOriginal })
    nextBacking.calls.clear()
    try {
      const actor = await signIn(policyHost)
      const inventory = await policyHost.app.media.planStorageMigration({ destination: 'storage-next' }, { actor })
      expect(inventory.find(item => item.id === unmigratedId)?.status).toBe('policy-unverifiable')
      const [currentSourceRecord] = await sql`SELECT object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      if (typeof currentSourceRecord?.object_key !== 'string') throw new Error('Missing replacement object key.')
      const currentSourceKey = currentSourceRecord.object_key
      const inaccessibleSource = await original.stat(currentSourceKey)
      await expect(policyHost.app.media.migrateStorage({
        model: 'asset', id: unmigratedId!, destination: 'storage-next', sourceStorage: 'storage-original',
        sourceKey: currentSourceKey, expectedSourceVersion: mediaSourceVersion(inaccessibleSource!),
      }, { actor })).rejects.toThrow('equivalent public delivery policy')
      expect(nextBacking.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toEqual([])
    } finally {
      await policyHost.close()
    }

    const deniedSourceHost = await open(next, { original: inaccessibleOriginal })
    nextBacking.calls.clear()
    try {
      const actor = await signIn(deniedSourceHost)
      const inaccessibleInventory = await deniedSourceHost.app.media.planStorageMigration({ destination: 'storage-next' }, { actor })
      expect(inaccessibleInventory.find(item => item.id === unmigratedId)?.status).toBe('source-unavailable')
      const [sourceRecord] = await sql`SELECT object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      if (typeof sourceRecord?.object_key !== 'string') throw new Error('Missing inaccessible source key.')
      const accessibleSourceMetadata = await original.stat(sourceRecord.object_key)
      if (!accessibleSourceMetadata) throw new Error('Expected source fixture metadata.')
      await expect(deniedSourceHost.app.media.migrateStorage({
        model: 'asset', id: unmigratedId!, destination: 'storage-next',
        sourceStorage: 'storage-original', sourceKey: sourceRecord.object_key,
        expectedSourceVersion: mediaSourceVersion(accessibleSourceMetadata),
      }, { actor })).rejects.toThrow('Storage provider could not complete migration verification.')
      expect(nextBacking.calls.all.filter(call => call.method === 'put' || call.method === 'delete')).toEqual([])
      const [unchanged] = await sql`SELECT storage, object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      expect(unchanged).toEqual({ storage: 'storage-original', object_key: sourceRecord.object_key })
    } finally {
      await deniedSourceHost.close()
    }

    const unavailable = await open(next, {})
    try {
      const actor = await signIn(unavailable)
      // A verified cutover must survive a fresh host with no original provider.
      const migrated = await unavailable.app.media.get({ model: 'asset', id: id! }, { actor })
      expect(migrated).not.toBeNull()
      expect(Buffer.from(await new Response(migrated!.body).arrayBuffer())).toEqual(
        imageBytes,
      )
      const untouched = await next.get({ key: key! })
      expect(Buffer.from(await new Response(untouched!.body).arrayBuffer())).toEqual(
        Buffer.from('different provider bytes'),
      )
      const inaccessibleInventory = await unavailable.app.media.planStorageMigration({ destination: 'storage-next' }, { actor })
      expect(inaccessibleInventory.find(item => item.id === unmigratedId)?.status).toBe('source-unavailable')
      const collision = await next.get({ key: unmigratedKey! })
      expect(collision).toBeNull()
      const before = nextBacking.calls.all.length
      expect(
        await unavailable.app.media.get(
          { model: 'asset', id: unmigratedId!, sourceVersion: 'a'.repeat(64) },
          { actor },
        ),
      ).toBeNull()
      expect(nextBacking.calls.all).toHaveLength(before)
      nextBacking.calls.clear()
      expect(await unavailable.app.media.get(
        { model: 'asset', id: unmigratedId!, sourceVersion: replacedSourceVersion! },
        { actor },
      )).toBeNull()
      expect(nextBacking.calls.all.filter(call => call.method === 'get')).toEqual([])
      await next.put({
        key: replacedSourceKey!,
        body: new Blob(['unrelated destination bytes']).stream(),
        contentType: 'text/plain',
        filename: 'collision.txt',
        maxBytes: 1024,
      })
      nextBacking.calls.clear()
      expect(await unavailable.app.media.get(
        { model: 'asset', id: unmigratedId!, sourceVersion: replacedSourceVersion! },
        { actor },
      )).toBeNull()
      expect(nextBacking.calls.all.filter(call => call.method === 'get')).toEqual([])
      expect(Buffer.from(await new Response((await next.get({ key: replacedSourceKey! }))!.body).arrayBuffer())).toEqual(
        Buffer.from('unrelated destination bytes'),
      )
    } finally {
      await unavailable.close()
    }

    const replacementHost = await open(retryableNext, { original })
    try {
      const actor = await signIn(replacementHost)
      const replacementKeyRecord = await sql`SELECT object_key FROM public.media WHERE model = 'asset' AND id = ${unmigratedId}`
      const replacementKey = replacementKeyRecord[0]?.object_key
      if (typeof replacementKey !== 'string') throw new Error('Missing current replacement object key.')
      const replacementMetadata = await original.stat(replacementKey)
      if (!replacementMetadata) throw new Error('Missing current replacement source metadata.')
      const migratedReplacement = await replacementHost.app.media.migrateStorage({
        model: 'asset', id: unmigratedId!, destination: 'storage-next',
        sourceStorage: 'storage-original', sourceKey: replacementKey,
        expectedSourceVersion: mediaSourceVersion(replacementMetadata),
      }, { actor })
      expect(migratedReplacement.status).toBe('migrated')
      const currentReplacement = await replacementHost.app.media.get({ model: 'asset', id: unmigratedId! }, { actor })
      expect(currentReplacement).not.toBeNull()
      expect(Buffer.from(await new Response(currentReplacement!.body).arrayBuffer())).toEqual(
        Buffer.from('concurrent replacement bytes'),
      )
      const retainedRevision = await replacementHost.app.media.get({
        model: 'asset', id: unmigratedId!, sourceVersion: replacedSourceVersion!,
      }, { actor })
      expect(retainedRevision).not.toBeNull()
      expect(Buffer.from(await new Response(retainedRevision!.body).arrayBuffer())).toEqual(
        Buffer.from('unmigrated original bytes'),
      )
    } finally {
      await replacementHost.close()
    }
  })
}, 30_000)
