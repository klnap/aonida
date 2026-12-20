import { describe, expect, test } from 'vite-plus/test'
import { buildEntitySchemas } from './entities.js'
import { compilePostgresSchema } from './schema.js'
import { crossOwnerReferenceDropStatements } from './migrations.js'
import type { CompiledSchema } from '../../models/schema.js'
import type { PostgresSchema } from './schema.js'
import { compileAppSchema } from '../../application/app-services.js'
import { defineModel, text } from '../../models/declarations.js'
import { defineModule } from '../../models/types.js'

describe('model persistence ownership', () => {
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
    expect(article.meta.properties.author.entity).toBeUndefined()
    expect(locales.meta.properties.parent_id.kind).toBe('m:1')
    expect(revisions.meta.properties.document_id.kind).toBe('m:1')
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

    expect(relation.meta.properties.source_id.kind).toBe('m:1')
    expect(relation.meta.properties.target_id).toMatchObject({ type: 'string', fieldName: 'target_id' })
    expect(relation.meta.properties.target_id.entity).toBeUndefined()
  })

  test('retains disabled module models and extensions only in the persistence schema', () => {
    const articles = defineModel({ name: 'articles', localization: 'none', fields: { title: text() } })
    const archive = defineModel({ name: 'archive', localization: 'none', migrations: 'owners/archive', fields: { title: text() } })
    const inactive = defineModule({
      name: 'archive',
      migrations: 'owners/archive-module',
      models: [archive],
      extensions: [{ model: 'articles', fields: [{ name: 'legacyReference', type: 'text' }] }],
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
