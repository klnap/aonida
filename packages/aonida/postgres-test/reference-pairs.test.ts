import { MikroORM } from '@mikro-orm/postgresql'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema, createAppServices } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { ReferenceProjectionError } from '../src/database/postgres/reference-pairs.js'
import { diffSchema, migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema, postgres } from '../src/database/postgres/index.js'
import { array, Model, media, reference, text } from '../src/models/declarations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('reconciles references into one pair and preserves filtered, ordered reads and rollback', async () => {
  const author = Model({ name: 'pairAuthor', localization: 'none', schema: { title: text({ required: false }) } })
  const topic = Model({ name: 'pairTopic', localization: 'none', schema: { title: text({ required: false }) } })
  const post = Model({ name: 'pairPost', localization: 'none', schema: {
    title: text({ required: false }), writer: reference(author.name, { required: false }), editor: reference(author.name, { required: false }),
    credits: array({ required: false, fields: { person: reference(author.name, { required: false }), subject: reference([author.name, topic.name], { required: false }), label: text({ required: false }) } }),
    destinations: reference([author.name, topic.name], { required: false, many: true }),
    reviewers: reference(author.name, { required: false, many: true }),
  } })
  const models = [author, post, topic]
  const schema = compilePostgresSchema(compileAppSchema({ models }))
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
    try { await orm.schema.create() } finally { await orm.close() }
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      const first = await app.api.create({ model: author.name, data: { title: 'First' } })
      const second = await app.api.create({ model: author.name, data: { title: 'Second' } })
      const tag = await app.api.create({ model: topic.name, data: { title: 'Topic' } })
      const destinations = [{ model: topic.name, id: tag.id }, { model: author.name, id: first.id }]
      const credits = [{ id: 'itm_01m9qxh9chen8t6p536wzprsvt', person: second.id, subject: { model: topic.name, id: tag.id }, label: 'Assistant' }]
      const data = { title: 'Post', credits, destinations, writer: second.id, editor: first.id, reviewers: [second.id, first.id] }
      const saved = await app.api.create({ model: post.name, data })
      const plan = await diffSchema({ url, schema })
      const apply = () => sql.begin(async transaction => {
        for (const statement of plan) await transaction.unsafe(statement)
      })
      await sql`UPDATE pair_post SET writer='missing'`
      await expect(apply()).rejects.toThrow('Unresolved reference')
      expect(await sql`SELECT writer FROM pair_post`).toEqual([{ writer: 'missing' }])
      await sql`UPDATE pair_post SET writer=${second.id}`
      await apply()
      expect(await sql`SELECT field,position,target_id FROM pair_post_pair_author ORDER BY field, position`).toEqual([
        { field: 'credits[itm_01m9qxh9chen8t6p536wzprsvt].person', position: 0, target_id: second.id },
        { field: 'destinations', position: 1, target_id: first.id },
        { field: 'editor', position: 0, target_id: first.id }, { field: 'reviewers', position: 0, target_id: second.id },
        { field: 'reviewers', position: 1, target_id: first.id }, { field: 'writer', position: 0, target_id: second.id },
      ])
      expect(await diffSchema({ url, schema })).toEqual([])
      const changed = Model({ name: post.name, localization: 'none', schema: {
        title: text({ required: false }), caption: text({ required: false }), writer: reference(author.name, { required: false }), editor: reference(author.name, { required: false }),
      } })
      const changedSchema = compilePostgresSchema(compileAppSchema({ models: [author, changed, topic] }))
      await expect(diffSchema({ url, schema: changedSchema })).rejects.toBeInstanceOf(ReferenceProjectionError)
      const current = () => app.api.findById({ model: post.name, id: saved.id })
      expect(await current()).toMatchObject(data)
      await expect(app.api.transaction(async tx => {
        await tx.update({ atomic: true, model: post.name, id: saved.id, data: { writer: first.id, reviewers: [] } })
        throw new Error('roll back')
      })).rejects.toThrow('roll back')
      expect(await current()).toMatchObject(data)
      const reviewers = async () => [...await sql`SELECT target_id, xmin::text AS written FROM pair_post_pair_author
        WHERE field = 'reviewers' AND source_id = ${saved.id} ORDER BY position`]
      const original = await reviewers()
      await app.api.update({ atomic: true, model: post.name, id: saved.id, data: { reviewers: data.reviewers } })
      expect(await reviewers()).toEqual(original)
      await app.api.update({ atomic: true, model: post.name, id: saved.id, data: { reviewers: [first.id, second.id] } })
      expect((await reviewers()).map(row => row.target_id)).toEqual([first.id, second.id])
      const swapped = await reviewers()
      await app.api.update({ atomic: true, model: post.name, id: saved.id, data: { reviewers: [first.id] } })
      expect(await reviewers()).toEqual(swapped.slice(0, 1))
      const created = await app.api.create({ model: post.name, data })
      if (created.version === undefined) throw Error('Expected document version')
      const edited = await app.api.update({ model: post.name, id: created.id, expectedVersion: created.version, data: { writer: first.id, reviewers: [first.id] } })
      expect((await app.api.find({ model: post.name, where: { writer: { eq: first.id } } })).results).toMatchObject([{ id: created.id, reviewers: [first.id] }])
      if (edited.version === undefined) throw Error('Expected document version')
      await app.api.delete({ model: post.name, id: created.id, expectedVersion: edited.version })
      expect(await sql`SELECT source_id FROM pair_post_pair_author WHERE source_id=${created.id}`).toHaveLength(5)
      const entry = (await app.api.listTrash({ model: post.name, query: created.id })).results[0]!
      const impact = await app.api.previewImpact({ model: post.name, id: created.id, operation: 'purge' })
      if (entry.version === undefined) throw Error('Expected document version')
      await app.api.purgeTrash({ model: post.name, id: created.id, trashedAt: entry.trashedAt,
        expectedVersion: entry.version, impactToken: impact.token })
      expect(await sql`SELECT source_id FROM pair_post_pair_author WHERE source_id=${created.id}`).toEqual([])
    } finally { await app.close() }
  })
}, 30000)

