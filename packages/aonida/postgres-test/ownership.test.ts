import { MikroORM } from '@mikro-orm/postgresql'
import { describe, expect, test } from 'vite-plus/test'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { diffSchema } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { Model, reference } from '../src/models/declarations.js'
import { withDatabase } from '../../../tooling/testing/postgres/support.js'

const articles = Model({
  name: 'articles', lifecycle: { drafts: true, revisions: true }, localization: 'field', schema: {
    author: reference('authors', { required: false }),
    topics: reference('topics', { required: false, many: true }),
  },
})
const authors = { id: 'authors', fields: [{ name: 'name', type: 'text' }] } as const
const topics = { id: 'topics', fields: [{ name: 'name', type: 'text' }] } as const

describe('PostgreSQL model ownership migrations', () => {
  test('drops only legacy cross-model FKs and preserves data, same-owner FKs, and absent-owner tables', async () => {
    await withDatabase(async (url, sql) => {
      const all = compilePostgresSchema(compileAppSchema({ models: [articles, authors, topics] }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(all), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }

      await sql.unsafe('ALTER TABLE articles ADD CONSTRAINT article_author_legacy_fk FOREIGN KEY (author) REFERENCES authors(id)')
      await sql.unsafe('ALTER TABLE articles_topics_relations ADD CONSTRAINT article_topics_legacy_fk FOREIGN KEY (target_id) REFERENCES topics(id)')
      await sql.unsafe('ALTER TABLE articles_topics_relations ADD CONSTRAINT article_topics_self_legacy_fk FOREIGN KEY (target_id) REFERENCES articles(id)')
      await sql.unsafe("INSERT INTO authors (id) VALUES ('author-1')")
      await sql.unsafe("INSERT INTO topics (id) VALUES ('topic-1')")
      await sql.unsafe("INSERT INTO articles (id, author) VALUES ('article-1', 'author-1')")
      await sql.unsafe("INSERT INTO articles (id) VALUES ('article-target')")
      await sql.unsafe("INSERT INTO articles (id) VALUES ('topic-1')")
      await sql.unsafe("INSERT INTO articles_topics_relations (source_id, target_id, position) VALUES ('article-1', 'topic-1', 0)")

      const configured = compilePostgresSchema(compileAppSchema({ models: [articles, authors, topics] }))
      const catalog = await sql.unsafe("SELECT conname, conrelid::regclass::text AS source FROM pg_constraint WHERE contype='f' AND conrelid::regclass::text LIKE 'articles%'")
      expect(catalog.map(row => row.conname)).toContain('article_author_legacy_fk')
      const planned = await diffSchema({ url, schema: configured })
      expect(planned.some(statement => statement.toLowerCase().includes('drop constraint "article_author_legacy_fk"'))).toBe(true)
      expect(planned.some(statement => statement.toLowerCase().includes('drop constraint "article_topics_legacy_fk"'))).toBe(true)
      expect(planned.some(statement => statement.toLowerCase().includes('drop constraint "article_topics_self_legacy_fk"'))).toBe(true)
      expect(planned.some(statement => statement.includes('content_reference_index'))).toBe(false)
      expect(planned.filter(statement => statement.includes('DROP CONSTRAINT')).some(statement => statement.includes('articles_locales_parent_id'))).toBe(false)

      for (const statement of planned.filter(item => item.includes('DROP CONSTRAINT'))) await sql.unsafe(statement)
      const beforeAbsentOwner = await sql.unsafe("SELECT count(*)::int AS count FROM articles")
      const targetTablesBefore = await sql.unsafe("SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public' AND tablename IN ('authors','topics')")

      // A dangling reference is invalid at the logical boundary.
      expect(() => compileAppSchema({ models: [articles] })).toThrow(/MODEL_NOT_FOUND/)
      // Exercise the physical migration planner with only the source owner's tables.
      const withoutTargets = { ...configured, models: configured.models.filter(entry => entry.model.id === 'articles') }
      expect(withoutTargets.models).toHaveLength(1)
      const absentOwnerPlan = await diffSchema({ url, schema: withoutTargets })
      expect(absentOwnerPlan.some(statement => statement.match(/^DROP TABLE/i))).toBe(false)
      const values = await sql.unsafe("SELECT a.author, r.target_id FROM articles a JOIN articles_topics_relations r ON r.source_id=a.id WHERE a.id='article-1'")
      expect(values).toEqual([{ author: 'author-1', target_id: 'topic-1' }])
      expect(beforeAbsentOwner[0]?.count).toBe(3)
      expect(targetTablesBefore[0]?.count).toBe(2)
      const ownConstraint = await sql.unsafe("SELECT 1 FROM pg_constraint WHERE conname='articles_locales_parent_id_articles_id_fk'")
      expect(ownConstraint).toHaveLength(1)

      // An omitted extension column on a retained table is not a verified legacy reference.
      await sql.unsafe('ALTER TABLE articles ADD COLUMN archived_by text CONSTRAINT archive_extension_fk REFERENCES authors(id)')
      await expect(diffSchema({ url, schema: configured })).rejects.toThrow(/ownership/)
      expect(await sql.unsafe("SELECT 1 FROM pg_constraint WHERE conname='archive_extension_fk'")).toHaveLength(1)
    })
  })
})
