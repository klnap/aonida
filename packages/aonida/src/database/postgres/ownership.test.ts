import { describe, expect, test } from 'vite-plus/test'
import { buildEntitySchemas } from './entities.js'
import { compilePostgresSchema } from './schema.js'
import { crossOwnerReferenceDropStatements } from './migrations.js'
import { bindIndexes } from './portable-indexes.js'
import type { CompiledSchema } from '../../models/schema.js'
import type { PostgresSchema } from './schema.js'
import { compileAppSchema } from '../../application/app-services.js'
import { Model, text } from '../../models/declarations.js'
import { Module } from '../../models/types.js'

describe('model persistence ownership', () => {
  test('binds only canonical exact lookup slots and leaves SQL literals unchanged', () => {
    const key = 'a'.repeat(24)
    const bindings = [{ exact: 'serial_exact' }]
    expect(bindIndexes(`SELECT "@exact:0", 'it''s "@exact:0"'`, bindings, key))
      .toBe(`SELECT "serial_exact_${key}", 'it''s "@exact:0"'`)
    for (const slot of ['', '-0', '00', '0e2', '1']) {
      expect(() => bindIndexes(`SELECT "@exact:${slot}"`, bindings, key)).toThrow(/Invalid exact lookup/)
    }
    expect(() => bindIndexes('SELECT "@exact:0"', [{ exact: 'bad"name' }], key)).toThrow()
    expect(() => bindIndexes('SELECT "@exact:0"', bindings)).toThrow(/encryption configuration/)
  })

  test('keeps content references scalar while preserving same-owner locale and revision foreign keys', () => {
    const schema = {
      models: [{
        id: 'articles', singleton: false, publishing: true, lifecycle: { drafts: { autosave: false }, revisions: { max: 0 } }, localization: 'field', contentPublic: false,
        fields: [{ name: 'author', path: 'author', type: 'relationship', dataType: 'relationship', relationTo: 'authors', localized: false,
          required: false, unique: false, trackChanges: true }],
      }],
    } as unknown as CompiledSchema
    const physical = compilePostgresSchema(schema)
    const entities = buildEntitySchemas(physical)
    const article = entities.find(entity => entity.tableName === 'articles')!
    const locales = entities.find(entity => entity.tableName === 'articles_locales')!
    const revisions = entities.find(entity => entity.tableName === 'articles_revisions')!

    expect(article.meta.properties.author).toMatchObject({ type: 'string', fieldName: 'author' })
    expect(article.meta.properties.author?.entity).toBeUndefined()
    expect(locales.meta.properties.parent_id).toMatchObject({ kind: 'm:1' })
    expect(revisions.meta.properties.document_id).toMatchObject({ kind: 'm:1' })
  })

  test('stores many-reference targets without an entity relationship to the target owner', () => {
    const schema = {
      models: [{
        id: 'lists', singleton: false, publishing: false, lifecycle: { drafts: false, revisions: false }, localization: 'none', contentPublic: false,
        fields: [{ name: 'items', path: 'items', type: 'relationship', dataType: 'relationship', relationTo: 'retired_items', hasMany: true,
          localized: false, required: false, unique: false, trackChanges: true }],
      }],
    } as unknown as CompiledSchema
    const entities = buildEntitySchemas(compilePostgresSchema(schema))
    const relation = entities.find(entity => entity.tableName === 'lists_items_relations')!

    expect(relation.meta.properties.source_id).toMatchObject({ kind: 'm:1' })
    expect(relation.meta.properties.target_id).toMatchObject({ type: 'string', fieldName: 'target_id' })
    expect(relation.meta.properties.target_id?.entity).toBeUndefined()
  })

  test('retains disabled module models and extensions only in the persistence schema', () => {
    const articles = Model({ name: 'articles', allowExtensions: ['archive'], localization: 'none', schema: { title: text({ required: false }) } })
    const archive = Model({ name: 'archive', localization: 'none', migrations: 'owners/archive', schema: { title: text({ required: false }) } })
    const inactive = Module({
      name: 'archive',
      migrations: 'owners/archive-module',
      models: [archive],
      extensions: [{ model: 'articles', fields: { legacyReference: text() } }],
    })({ enabled: false })
    const schema = compileAppSchema({ models: [articles], modules: [inactive] })

    expect(schema.models.map(model => model.id)).toEqual(['articles'])
    expect(schema.models[0]!.fields.map(field => field.name)).toEqual(['title'])
    expect(schema.retainedModels?.map(model => model.id).sort()).toEqual(['archive', 'articles'])
    expect(schema.retainedModels?.find(model => model.id === 'articles')?.fields.map(field => field.name))
      .toEqual(['title', 'legacyReference'])
    expect(schema.owners).toBeUndefined()
    expect(schema.retainedOwners?.map(owner => owner.owner).sort()).toEqual(['model:archive', 'module:archive'])

    const runtime = compilePostgresSchema(schema)
    const persistence = compilePostgresSchema(schema, { includeRetainedModels: true })
    expect(runtime.models.map(model => model.model.id)).toEqual(['articles'])
    expect(persistence.models.find(model => model.model.id === 'articles')?.document.columns.map(column => column.name))
      .toContain('legacy_reference')
    expect(persistence.models.map(model => model.model.id)).toContain('archive')
  })

  test('plans only data-preserving cross-owner foreign-key removal', () => {
    const schema = {
      models: [
        { model: { id: 'articles' }, document: { name: 'articles' }, localized: { name: 'articles_locales' },
          relations: [{ name: 'articles_topics_relations', sourceTable: 'articles' }] },
        { model: { id: 'authors' }, document: { name: 'authors' }, relations: [] },
      ],
    } as unknown as PostgresSchema

    expect(crossOwnerReferenceDropStatements(schema, [
      { sourceTable: 'articles', sourceColumn: 'author', columnCount: 1, targetSchema: 'public', targetTable: 'authors', targetColumn: 'id', name: 'articles_author_fk' },
      { sourceTable: 'articles_topics_relations', sourceColumn: 'target_id', columnCount: 1, targetSchema: 'public', targetTable: 'articles', targetColumn: 'id', name: 'self_reference_fk' },
      { sourceTable: 'articles_topics_relations', sourceColumn: 'source_id', columnCount: 1, targetSchema: 'public', targetTable: 'articles', targetColumn: 'id', name: 'internal_source_fk' },
      { sourceTable: 'articles_locales', sourceColumn: 'parent_id', columnCount: 1, targetSchema: 'public', targetTable: 'articles', targetColumn: 'id', name: 'articles_locales_parent_fk' },
      { sourceTable: 'articles', sourceColumn: 'author', columnCount: 1, targetSchema: 'public', targetTable: 'cms_user', targetColumn: 'id', name: 'unexpected_external_fk' },
      { sourceTable: 'articles_topics_relations', sourceColumn: 'source_id', columnCount: 2, targetSchema: 'public', targetTable: 'articles', targetColumn: 'id', name: 'composite_internal_lookalike_fk' },
      { sourceTable: 'articles_locales', sourceColumn: 'parent_id', columnCount: 1, targetSchema: 'private', targetTable: 'articles', targetColumn: 'id', name: 'nonpublic_internal_lookalike_fk' },
    ])).toEqual([
      'ALTER TABLE "public"."articles" DROP CONSTRAINT "articles_author_fk"',
      'ALTER TABLE "public"."articles" DROP CONSTRAINT "unexpected_external_fk"',
      'ALTER TABLE "public"."articles_locales" DROP CONSTRAINT "nonpublic_internal_lookalike_fk"',
      'ALTER TABLE "public"."articles_topics_relations" DROP CONSTRAINT "composite_internal_lookalike_fk"',
      'ALTER TABLE "public"."articles_topics_relations" DROP CONSTRAINT "self_reference_fk"',
    ])
  })
})