test('managed usage metadata and ordered occurrences survive migration and index rebuilding', async () => {
  const models = [
    Model({ name: 'pairUpload', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'pairGallery', localization: 'none', schema: { cover: media({ required: false }), slides: media({ required: false, many: true }), attachments: reference('pairUpload', { required: false, many: true }) } }),
  ]
  const schema = compilePostgresSchema(compileAppSchema({ models }))
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
    try { await orm.schema.create() } finally { await orm.close() }
    const assetId = 'pair_upload_01m9qxh9chen8t6p536wzprsvs'
    const usage = { model: 'pairUpload', assetId, caption: 'Original' }
    const slides = [{ id: 'itm_01m9qxh9chen8t6p536wzprsvt', asset: usage }]
    await sql`INSERT INTO pair_upload (id) VALUES (${assetId})`
    await sql`INSERT INTO public.media (model,id,storage,object_key,state,kind,created_at)
      VALUES ('pairUpload',${assetId},'original','image.jpg','ready','image',now())`
    await sql`INSERT INTO pair_gallery (id,cover,slides) VALUES ('gallery',${JSON.stringify(usage)}::jsonb,${JSON.stringify(slides)}::jsonb)`
    await sql`INSERT INTO pair_gallery_attachments_relations VALUES ('gallery',${assetId},0)`
    const plan = await diffSchema({ url, schema })
    await sql.begin(async transaction => { for (const statement of plan) await transaction.unsafe(statement) })
    expect(await diffSchema({ url, schema })).toEqual([])
    expect(await sql`SELECT cover, slides FROM pair_gallery`).toEqual([{ cover: usage, slides }])
    expect(await sql`SELECT target_id FROM pair_gallery_attachments_relations`).toEqual([{ target_id: assetId }])
    await sql`DELETE FROM pair_gallery_attachments_relations WHERE source_id='gallery'`
    await sql`INSERT INTO pair_gallery_attachments_relations VALUES ('gallery',${assetId},0)`
    await sql`UPDATE pair_gallery SET cover=jsonb_set(cover,'{caption}','"Updated"')`
    await sql`INSERT INTO public.media_reference (asset_model,asset_id,owner_model,owner_id,scope,record_id,locale,path)
      VALUES ('pairUpload',${assetId},'disabled','old','working','old','','image')`
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      await app.database!.transaction!(tx => tx.media!.rebuildIndex())
      expect(await sql`SELECT owner_model FROM public.media_reference WHERE asset_id=${assetId} ORDER BY owner_model`)
        .toEqual([{ owner_model: 'disabled' }, { owner_model: 'pairGallery' }, { owner_model: 'pairGallery' }, { owner_model: 'pairGallery' }])
      expect(await sql`SELECT cover, slides FROM pair_gallery`).toEqual([{ cover: { ...usage, caption: 'Updated' }, slides }])
      expect(await sql`SELECT storage FROM public.media WHERE id=${assetId}`).toEqual([{ storage: 'original' }])
    } finally { await app.close() }
  })
}, 30000)

