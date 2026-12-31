import { MikroORM } from '@mikro-orm/postgresql'
import { createAppServices } from 'aonida/internal'
import { createDocumentId } from '../src/models/identity.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

function requiredVersion(record: { readonly version?: number }): number {
  if (record.version === undefined) throw new Error('Expected a versioned content record')
  return record.version
}

describe('PostgreSQL Content lifecycle', () => {
  test('applies Zod field and cross-field rules to drafts without conflating publication completeness', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const runtime = await createAppServices({ models: [{
        id: 'articles', lifecycle: { drafts: true, revisions: true }, localization: 'field',
        fields: [
          { name: 'title', type: 'text', localized: true, required: true, validate: z.string().min(3) },
          { name: 'slug', type: 'text', localized: true },
        ],
        validate: z.object({ title: z.string().optional(), slug: z.string().optional() }).superRefine((value, context) => {
          if (value.title !== undefined && value.slug === value.title) {
            context.addIssue({ code: 'custom', path: ['slug'], message: 'Slug must differ from the title.' })
          }
        }),
      }], database: postgres({ url, maxConnections: 4 }) })
      try {
        await expect(runtime.api.create({ model: 'articles', locale: 'en', data: { title: 'No' } }))
          .rejects.toMatchObject({ code: 'VALIDATION_FAILED', validationIssues: [{ path: 'document.title', code: 'too_small' }] })
        await expect(runtime.api.create({ model: 'articles', locale: 'en', data: { title: 'Range', slug: 'Range' } }))
          .rejects.toMatchObject({ code: 'VALIDATION_FAILED', validationIssues: [{ path: 'document.slug', code: 'custom', message: 'Slug must differ from the title.' }] })

        const draft = await runtime.api.create({ model: 'articles', locale: 'en', data: {} })
        const lifecycle = (await runtime.api.getLifecycleMetadata({ model: 'articles', ids: [draft.id] }))[0]!
        await expect(runtime.api.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: lifecycle.version }))
          .rejects.toMatchObject({ code: 'PUBLICATION_VALIDATION_ERROR' })
      } finally { await runtime.close() }
    })
  })

  test('keeps localized references scoped and reports shared draft issues without a locale during reindex', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [
        { id: 'authors', localization: 'field' as const, lifecycle: { drafts: true, revisions: true }, fields: [
          { name: 'title', type: 'text' as const, localized: true },
        ] },
        { id: 'stories', localization: 'field' as const, lifecycle: { drafts: true, revisions: true }, fields: [
          { name: 'title', type: 'text' as const, localized: true },
          { name: 'writer', type: 'relationship' as const, relationTo: 'authors', localized: true },
          { name: 'editor', type: 'relationship' as const, relationTo: 'authors', localized: false, weak: true },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url }) })
      try {
        const { api } = runtime
        const publish = async (model: string, id: string, locale: string) => {
          const [current] = await api.getLifecycleMetadata({ model, ids: [id] })
          await api.publish({ model, id, locale, expectedVersion: current!.version })
        }
        const author = await api.create({ model: 'authors', locale: 'en', data: { title: 'Author' } })
        await api.createLocale({ model: 'authors', id: author.id, locale: 'pl', data: { title: 'Autor' }, expectedVersion: requiredVersion(author) })
        await publish('authors', author.id, 'en')
        await publish('authors', author.id, 'pl')
        const story = await api.create({ model: 'stories', locale: 'en', data: { title: 'Note', writer: author.id, editor: author.id } })
        await api.createLocale({ model: 'stories', id: story.id, locale: 'pl', data: { title: 'Notatka', writer: author.id }, expectedVersion: requiredVersion(story) })
        await publish('stories', story.id, 'en')
        await publish('stories', story.id, 'pl')
        const expected = [
          ['draft', 'localized', 'en', 'writer', false],
          ['draft', 'localized', 'pl', 'writer', false],
          ['draft', 'shared', '', 'editor', true],
          ['published', 'localized', 'en', 'writer', false],
          ['published', 'localized', 'pl', 'writer', false],
          ['published', 'shared', '', 'editor', true],
        ]
        const ledger = async () => {
          const preview = await api.previewImpact({ model: 'authors', id: author.id, operation: 'trash' })
          expect(preview.status).toBe('blocked')
          return preview.dependencies.map(row => [row.stage, row.scope, row.locale ?? '', row.path, row.weak ?? false]).sort()
        }
        expect(await ledger()).toEqual(expected)
        const rebuild = () => api.reindexReferences({ model: 'stories', context: { actor: { type: 'system', id: 'test' } } })
        await expect(rebuild()).resolves.toMatchObject({ references: 6 })
        expect(await ledger()).toEqual(expected)
        expect((await sql`SELECT stage, scope, locale, path, weak FROM public.content_reference_index
          WHERE source_id=${story.id} AND target_id=${author.id} ORDER BY stage, scope, locale, path`)
          .map(row => [row.stage, row.scope, row.locale, row.path, row.weak])).toEqual(expected)
        await sql`UPDATE stories SET editor=${createDocumentId('authors')} WHERE id=${story.id}`
        const failure = rebuild()
        await expect(failure).rejects.not.toHaveProperty('issues.0.locale')
        await expect(failure).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT', issues: [{
          documentId: story.id, field: 'editor', scope: 'shared', code: 'REFERENCE_UNAVAILABLE',
        }] })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('keeps localized drafts and publication isolated, validates references, and restores a selected revision', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const runtime = await createAppServices({ models: [
        { id: 'categories', lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
          { name: 'name', type: 'text', localized: true, required: true },
          { name: 'identifier', type: 'text', localized: false },
        ] },
        { id: 'articles', lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
          { name: 'title', type: 'text', localized: true, required: true },
          { name: 'slug', type: 'text', localized: true },
          { name: 'category', type: 'relationship', relationTo: 'categories', localized: false },
        ] },
      ], database: postgres({ url, maxConnections: 4 }) })
      try {
        const category = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Tools', identifier: 'tools' } })
        expect(await runtime.api.findById({ model: 'categories', id: category.id, locale: 'pl' })).toBeNull()
        await runtime.api.createLocale({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: requiredVersion(category), data: { name: 'Narzędzia' } })

        expect((await runtime.api.findById({ model: 'categories', id: category.id, locale: 'pl' }))?.name).toBe('Narzędzia')
        const categoryLifecycle = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [category.id] }).then(([value]) => value!)

        const articleId = createDocumentId()
        await expect(runtime.api.create({ model: 'articles', id: articleId, locale: 'en', data: { title: 'Invalid reference', category: createDocumentId() } }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })

        const article = await runtime.api.create({ model: 'articles', id: articleId, locale: 'en', data: { title: 'Hand tools', slug: 'hand-tools', category: category.id } })
        await runtime.api.createLocale({ model: 'articles', id: article.id, locale: 'pl', expectedVersion: requiredVersion(article), data: { title: 'Narzędzia ręczne', slug: 'narzedzia-reczne' } })
        const firstLifecycle = await runtime.api.getLifecycleMetadata({ model: 'articles', ids: [article.id] }).then(([value]) => value!)
        const target = { model: 'articles', id: article.id, locale: 'en' }
        await expect(runtime.api.publish({ ...target, expectedVersion: firstLifecycle.version }))
          .rejects.toMatchObject({ code: 'PUBLICATION_VALIDATION_ERROR' })
        expect(await runtime.api.findById({ ...target, stage: 'published' })).toBeNull()
        expect(await runtime.api.findById({ ...target, stage: 'draft' })).toMatchObject({ category: category.id, title: 'Hand tools' })
        // Publishing the target permits the original version to be retried without another draft edit.
        await runtime.api.publish({ model: 'categories', id: category.id, locale: 'en', expectedVersion: categoryLifecycle.version })
        await runtime.api.publish({ model: 'articles', id: article.id, locale: 'en', expectedVersion: firstLifecycle.version })

        const published = await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en', stage: 'published' })
        expect(published).toMatchObject({ title: 'Hand tools', category: category.id })
        expect(await runtime.api.findById({ model: 'articles', id: article.id, locale: 'pl', stage: 'published' })).toBeNull()

        // Shared links must resolve in every published source locale, excluding draft-only translations.
        const rebuild = () => runtime.api.reindexReferences({ model: 'articles', context: { actor: { type: 'system', id: 'test' } } })
        await expect(rebuild()).resolves.toEqual({ model: 'articles', documents: 1, references: 2 })
        const projections = () => sql`SELECT stage,target_id FROM public.content_reference_index
          WHERE source_model='articles' AND source_id=${article.id} ORDER BY stage`
        const valid = [{ stage: 'draft', target_id: category.id }, { stage: 'published', target_id: category.id }]
        expect(await projections()).toEqual(valid)
        await sql`UPDATE categories_locales SET published_at=NULL WHERE parent_id=${category.id} AND locale='en'`
        await expect(rebuild()).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        expect(await projections()).toEqual(valid)
        await sql`UPDATE categories_locales SET published_at=now() WHERE parent_id=${category.id} AND locale='en'`

        const currentLifecycle = await runtime.api.getLifecycleMetadata({ model: 'articles', ids: [article.id] }).then(([value]) => value!)
        const edited = await runtime.api.update({ model: 'articles', id: article.id, locale: 'en', expectedVersion: currentLifecycle.version, data: { title: 'Workshop tools' } })
        expect(edited.title).toBe('Workshop tools')
        expect((await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en', stage: 'published' }))?.title).toBe('Hand tools')

        const revisions = await runtime.api.findRevisions({ model: 'articles', id: article.id, locale: 'en', includeSummaries: true })
        const original = revisions.results.find(revision => revision.operation === 'create')
        const originalDetail = original && await runtime.api.findRevision({ model: 'articles', id: article.id, revisionId: original.id })
        expect(originalDetail?.snapshot).toMatchObject({ title: 'Hand tools', slug: 'hand-tools', category: category.id })
        const restored = await runtime.api.restoreRevision({ model: 'articles', id: article.id, locale: 'en', revisionId: original!.id, expectedVersion: requiredVersion(edited) })
        expect(restored.title).toBe('Hand tools')
        expect((await runtime.api.findById({ model: 'articles', id: article.id, locale: 'en', stage: 'published' }))?.title).toBe('Hand tools')

        const [storedRelation] = await sql`SELECT category FROM articles WHERE id = ${article.id}`
        expect(storedRelation?.category).toBe(category.id)

        const [current] = await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [category.id] })
        await runtime.api.publish({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: current!.version })
        await runtime.api.publish({ ...target, locale: 'pl', expectedVersion: requiredVersion(restored) })
        await expect(rebuild()).resolves.toMatchObject({ references: 2 })
        await sql`UPDATE categories_locales SET published_at=NULL WHERE parent_id=${category.id} AND locale='pl'`
        await expect(rebuild()).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        expect(await projections()).toEqual(valid)
      } finally {
        await runtime.close()
      }
    })
  })

  test('restores formatted Rich Text as a draft without replacing the later publication', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const runtime = await createAppServices({ models: [{
        id: 'articles', lifecycle: { drafts: true, revisions: true }, localization: 'field',
        fields: [{ name: 'richContent', type: 'richText', localized: true }],
      }], database: postgres({ url }) })
      try {
        const richContent = { type: 'doc', content: [
          { type: 'heading', attrs: { level: 2, anchor: 'visiting' }, content: [{ type: 'text', text: 'Visiting' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Map', marks: [
            { type: 'bold' }, { type: 'link', attrs: { href: 'https://example.test/map' } },
          ] }] },
        ] }
        const draft = await runtime.api.create({ model: 'articles', locale: 'en', data: { richContent } })
        const target = { model: 'articles', locale: 'en', id: draft.id }
        const first = await runtime.api.publish({ ...target, expectedVersion: requiredVersion(draft) })
        const revisions = await runtime.api.findRevisions({ ...target, includeSummaries: true })
        const revisionId = revisions.results.find(item => item.operation === 'publish')!.id
        const revision = await runtime.api.findRevision({ ...target, revisionId })
        expect(revision?.snapshot?.richContent).toEqual(draft.richContent)
        const edited = structuredClone(draft.richContent) as typeof richContent
        expect(edited.content[0]?.attrs).toMatchObject({ anchor: 'visiting', id: expect.any(String) })
        edited.content[1]!.content[0]!.text = 'New map'
        const saved = await runtime.api.update({ ...target, expectedVersion: requiredVersion(first), data: { richContent: edited } })
        expect((await runtime.api.findById({ ...target, stage: 'published' }))?.richContent).toEqual(draft.richContent)
        const second = await runtime.api.publish({ ...target, expectedVersion: requiredVersion(saved) })
        const restored = await runtime.api.restoreRevision({ ...target, revisionId, expectedVersion: requiredVersion(second) })
        expect(restored.richContent).toEqual(draft.richContent)
        expect((await runtime.api.findById({ ...target, stage: 'published' }))?.richContent).toEqual(edited)
      } finally { await runtime.close() }
    })
  })

  test('counts visible rows without hydration and paginates tied values deterministically', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const model = 'page_probe'
      const models = [{ id: model, localization: 'none' as const, fields: [{ name: 'title', type: 'text' as const }] }]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      let queries = 0
      const runtime = await createAppServices({ models, database: postgres({ url, onQuery: () => { queries++ } }) })
      try {
        const ids = []
        for (const title of ['a', 'b', 'a', 'a', 'a']) {
          const row = await runtime.api.create({ model, data: { title } })
          if (title === 'a') ids.push(row.id)
        }
        const removed = ids.pop()!
        const version = (await runtime.api.findById({ model, id: removed }))!.version!
        await runtime.api.delete({ model, id: removed, expectedVersion: version })
        const where = { title: { eq: 'a' } }
        queries = 0
        expect(await runtime.api.count({ model, where })).toBe(3)
        expect(queries).toBe(1)
        queries = 0
        const result = await runtime.api.find({ model, where, sort: ['-title'], pagination: { limit: 2, page: 2, total: true } })
        expect(result.pagination && result.pagination.total?.items).toBe(3)
        expect(result.results.map(row => row.id)).toEqual(ids.sort().slice(2))
        expect(queries).toBe(2)
      } finally { await runtime.close() }
    })
  }, 30_000)

  test('localized uniqueness is enforced per locale under concurrent inserts', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [{ id: 'localized_unique_records', localization: 'field' as const, fields: [
        { name: 'slug', type: 'text' as const, localized: true, unique: true },
      ] }]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        await runtime.api.create({ model: 'localized_unique_records', locale: 'en', data: { slug: 'shared-slug' } })
        await expect(runtime.api.create({ model: 'localized_unique_records', locale: 'pl', data: { slug: 'shared-slug' } }))
          .resolves.toBeTruthy()

        const competing = await Promise.allSettled([
          runtime.api.create({ model: 'localized_unique_records', locale: 'en', data: { slug: 'concurrent-slug' } }),
          runtime.api.create({ model: 'localized_unique_records', locale: 'en', data: { slug: 'concurrent-slug' } }),
        ])
        expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        expect(competing.filter(result => result.status === 'rejected')).toHaveLength(1)
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('permanent deletion preserves identity history and blocks restoring a revision with a missing strong target', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [
        { id: 'categories', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'name', type: 'text' as const, localized: true, required: true },
          { name: 'identifier', type: 'text' as const, localized: false },
        ] },
        { id: 'articles', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'title', type: 'text' as const, localized: true, required: true },
          { name: 'slug', type: 'text' as const, localized: true },
          { name: 'category', type: 'relationship' as const, relationTo: 'categories', localized: false },
        ] },
      ]
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const keep = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Keep', identifier: 'keep' } })
        const retire = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Retire', identifier: 'retire' } })
        const article = await runtime.api.create({ model: 'articles', locale: 'en', data: { title: 'Restore check', slug: 'restore-check', category: retire.id } })
        const history = await runtime.api.findRevisions({ model: 'articles', id: article.id, locale: 'en' })
        const creation = history.results.find(revision => revision.operation === 'create')!
        const articleVersion = (await runtime.api.getLifecycleMetadata({ model: 'articles', ids: [article.id] }))[0]!.version
        await runtime.api.update({ model: 'articles', id: article.id, locale: 'en', expectedVersion: articleVersion, data: { category: keep.id } })

        const retireVersion = (await runtime.api.getLifecycleMetadata({ model: 'categories', ids: [retire.id] }))[0]!.version
        expect(await runtime.api.delete({ model: 'categories', id: retire.id, expectedVersion: retireVersion })).toBe(true)
        const trash = await runtime.api.listTrash({ model: 'categories', query: retire.id })
        const entry = trash.results.find(item => item.id === retire.id)!
        const impact = await runtime.api.previewImpact({ model: 'categories', id: retire.id, operation: 'purge' })
        expect(impact.status).toBe('warnings')
        await runtime.api.purgeTrash({ model: 'categories', id: retire.id, trashedAt: entry.trashedAt,
          expectedVersion: requiredVersion(entry), impactToken: impact.token })
        expect(await sql.unsafe('SELECT id FROM categories WHERE id=$1', [retire.id])).toEqual([])

        const currentVersion = (await runtime.api.getLifecycleMetadata({ model: 'articles', ids: [article.id] }))[0]!.version
        await expect(runtime.api.restoreRevision({ model: 'articles', id: article.id, locale: 'en', includeShared: true, revisionId: creation.id, expectedVersion: currentVersion }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.findById({ model: 'articles', id: article.id, locale: 'en' })).resolves.toMatchObject({ category: keep.id })
        expect(await sql.unsafe(`SELECT id FROM public.operation_logs WHERE resource_type='document' AND resource_model=$1
          AND resource_id=$2 AND action='content.purge'`, ['categories', retire.id]))
          .toHaveLength(1)
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('permanent deletion ignores a superseded published reference but keeps its historical identity', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [
        { id: 'authors', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'name', type: 'text' as const, localized: true, required: true },
          { name: 'slug', type: 'text' as const, localized: false },
        ] },
        { id: 'stories', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'title', type: 'text' as const, localized: true, required: true },
          { name: 'author', type: 'relationship' as const, relationTo: 'authors', localized: false },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const retired = await runtime.api.create({ model: 'authors', locale: 'en', data: { name: 'Retired', slug: 'same-author' } })
        const current = await runtime.api.create({ model: 'authors', locale: 'en', data: { name: 'Current', slug: 'current-author' } })
        await runtime.api.publish({ model: 'authors', id: retired.id, locale: 'en', expectedVersion: requiredVersion(retired) })
        await runtime.api.publish({ model: 'authors', id: current.id, locale: 'en', expectedVersion: requiredVersion(current) })
        const article = await runtime.api.create({ model: 'stories', locale: 'en', data: { title: 'Article', author: retired.id } })
        const publishedArticle = await runtime.api.publish({ model: 'stories', id: article.id, locale: 'en', expectedVersion: requiredVersion(article) })
        const publishedHistory = await runtime.api.findRevisions({ model: 'stories', id: article.id, locale: 'en' })
        const retiredReference = publishedHistory.results.find(revision => revision.operation === 'publish')!
        expect((await runtime.api.findRevision({ model: 'stories', id: article.id, revisionId: retiredReference.id }))?.snapshot)
          .toMatchObject({ author: retired.id })

        const edited = await runtime.api.update({ model: 'stories', id: article.id, locale: 'en',
          expectedVersion: requiredVersion(publishedArticle), data: { author: current.id } })
        await runtime.api.publish({ model: 'stories', id: article.id, locale: 'en', includeShared: true, expectedVersion: requiredVersion(edited) })
        const currentVersion = (await runtime.api.getLifecycleMetadata({ model: 'authors', ids: [current.id] }))[0]!.version
        await expect(runtime.api.unpublish({ model: 'authors', id: current.id, locale: 'en', expectedVersion: currentVersion }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        const retiredVersion = (await runtime.api.getLifecycleMetadata({ model: 'authors', ids: [retired.id] }))[0]!.version
        await runtime.api.unpublish({ model: 'authors', id: retired.id, locale: 'en', expectedVersion: retiredVersion })
        const unpublished = (await runtime.api.getLifecycleMetadata({ model: 'authors', ids: [retired.id] }))[0]!
        await expect(runtime.api.delete({ model: 'authors', id: retired.id, expectedVersion: unpublished.version })).resolves.toBe(true)

        const trash = await runtime.api.listTrash({ model: 'authors', query: retired.id })
        const entry = trash.results.find(item => item.id === retired.id)!
        const impact = await runtime.api.previewImpact({ model: 'authors', id: retired.id, operation: 'purge' })
        expect(impact.status).toBe('warnings')
        await runtime.api.purgeTrash({ model: 'authors', id: retired.id, trashedAt: entry.trashedAt,
          expectedVersion: requiredVersion(entry), impactToken: impact.token })

        const replacement = await runtime.api.create({ model: 'authors', locale: 'en', data: { name: 'Replacement', slug: 'same-author' } })
        expect(replacement.id).not.toBe(retired.id)
        await expect(runtime.api.findById({ model: 'authors', id: retired.id, locale: 'en', stage: 'draft' })).resolves.toBeNull()
        await expect(runtime.api.findById({ model: 'authors', id: retired.id, locale: 'en', stage: 'published' })).resolves.toBeNull()
        expect((await runtime.api.findRevision({ model: 'stories', id: article.id, revisionId: retiredReference.id }))?.snapshot)
          .toMatchObject({ author: retired.id })
        const latest = (await runtime.api.getLifecycleMetadata({ model: 'stories', ids: [article.id] }))[0]!
        await expect(runtime.api.restoreRevision({ model: 'stories', id: article.id, locale: 'en', revisionId: retiredReference.id,
          expectedVersion: latest.version, includeShared: true }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.findById({ model: 'stories', id: article.id, locale: 'en', stage: 'published' }))
          .resolves.toMatchObject({ author: current.id })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('an active release pin keeps a historical reference live during permanent deletion', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      let deletionGranted = true
      const models = [
        { id: 'authors', access: { delete: () => deletionGranted }, lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'name', type: 'text' as const, localized: true, required: true },
        ] },
        { id: 'stories', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'title', type: 'text' as const, localized: true, required: true },
          { name: 'author', type: 'relationship' as const, relationTo: 'authors', localized: false },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
      try { await orm.schema.create() } finally { await orm.close() }
      const ownerId = 'lifecycle-release-owner'
      await sql`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${ownerId}, 'Release owner', 'lifecycle-release-owner@example.test', false)`
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES (${ownerId}, 'first-administrator')`
      await sql`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${ownerId}, 'Release', 'Owner', 'active')`
      const open = () => createAppServices({ models, database: postgres({ url, maxConnections: 4 }) })
      const runtime = await open()
      const peer = await open()
      try {
        const author = await runtime.api.create({ model: 'authors', locale: 'en', data: { name: 'Pinned author' } })
        const story = await runtime.api.create({ model: 'stories', locale: 'en', data: { title: 'Pinned history', author: author.id } })
        const history = await runtime.api.findRevisions({ model: 'stories', id: story.id, locale: 'en', includeSummaries: true })
        const pinnedRevision = history.results.find(revision => revision.operation === 'create')!
        const current = await runtime.api.update({ model: 'stories', id: story.id, locale: 'en',
          expectedVersion: requiredVersion(story), data: { author: null } })
        expect((await runtime.api.findRevision({ model: 'stories', id: story.id, revisionId: pinnedRevision.id }))?.snapshot)
          .toMatchObject({ author: author.id })

        const publication = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'publish', locale: 'en', includeShared: true })
        const schedule = await runtime.publicationSchedules.create({ model: 'authors', documentId: author.id, action: 'publish',
          locales: ['en'], startsAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), timeZone: 'UTC', expectedVersion: requiredVersion(author),
          includeShared: true, impactTokens: [{ locale: 'en', token: publication.token }] }, ownerId)
        const moved = await runtime.api.delete({ model: 'authors', id: author.id, expectedVersion: requiredVersion(author) })
        expect(moved).toBe(true)
        const entry = (await runtime.api.listTrash({ model: 'authors', query: author.id })).results[0]!
        const pending = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(pending).toMatchObject({ status: 'blocked', issues: [expect.objectContaining({ reason: 'ACTIVE_RELEASE_REFERENCE' })] })
        await runtime.publicationSchedules.cancel(schedule.id, schedule.version, ownerId)
        await sql`UPDATE stories_revisions SET snapshot=snapshot || '{"author":42}'::jsonb WHERE id=${pinnedRevision.id}`
        const unknown = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(unknown).toMatchObject({ status: 'blocked', issues: [expect.objectContaining({ reason: 'HISTORICAL_CONTENT_UNSUPPORTED' })] })
        await sql`UPDATE stories_revisions SET snapshot=jsonb_set(snapshot, '{author}', to_jsonb(${author.id}::text)) WHERE id=${pinnedRevision.id}`
        await sql`INSERT INTO stories_revisions (id, document_id, operation, status, locale, version, snapshot)
          SELECT 'budget-fixture-' || n, ${story.id}, 'update', 'historical', 'en', n + 10, '{"title":"Budget fixture","author":null}'::jsonb
          FROM generate_series(1, 2001) n`
        const tooMany = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(tooMany).toMatchObject({ status: 'blocked', issues: [expect.objectContaining({ reason: 'HISTORICAL_SCAN_LIMIT' })] })
        await sql`DELETE FROM stories_revisions WHERE document_id=${story.id} AND id LIKE 'budget-fixture-%'`
        const previouslyReviewed = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(previouslyReviewed.status).toBe('warnings')
        const pin = { name: 'Pinned history review', entries: [{
          model: 'stories', documentId: story.id, operation: 'publish' as const, locales: ['en'],
          revisionIds: [pinnedRevision.id], expectedVersion: requiredVersion(current), includeShared: true,
        }] }
        const active = await runtime.contentReleases.create(pin, ownerId)
        await sql`UPDATE public.cms_users SET status='inactive' WHERE user_id=${ownerId}`

        await expect(runtime.api.purgeTrash({ model: 'authors', id: author.id, trashedAt: entry.trashedAt,
          expectedVersion: requiredVersion(entry), impactToken: previouslyReviewed.token })).rejects.toMatchObject({ code: 'IMPACT_CHANGED' })
        const impact = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(impact.status).toBe('blocked')
        expect(impact.issues).toContainEqual(expect.objectContaining({ reason: 'ACTIVE_RELEASE_REFERENCE' }))
        await expect(runtime.api.purgeTrash({ model: 'authors', id: author.id, trashedAt: entry.trashedAt,
          expectedVersion: requiredVersion(entry), impactToken: impact.token })).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        expect(await sql`SELECT id FROM authors WHERE id=${author.id}`).toHaveLength(1)
        const withoutSource = await createAppServices({ models: [models[0]!], database: postgres({ url, maxConnections: 2 }) })
        try {
          const unverified = await withoutSource.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
          expect(unverified).toMatchObject({ status: 'blocked', dependencies: [],
            issues: [expect.objectContaining({ reason: 'HISTORICAL_REFERENCES_UNSUPPORTED' })] })
          expect(JSON.stringify(unverified)).not.toContain(story.id)
        } finally { await withoutSource.close() }
        await sql`UPDATE public.cms_users SET status='active' WHERE user_id=${ownerId}`
        const direct = await runtime.contentReleases.create({ name: 'Direct active target', entries: [{
          model: 'authors', documentId: author.id, operation: 'publish', locales: ['en'],
          expectedVersion: requiredVersion(entry), includeShared: true,
        }] }, ownerId)
        await sql`UPDATE public.cms_content_release SET status='completed' WHERE id=${active.id}::uuid`
        const stillBlocked = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(stillBlocked.issues).toContainEqual(expect.objectContaining({ reason: 'ACTIVE_RELEASE_REFERENCE' }))
        await sql`UPDATE public.cms_content_release SET status='completed' WHERE id=${direct.id}::uuid`
        const terminal = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'purge' })
        expect(terminal.status).toBe('warnings')
        const confirmation = { model: 'authors', id: author.id, trashedAt: entry.trashedAt,
          expectedVersion: requiredVersion(entry), impactToken: terminal.token }
        deletionGranted = false
        await expect(runtime.api.purgeTrash(confirmation)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        expect(await sql`SELECT id FROM authors WHERE id=${author.id}`).toHaveLength(1)
        deletionGranted = true
        const rollback = new Error('roll back the first purge')
        await expect(runtime.api.transaction(async transaction => {
          expect(await transaction.purgeTrash(confirmation)).toMatchObject({ deleted: true })
          await expect(peer.api.update({ model: 'stories', id: story.id, locale: 'en',
            expectedVersion: requiredVersion(current), data: { author: author.id } })).rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
          await expect(peer.contentReleases.create(pin, ownerId)).rejects.toMatchObject({ code: 'REFERENCE_BUSY' })
          throw rollback
        })).rejects.toBe(rollback)
        expect(await sql`SELECT id FROM authors WHERE id=${author.id}`).toHaveLength(1)
        expect(await sql`SELECT id FROM public.operation_logs WHERE action='content.purge' AND resource_id=${author.id}`).toHaveLength(0)
        expect(await sql`SELECT id FROM public.cms_content_release WHERE name=${pin.name}`).toHaveLength(1)
        await expect(runtime.api.purgeTrash(confirmation)).resolves.toMatchObject({ deleted: true })
        await expect(runtime.api.purgeTrash(confirmation)).rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
        await expect(peer.contentReleases.create(pin, ownerId)).rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(peer.api.findById({ model: 'stories', id: story.id, locale: 'en' })).resolves.toMatchObject({ author: null })
        expect(await sql`SELECT source_id FROM public.content_reference_index WHERE target_id=${author.id}`).toHaveLength(0)
        expect(await sql`SELECT id FROM public.operation_logs WHERE action='content.purge' AND resource_id=${author.id}`).toHaveLength(1)
        expect((await runtime.api.findRevision({ model: 'stories', id: story.id, revisionId: pinnedRevision.id }))?.snapshot)
          .toMatchObject({ author: author.id })
      } finally { await peer.close(); await runtime.close() }
    })
  }, 60_000)

  test('blocks moving a target with a hidden active reference without disclosing its source', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const runtime = await createAppServices({ models: [
        { id: 'categories', localization: 'field', lifecycle: { drafts: true, revisions: true }, fields: [
          { name: 'name', type: 'text', localized: true },
        ] },
        { id: 'articles', localization: 'field', lifecycle: { drafts: true, revisions: true },
          access: { read: { title: { eq: 'Visible article' } } }, fields: [
          { name: 'title', type: 'text', localized: true, required: true },
          { name: 'category', type: 'relationship', relationTo: 'categories', localized: false },
        ] },
      ], database: postgres({ url, maxConnections: 4 }) })
      try {
        const category = await runtime.api.create({ model: 'categories', locale: 'en', data: { name: 'Private target' } })
        const hiddenArticle = await runtime.api.create({ model: 'articles', locale: 'en', data: { title: 'Hidden article', category: category.id } })
        const context = { actor: { type: 'user' as const, id: 'editor' }, authorization: {
          roles: ['editor'], superAdmin: false, models: '*' as const, permissions: [
            'model.article:read', 'field.article.category:read', 'field.article.title:read',
          ],
        } }

        const impact = await runtime.api.previewImpact({ model: 'categories', id: category.id, operation: 'trash', context })
        expect(impact).toMatchObject({ status: 'blocked', dependencies: [] })
        expect(JSON.stringify(impact)).not.toContain(hiddenArticle.id)
        expect(JSON.stringify(impact)).not.toContain('Hidden article')
        const deletion = runtime.api.delete({ model: 'categories', id: category.id, expectedVersion: requiredVersion(category), context })
        const error = await deletion.then(() => undefined, reason => reason)
        expect(error).toMatchObject({ code: 'RELATIONSHIP_CONFLICT', errorReason: 'referenceIntegrityBlocked' })
        expect(JSON.stringify([error, error.message])).not.toContain(hiddenArticle.id)
        await expect(runtime.api.findById({ model: 'categories', id: category.id, locale: 'en' })).resolves.toMatchObject({ name: 'Private target' })
        const [storedReference] = await sql`SELECT source_id FROM public.content_reference_index
          WHERE source_model='articles' AND source_id=${hiddenArticle.id} AND target_model='categories' AND target_id=${category.id}`
        expect(storedReference?.source_id).toBe(hiddenArticle.id)
        await expect(runtime.api.listTrash({ model: 'categories', query: category.id })).resolves.toMatchObject({ results: [] })
      } finally { await runtime.close() }
    })
  }, 60_000)

  test('a current reference from Trash still vetoes deleting its target', async () => {
    await withDatabase(async (url, sql) => {
      await migrate({ url, folder: playgroundMigrations })
      const models = [
        { id: 'authors', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'name', type: 'text' as const, localized: true, required: true },
        ] },
        { id: 'stories', lifecycle: { drafts: true, revisions: true }, localization: 'field' as const, fields: [
          { name: 'title', type: 'text' as const, localized: true, required: true },
          { name: 'author', type: 'relationship' as const, relationTo: 'authors', localized: false },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema) })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 4 }) })
      try {
        const author = await runtime.api.create({ model: 'authors', locale: 'en', data: { name: 'Current author' } })
        await runtime.api.publish({ model: 'authors', id: author.id, locale: 'en', expectedVersion: requiredVersion(author) })
        const story = await runtime.api.create({ model: 'stories', locale: 'en', data: { title: 'Current draft', author: author.id } })
        expect(await runtime.api.delete({ model: 'stories', id: story.id, expectedVersion: requiredVersion(story) })).toBe(true)
        const trashed = (await runtime.api.listTrash({ model: 'stories', query: story.id })).results[0]!
        expect(trashed.id).toBe(story.id)
        expect(await sql`SELECT source_id FROM public.content_reference_index
          WHERE source_model='stories' AND source_id=${story.id} AND target_model='authors' AND target_id=${author.id}`)
          .toEqual([{ source_id: story.id }])

        const authorState = (await runtime.api.getLifecycleMetadata({ model: 'authors', ids: [author.id] }))[0]!
        await runtime.api.unpublish({ model: 'authors', id: author.id, locale: 'en', expectedVersion: authorState.version })
        const withoutSource = await createAppServices({ models: [models[0]!], database: postgres({ url, maxConnections: 2 }) })
        try {
          const unavailable = await withoutSource.api.previewImpact({ model: 'authors', id: author.id, operation: 'trash' })
          expect(unavailable).toMatchObject({ status: 'unavailable', dependencies: [],
            issues: [expect.objectContaining({ reason: 'INCOMING_UNKNOWN' })] })
          expect(JSON.stringify(unavailable)).not.toContain(story.id)
        } finally { await withoutSource.close() }
        const unpublished = (await runtime.api.getLifecycleMetadata({ model: 'authors', ids: [author.id] }))[0]!
        const authorizedImpact = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'trash', context: {
          authorization: { superAdmin: true, roles: [], permissions: [], models: '*' },
        } })
        expect(authorizedImpact).toMatchObject({ status: 'blocked', dependencies: [
          expect.objectContaining({ sourceId: story.id, sourceTitle: 'Current draft', sourceTrashed: true }),
        ] })
        const restrictedImpact = await runtime.api.previewImpact({ model: 'authors', id: author.id, operation: 'trash', context: {
          authorization: { superAdmin: false, roles: ['editor'], permissions: ['model.authors:read'], models: ['authors'] },
        } })
        expect(restrictedImpact.status).toBe('blocked')
        expect(restrictedImpact.dependencies).toEqual([])
        expect(JSON.stringify(restrictedImpact)).not.toContain(story.id)
        expect(JSON.stringify(restrictedImpact)).not.toContain('Current draft')
        await expect(runtime.api.delete({ model: 'authors', id: author.id, expectedVersion: unpublished.version }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        await expect(runtime.api.findById({ model: 'authors', id: author.id, locale: 'en' })).resolves.toMatchObject({ name: 'Current author' })

        await expect(runtime.api.restoreTrash({ model: 'stories', id: story.id, trashedAt: trashed.trashedAt,
          expectedVersion: requiredVersion(trashed) })).resolves.toBe(true)
        await expect(runtime.api.findById({ model: 'stories', id: story.id, locale: 'en' }))
          .resolves.toMatchObject({ author: author.id })
      } finally { await runtime.close() }
    })
  }, 60_000)
})

test('unpublish records the complete withdrawn publication and preserves the newer draft', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const model = 'categories'
    const runtime = await createAppServices({ models: [{
      id: model, lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
        { name: 'identifier', type: 'text', localized: false },
        { name: 'name', type: 'text', localized: true },
      ],
    }], database: postgres({ url }) })
    try {
      const { api } = runtime
      const data = { identifier: 'stable', name: 'Original' }
      const created = await api.create({ model, locale: 'en', data })
      const key = { model, locale: 'en', id: created.id }
      const active = () => sql`SELECT version, base_version, snapshot FROM categories_revisions
        WHERE document_id = ${key.id} AND locale = 'en' AND status = 'draft'`
      expect(await active()).toEqual([{ version: 1, base_version: 0, snapshot: data }])
      await expect(sql`INSERT INTO categories_revisions (id, document_id, status, locale, operation, version, snapshot)
        SELECT 'duplicate', document_id, status, locale, operation, version, snapshot FROM categories_revisions
        WHERE document_id = ${key.id} AND status = 'draft'`).rejects.toMatchObject({ code: '23505' })
      const published = await api.publish({ ...key, expectedVersion: requiredVersion(created) })
      expect(await active()).toEqual([])
      const edited = await api.update({ ...key, data: { name: 'Next' }, expectedVersion: requiredVersion(published) })
      expect(await api.unpublish({ ...key, expectedVersion: requiredVersion(edited) })).toBe(true)
      expect(await active()).toEqual([{ version: requiredVersion(edited), base_version: requiredVersion(published),
        snapshot: { ...data, name: 'Next' } }])
      const rows = await sql`SELECT locale, snapshot FROM categories_revisions WHERE document_id = ${key.id}
        AND operation = 'unpublish' AND status = 'historical'`
      expect(rows).toEqual([{ locale: 'en', snapshot: data }])
      expect(await api.findById({ ...key, stage: 'published' })).toBeNull()
      expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject({ name: 'Next' })
      const history = await api.findRevisions(key)
      const revisionId = history.results.find(item => item.operation === 'unpublish')!.id
      const [state] = await api.getLifecycleMetadata({ model, ids: [key.id] })
      await api.restoreRevision({ ...key, revisionId, expectedVersion: state!.version })
      expect(await active()).toEqual([{ version: state!.version + 1, base_version: requiredVersion(published), snapshot: data }])
      expect(await api.findById({ ...key, stage: 'draft' })).toMatchObject(data)
      expect(await api.findById({ ...key, stage: 'published' })).toBeNull()
      expect((await api.findRevision({ ...key, revisionId }))?.snapshot).toEqual(data)
    } finally { await runtime.close() }
  })
})

test('locale restore preserves newer shared content unless explicitly selected', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const model = 'categories'
    const runtime = await createAppServices({ models: [{
      id: model, lifecycle: { drafts: true, revisions: true }, localization: 'field', fields: [
        { name: 'identifier', type: 'text', localized: false },
        { name: 'name', type: 'text', localized: true },
      ],
    }], database: postgres({ url }) })
    try {
      const { api } = runtime
      const data = { identifier: 'earlier', name: 'First' }
      const created = await api.create({ model, locale: 'en', data })
      const key = { model, locale: 'en', id: created.id }
      const original = (await api.findRevisions(key)).results[0]!
      expect(original).not.toHaveProperty('scope')
      expect(await sql`SELECT snapshot FROM categories_revisions WHERE document_id = ${key.id}`).toEqual([{ snapshot: data }])
      const saved = await api.update({ ...key, data: { identifier: 'later', name: 'Second' }, expectedVersion: requiredVersion(created) })
      const restored = await api.restoreRevision({ ...key, revisionId: original.id, expectedVersion: requiredVersion(saved) })
      expect(restored).toMatchObject({ name: 'First', identifier: 'later' })
      await expect(api.restoreRevision({ ...key, includeShared: true, revisionId: original.id, expectedVersion: requiredVersion(saved) }))
        .rejects.toMatchObject({ code: 'CONCURRENCY_CONFLICT' })
      expect(await api.restoreRevision({ ...key, includeShared: true, revisionId: original.id,
        expectedVersion: requiredVersion(restored) })).toMatchObject(data)
      expect((await api.findRevision({ ...key, revisionId: original.id }))?.snapshot).toEqual(data)
    } finally { await runtime.close() }
  })
})