test('storage identity survives module extraction and validates normalized names', () => {
  const product = Model({ name: 'product', tableName: 'catalog_products', schema: { title: text({ required: false }) } })
  const local = compileAppSchema({ models: [], modules: [Module({ name: 'catalog', models: [product] })] })
  expect(local.owners).toBeUndefined()
  const physical = compilePostgresSchema(local)
  expect(physical).toEqual(compilePostgresSchema(compileAppSchema({ models: [product] })))
  expect(physical.models[0]?.document.name).toBe('catalog_products')
  const directory = new URL('./migrations/', import.meta.url)
  expect(compileAppSchema({ models: [], modules: [Module({ name: 'catalog', migrations: directory, models: [product] })] }).owners)
    .toEqual([{ owner: 'module:catalog', directory: directory.href, models: ['product'] }])
  for (const tableName of ['catalog_products', 'aonida_users', 'mikro_orm_migrations', 'x'.repeat(64), '"quoted"']) {
    const other = Model({ name: 'other', tableName, schema: { label: text({ required: false }) } })
    expect(() => compilePostgresSchema(compileAppSchema({ models: [product, other] }))).toThrow()
  }
})

test('extension requires model consent, a direct owner dependency and a new field', () => {
  const compile = (consent: string[], required: string[], name = 'note') => compileAppSchema({
    models: [],
    modules: [
      Module({ name: 'review', modules: { required }, extensions: [{ model: 'item', fields: { [name]: text() } }] }),
      Module({ name: 'catalog', models: [Model({
        name: 'item', allowExtensions: consent, schema: { title: text({ required: false, immutable: true }) },
      })] }),
    ],
  })
  expect(() => compile([], ['catalog'])).toThrow(/allowExtensions/)
  expect(() => compile(['review'], [])).toThrow(/require "catalog"/)
  expect(() => compile(['review'], ['catalog'], 'title')).toThrow(/conflicts/)
  expect(compile(['review'], ['catalog']).models[0]?.fields.map(field => field.name)).toEqual(['title', 'note'])
})

test('draft snapshots require the extension and active target to share a lifecycle', () => {
  const review = Module({ name: 'review', extensions: [{ model: 'item', fields: { note: text() } }] })
  const item = Model({ name: 'item', allowExtensions: ['review'], lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: false }) } })
  expect(() => compileAppSchema({ models: [item], modules: [review({ enabled: false })] })).toThrow(/draft and revision/)
  expect(compileAppSchema({ models: [item], modules: [review] }).models[0]?.fields.map(field => field.name)).toEqual(['title', 'note'])
})