test('localized pair rows keep the published target and immutable revision when a draft changes', async () => {
  const models = [
    Model({ name: 'pairTag', localization: 'none', schema: { title: text({ required: false }) } }),
    Model({ name: 'pairAsset', localization: 'none', upload: true, schema: { title: text({ required: false }) } }),
    Model({ name: 'pairStory', localization: 'field', lifecycle: { drafts: true, revisions: true }, schema: {
      title: text({ required: false, localized: true }), tag: reference('pairTag', { required: false, localized: true }),
      cover: media({ required: false, to: 'pairAsset', localized: true }),
    } }),
  ]
  const schema = compilePostgresSchema(compileAppSchema({ models }))
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const plan = await diffSchema({ url, schema })
    await sql.begin(async transaction => { for (const statement of plan) await transaction.unsafe(statement) })
    expect(await diffSchema({ url, schema })).toEqual([])
    const app = await createAppServices({ models, database: postgres({ url }) })
    try {
      const first = await app.api.create({ model: 'pairTag', data: { title: 'First' } })
      const second = await app.api.create({ model: 'pairTag', data: { title: 'Second' } })
      const { id } = await app.api.create({ model: 'pairStory', locale: 'en', data: { title: 'Story', tag: first.id } })
      expect(await sql`SELECT title, tag, cover, published_at FROM pair_story_locales WHERE parent_id = ${id}`)
        .toEqual([{ title: null, tag: null, cover: null, published_at: null }])
      expect(await sql`SELECT * FROM pair_story_pair_tag`).toEqual([])
      expect(await sql`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relname LIKE 'pair_story%published%'`).toEqual([])
      const request = { model: 'pairStory', locale: 'en', id }
      const version = async () => (await app.api.getLifecycleMetadata({ model: 'pairStory', ids: [id] }))[0]!.version
      await app.api.publish({ ...request, expectedVersion: await version() })
      expect(await sql`SELECT id FROM pair_story_revisions WHERE document_id = ${id} AND status = 'draft'`).toEqual([])
      await app.api.update({ ...request, expectedVersion: await version(), data: { tag: second.id } })
      expect(await app.api.findById(request)).toMatchObject({ tag: second.id })
      expect(await app.api.findById({ ...request, stage: 'published' })).toMatchObject({ tag: first.id })
      const revisions = await app.api.findRevisions({ ...request })
      const original = revisions.results.find(item => item.operation === 'create')!
      expect(await app.api.findRevision({ model: request.model, id, revisionId: original.id })).toMatchObject({ snapshot: { tag: first.id } })
      expect(await sql`SELECT snapshot->>'tag' AS tag FROM pair_story_revisions WHERE document_id = ${id} AND status = 'draft'`).toEqual([{ tag: second.id }])
      expect(await sql`SELECT status,target_id FROM pair_story_pair_tag ORDER BY status`).toEqual([
        { status: 'published', target_id: first.id },
      ])
      await app.api.unpublish({ ...request, expectedVersion: await version() })
      expect(await sql`SELECT * FROM pair_story_pair_tag`).toEqual([])
      expect(await sql`SELECT title, tag FROM pair_story_locales WHERE parent_id = ${id}`).toEqual([{ title: null, tag: null }])
      expect(await app.api.findById(request)).toMatchObject({ title: 'Story', tag: second.id })
      expect(await sql`SELECT snapshot FROM pair_story_revisions WHERE document_id = ${id} AND operation = 'unpublish'`)
        .toMatchObject([{ snapshot: { title: 'Story', tag: first.id } }])
    } finally { await app.close() }
  })
}, 30000)
