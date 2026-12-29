import { randomUUID } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { Model, richText, text } from '../../packages/aonida/src/models/declarations.js'
import { diffSchema, migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { measureRequiredFields, measureTranslationConflicts, requiredFieldMissingPredicate, requiredFieldTarget } from '../../packages/aonida/src/database/postgres/impact-counts.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const declaration = () => Model({
  name: 'article',
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text({ required: false }),
    translation: text({ localized: true, required: false }),
    headline: text({ required: false }),
    body: richText({ required: false }),
  },
})

test('required field targets expose only supported scalar storage and a shared NULL predicate', () => {
  const schema = compileAppSchema({ models: [declaration()] })
  const title = requiredFieldTarget(schema, 'article', 'title')
  const translation = requiredFieldTarget(schema, 'article', 'translation')
  expect(title).toMatchObject({
    table: { name: 'article', kind: 'document' },
    column: { name: 'title', fieldPath: ['title'] },
    localized: false,
    publishedOnly: true,
    revisionTable: 'article_revisions',
    draftLocale: 'null',
    snapshotPath: ['title'],
    missingValue: 'blank-text',
  })
  expect(requiredFieldMissingPredicate(title, 'candidate')).toContain('"candidate"."title" IS NULL')
  expect(translation).toMatchObject({
    table: { name: 'article_locales', kind: 'localized' },
    column: { name: 'translation', fieldPath: ['translation'] },
    localized: true,
    draftLocale: 'not-null',
    snapshotPath: ['translation'],
  })
  expect(requiredFieldTarget(schema, 'article', 'body')).toBeUndefined()
  expect(requiredFieldTarget(schema, 'missing', 'title')).toBeUndefined()
})

const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
test.skipIf(!adminUrl)('required field counts separate published records, locale variants and current drafts; failures stay unknown', async () => {
  await withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const schema = compileAppSchema({ models: [declaration()] })
    const physical = compilePostgresSchema(schema)
    const model = physical.models[0]
    const plan = await diffSchema({ url, schema: physical })
    await sql.begin(async tx => { for (const statement of plan) await tx.unsafe(statement) })
    // The compiled schema is after localization was removed; retain a synthetic prior locale column.
    await sql.unsafe(`ALTER TABLE public.${model.localized.name} ADD COLUMN headline text`)

    for (let index = 0; index < 12; index++) {
      const id = `article-${index}`
      const missingTitle = index < 2 ? null : index === 2 ? '  \u00a0' : `Title ${index}`
      await sql.unsafe(`INSERT INTO public.${model.document.name} (id, version, published_at, title, created_at, updated_at)
        VALUES ($1, 4, clock_timestamp(), $2, clock_timestamp(), clock_timestamp())`, [id, missingTitle])
      await sql.unsafe(`INSERT INTO public.${model.localized.name} (id, parent_id, locale, published_at, translation, headline, created_at, updated_at)
        VALUES ($1, $2, 'en', clock_timestamp(), $3, $4, clock_timestamp(), clock_timestamp())`,
      [`locale-${index}`, id, index < 2 ? null : `Translation ${index}`, `Headline ${index}`])
    }
    await sql.unsafe(`INSERT INTO public.${model.localized.name} (id, parent_id, locale, published_at, translation, headline, created_at, updated_at)
      VALUES ('locale-2-pl', 'article-2', 'pl', clock_timestamp(), 'Translation 2', 'Different', clock_timestamp(), clock_timestamp()),
        ('locale-3-pl', 'article-3', 'pl', clock_timestamp(), 'Translation 3', 'Headline 3', clock_timestamp(), clock_timestamp())`)
    await sql.unsafe(`INSERT INTO public.${model.revisionTable} (id, document_id, status, base_version, locale, operation, version, snapshot, created_at)
      VALUES ($1, 'article-0', 'draft', 4, NULL, 'update', 5, $2::jsonb, clock_timestamp()),
        ($3, 'article-1', 'draft', 4, 'en', 'update', 5, $4::jsonb, clock_timestamp()),
        ($5, 'article-2', 'historical', 4, NULL, 'update', 4, $6::jsonb, clock_timestamp())`,
    [randomUUID(), JSON.stringify({ title: null }), randomUUID(), JSON.stringify({ translation: null }), randomUUID(), JSON.stringify({ title: null })])

    const counts = await measureRequiredFields(url, schema, [
      { model: 'article', path: 'title' },
      { model: 'article', path: 'translation' },
      { model: 'article', path: 'body' },
    ])
    expect(counts).toEqual(new Map([
      ['article.title', { records: 3, variants: 0, drafts: 1 }],
      ['article.translation', { records: 2, variants: 2, drafts: 1 }],
    ]))
    expect(await measureTranslationConflicts(url, schema, [
      { model: 'article', path: 'headline' },
      { model: 'article', path: 'body' },
      { model: 'article', path: 'translation' },
    ])).toEqual(new Map([['article.headline', 1]]))

    await sql.begin(async tx => {
      await tx.unsafe(`LOCK TABLE public.${model.document.name} IN ACCESS EXCLUSIVE MODE`)
      const blocked = await measureRequiredFields(url, schema, [
        { model: 'article', path: 'title' },
        { model: 'article', path: 'translation' },
      ])
      expect(blocked.has('article.title')).toBe(false)
      expect(blocked.get('article.translation')).toEqual({ records: 2, variants: 2, drafts: 1 })
    })
    await sql.begin(async tx => {
      await tx.unsafe(`LOCK TABLE public.${model.localized.name} IN ACCESS EXCLUSIVE MODE`)
      const blocked = await measureTranslationConflicts(url, schema, [{ model: 'article', path: 'headline' }])
      expect(blocked.has('article.headline')).toBe(false)
    })
    expect(await sql.unsafe(`SELECT count(*)::int AS records FROM public.${model.document.name}`)).toEqual([{ records: 12 }])
  })
}, 30_000)
