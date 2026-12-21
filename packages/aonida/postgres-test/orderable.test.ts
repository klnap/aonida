import { join } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'
import type { CompiledModel } from 'aonida/database'
import type { ContentQuery, OutboxEvent, ProjectLocalizationState } from 'aonida/database'
import { databaseOf, createOrm, sql } from '../src/database/postgres/orm/index.js'
import { postgresContentSession } from "../../modules/content/postgres/content.js"
import type { PostgresModelSchema } from '../src/database/postgres/schema.js'
import { orderableRootStatements } from "../../modules/ordering/postgres/orderable-schema.js"
import { postgresOrderable } from "../../modules/ordering/postgres/orderable.js"
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, withDatabase } from '../../../tooling/testing/postgres/support.js'

const gap = 1n << 32n

describe('PostgreSQL orderable rankings', () => {
  test('preserves legacy numeric order, saves exact moves, splits locales, initializes new members, and rejects stale edits', async () => {
    const folder = join(aonidaRepositoryRoot, 'packages/create-aonida/starter/migrations')
    await withDatabase(async (url, raw) => {
      await migrate({ url, folder })
      await raw.unsafe(`CREATE TABLE products (id text PRIMARY KEY, title text NOT NULL, position double precision, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
      await raw.unsafe(`CREATE TABLE orderable_categories_fixture (id text PRIMARY KEY, title text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
      await raw.unsafe(`CREATE TABLE orderable_listings_fixture (id text PRIMARY KEY, title text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
      await raw.unsafe(`CREATE TABLE product_categories_relations (source_id text NOT NULL, target_id text NOT NULL, position int NOT NULL)`)
      await raw.unsafe(`CREATE TABLE listing_products_relations (source_id text NOT NULL, target_id text NOT NULL, position int NOT NULL)`)
      await raw.unsafe(`INSERT INTO products(id,title,position) VALUES ('doc_a','A',20),('doc_b','B',10),('doc_c','C',NULL)`)
      await raw.unsafe(`INSERT INTO orderable_categories_fixture(id,title) VALUES ('cat_shoes','Shoes'),('cat_sport','Sport')`)
      await raw.unsafe(`INSERT INTO orderable_listings_fixture(id,title) VALUES ('listing_featured','Featured')`)
      await raw.unsafe(`INSERT INTO product_categories_relations(source_id,target_id,position) VALUES ('doc_a','cat_shoes',0),('doc_b','cat_shoes',1),('doc_b','cat_sport',0),('doc_c','cat_sport',1)`)
      await raw.unsafe(`INSERT INTO listing_products_relations(source_id,target_id,position) VALUES ('listing_featured','doc_b',0),('listing_featured','doc_c',1)`)

      const categories = {
        id: 'categories', singleton: false, publishing: true, lifecycle: { drafts: { autosave: false }, revisions: { max: 0 } }, contentPublic: true, localization: 'field',
        search: { titleField: 'title', fields: [{ path: 'title', steps: [{ field: 'title' }], localized: false, weight: 'high', prose: false, primary: true }], filename: false },
        fields: [{ name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false, required: true, unique: false, trackChanges: true }],
      } as unknown as CompiledModel
      const categoryEntry = {
        model: categories, document: { name: 'orderable_categories_fixture', model: 'categories', kind: 'document', columns: [
          { name: 'id', dataType: 'text', unique: false }, { name: 'title', fieldPath: ['title'], dataType: 'text', unique: false },
        ] }, relations: [],
      } as unknown as PostgresModelSchema
      const categoryField = { name: 'categories', path: 'categories', type: 'relationship', relationTo: 'categories', hasMany: true, localized: false, content: { public: true } }
      const listings = { ...categories, id: 'listings', fields: [{ name: 'products', path: 'products', type: 'relationship', relationTo: 'products', inverse: 'listings', hasMany: true, localized: false, content: { public: true } }] } as unknown as CompiledModel
      const listingField = listings.fields[0]!
      const listingEntry = {
        model: listings, document: { name: 'orderable_listings_fixture', model: 'listings', kind: 'document', columns: [
          { name: 'id', dataType: 'text', unique: false }, { name: 'title', fieldPath: ['title'], dataType: 'text', unique: false },
        ] }, relations: [{ path: ['products'], name: 'listing_products_relations', sourceModel: 'listings', sourceTable: 'orderable_listings_fixture', targetModel: 'products', field: listingField }],
      } as unknown as PostgresModelSchema

      const model = {
        id: 'products', singleton: false, publishing: true, lifecycle: { drafts: { autosave: false }, revisions: { max: 0 } }, contentPublic: true, localization: 'field', orderable: true,
        manualOrderField: 'position',
        search: { titleField: 'title', fields: [{ path: 'title', steps: [{ field: 'title' }], localized: false, weight: 'high', prose: false, primary: true }], filename: false },
        fields: [
          { name: 'title', path: 'title', type: 'text', dataType: 'string', localized: false, required: true, unique: false, trackChanges: true },
          { name: 'position', path: 'position', type: 'number', dataType: 'number', localized: false, required: false, unique: false, trackChanges: true },
          categoryField,
        ],
      } as unknown as CompiledModel
      const entry = {
        model,
        document: { name: 'products', model: 'products', kind: 'document', columns: [
          { name: 'id', dataType: 'text', unique: false },
          { name: 'title', fieldPath: ['title'], dataType: 'text', unique: false },
          { name: 'position', fieldPath: ['position'], dataType: 'doublePrecision', unique: false },
        ] },
        relations: [{ path: ['categories'], name: 'product_categories_relations', sourceModel: 'products', sourceTable: 'products', targetModel: 'categories', field: categoryField }],
      } as unknown as PostgresModelSchema

      for (const statement of orderableRootStatements(entry)) await raw.unsafe(statement)
      const orm = await createOrm({ url, maxConnections: 4 })
      try {
        const db = databaseOf(orm.em)
        const orderingEvents: OutboxEvent[] = []
        const ops = postgresOrderable(db, new Map([['products', entry], ['categories', categoryEntry], ['listings', listingEntry]]),
          callback => db.transaction(tx => callback(tx, async events => { orderingEvents.push(...events) })), 'https://cms.test/')
        const identity = { model: 'products', source: 'global', contextId: '' }
        const first = await ops.snapshot({ ...identity, offset: 0, limit: 50 })
        expect(first.items.map(item => item.id)).toEqual(['doc_b', 'doc_a', 'doc_c'])
        expect(first.items.map(item => item.rank)).toEqual([(gap).toString(), (gap * 2n).toString(), (gap * 3n).toString()])
        expect(first.items.map(item => item.title)).toEqual(['B', 'A', 'C'])
        const localization: ProjectLocalizationState = { initialized: true, defaultLocale: 'en', locales: [{ code: 'en', label: 'English', direction: 'ltr' }], modelLocaleSelections: [] }
        const content = postgresContentSession(db, { models: [entry, categoryEntry, listingEntry] }, { deadline: Date.now() + 10_000 }, localization)
        const publicPage = await content.query({ operation: 'find', model, locale: 'en', draft: false, sort: [],
          order: { scope: 'global' }, pagination: { mode: 'page', page: 1, offset: 0, limit: 2 },
          projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } } as ContentQuery)
        expect(publicPage.rows.slice(0, 2).map(row => (row.value as { id: string }).id)).toEqual(['doc_b', 'doc_a'])
        expect(publicPage.rows).toHaveLength(2)
        expect(publicPage.hasNext).toBe(true)
        const last = await content.query({ operation: 'find', model, locale: 'en', draft: false, sort: [],
          order: { scope: 'global' }, pagination: { mode: 'page', page: 2, offset: 2, limit: 2 },
          projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } } as ContentQuery)
        expect(last.rows.map(row => row.value)).toEqual([{ id: 'doc_c' }])
        expect(last.hasNext).toBe(false)

        // A move to the same side of a target still has to make the item adjacent to it.
        const adjacent = await ops.save({ ...identity, expectedVersion: first.version, placements: [{ id: 'doc_b', beforeId: 'doc_c' }] })
        expect(adjacent.items.map(item => item.id)).toEqual(['doc_a', 'doc_b', 'doc_c'])
        expect(orderingEvents).toHaveLength(1)
        expect(orderingEvents[0]).toMatchObject({ type: 'tbd.cms.ordering.changed.v1', data: { model: 'products', source: 'global', contextId: null, locale: null } })
        const repeated = await ops.save({ ...identity, expectedVersion: adjacent.version, placements: [{ id: 'doc_b', beforeId: 'doc_c' }] })
        expect(repeated.version).toBe(adjacent.version)
        expect(orderingEvents).toHaveLength(1)
        expect(repeated.items.map(item => item.id)).toEqual(['doc_a', 'doc_b', 'doc_c'])
        const restored = await ops.save({ ...identity, expectedVersion: repeated.version, placements: [{ id: 'doc_b', beforeId: 'doc_a' }] })
        expect(restored.items.map(item => item.id)).toEqual(['doc_b', 'doc_a', 'doc_c'])
        const moved = await ops.save({ ...identity, expectedVersion: restored.version, placements: [{ id: 'doc_c', beforeId: 'doc_b' }] })
        expect(moved.items.map(item => item.id)).toEqual(['doc_c', 'doc_b', 'doc_a'])
        expect(moved.version).toBe(restored.version + 1)

        await ops.setMode({ ...identity, mode: 'per-locale', locales: ['en', 'pl'], locale: 'en', expectedVersion: moved.modeVersion })
        const polish = await ops.snapshot({ ...identity, locale: 'pl', offset: 0, limit: 50 })
        expect(polish.items.map(item => item.id)).toEqual(['doc_c', 'doc_b', 'doc_a'])

        await raw.unsafe(`INSERT INTO products(id,title) VALUES ('doc_d','D')`)
        const withNewMember = await ops.snapshot({ ...identity, locale: 'pl', offset: 0, limit: 50 })
        expect(withNewMember.items.map(item => item.id)).toEqual(['doc_c', 'doc_b', 'doc_a', 'doc_d'])

        const polishEdit = await ops.save({ ...identity, locale: 'pl', expectedVersion: withNewMember.version, placements: [{ id: 'doc_d', beforeId: 'doc_c' }] })
        const remoteTarget = await ops.snapshot({ ...identity, locale: 'pl', search: 'doc_c', offset: 0, limit: 20 })
        expect(remoteTarget.items.map(item => item.id)).toEqual(['doc_c'])
        const crossPageMove = await ops.save({ ...identity, locale: 'pl', expectedVersion: polishEdit.version, placements: [{ id: 'doc_a', afterId: remoteTarget.items[0]!.id }] })
        expect(crossPageMove.items.map(item => item.id)).toEqual(['doc_d', 'doc_c', 'doc_a', 'doc_b'])
        const english = await ops.snapshot({ ...identity, locale: 'en', offset: 0, limit: 50 })
        const englishEdit = await ops.save({ ...identity, locale: 'en', expectedVersion: english.version, placements: [{ id: 'doc_a', beforeId: 'doc_b' }] })
        expect(polishEdit.items.map(item => item.id)).toEqual(['doc_d', 'doc_c', 'doc_b', 'doc_a'])
        expect(englishEdit.items.map(item => item.id)).toEqual(['doc_c', 'doc_a', 'doc_b', 'doc_d'])
        const [polishConcurrentState, englishConcurrentState] = await Promise.all([
          ops.snapshot({ ...identity, locale: 'pl', offset: 0, limit: 50 }),
          ops.snapshot({ ...identity, locale: 'en', offset: 0, limit: 50 }),
        ])
        const [polishConcurrent, englishConcurrent] = await Promise.all([
          ops.save({ ...identity, locale: 'pl', expectedVersion: polishConcurrentState.version, placements: [{ id: 'doc_a', beforeId: 'doc_d' }] }),
          ops.save({ ...identity, locale: 'en', expectedVersion: englishConcurrentState.version, placements: [{ id: 'doc_b', afterId: 'doc_d' }] }),
        ])
        expect(polishConcurrent.items.map(item => item.id)).toEqual(['doc_a', 'doc_d', 'doc_c', 'doc_b'])
        expect(englishConcurrent.items.map(item => item.id)).toEqual(['doc_c', 'doc_a', 'doc_d', 'doc_b'])
        const sameScopeState = await ops.snapshot({ ...identity, locale: 'en', offset: 0, limit: 50 })
        const competing = await Promise.allSettled([
          ops.save({ ...identity, locale: 'en', expectedVersion: sameScopeState.version, placements: [{ id: 'doc_c', beforeId: 'doc_b' }] }),
          ops.save({ ...identity, locale: 'en', expectedVersion: sameScopeState.version, placements: [{ id: 'doc_d', beforeId: 'doc_a' }] }),
        ])
        expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        const staleConcurrent = competing.find(result => result.status === 'rejected')
        expect(staleConcurrent?.status === 'rejected' && staleConcurrent.reason.code).toBe('CONCURRENCY_CONFLICT')
        await raw.unsafe(`UPDATE public.cms_ordering_positions SET rank = 0 WHERE model = 'products' AND source = 'global' AND context_id = '' AND locale = 'en'`)
        const tied = await ops.snapshot({ ...identity, locale: 'en', offset: 0, limit: 50 })
        expect(tied.items.map(item => item.id)).toEqual(['doc_a', 'doc_b', 'doc_c', 'doc_d'])
        let ordered = tied.items.map(item => item.id)
        let version = tied.version
        const oracleMove = (id: string, targetId: string, side: 'before' | 'after') => {
          const without = ordered.filter(item => item !== id)
          const targetIndex = without.indexOf(targetId)
          without.splice(targetIndex + (side === 'after' ? 1 : 0), 0, id)
          const changed = without.some((item, index) => item !== ordered[index])
          ordered = without
          return changed
        }
        for (const [id, targetId, side] of [
          ['doc_d', 'doc_a', 'before'], ['doc_b', 'doc_c', 'after'], ['doc_a', 'doc_c', 'after'],
          ['doc_d', 'doc_b', 'after'], ['doc_d', 'doc_b', 'after'],
        ] as const) {
          const changed = oracleMove(id, targetId, side)
          const saved = await ops.save({ ...identity, locale: 'en', expectedVersion: version,
            placements: [{ id, ...(side === 'before' ? { beforeId: targetId } : { afterId: targetId }) }] })
          expect(saved.items.map(item => item.id)).toEqual(ordered)
          expect(saved.version).toBe(version + Number(changed))
          version = saved.version
        }
        await raw.unsafe(`UPDATE public.cms_ordering_positions SET rank = CASE document_id
          WHEN 'doc_a' THEN 9223372036854775804 WHEN 'doc_b' THEN 9223372036854775805
          WHEN 'doc_c' THEN 9223372036854775806 ELSE 9223372036854775807 END
          WHERE model = 'products' AND source = 'global' AND context_id = '' AND locale = 'en'`)
        const overflowState = await ops.snapshot({ ...identity, locale: 'en', offset: 0, limit: 50 })
        const overflowMove = await ops.save({ ...identity, locale: 'en', expectedVersion: overflowState.version, placements: [{ id: 'doc_a', afterId: 'doc_d' }] })
        expect(overflowMove.items.map(item => item.id)).toEqual(['doc_b', 'doc_c', 'doc_d', 'doc_a'])
        const stale = await ops.save({ ...identity, locale: 'en', expectedVersion: english.version, placements: [{ id: 'doc_b', beforeId: 'doc_c' }] }).catch(error => error)
        expect(stale.code).toBe('CONCURRENCY_CONFLICT')
        const persisted = await db.execute(sql`SELECT document_id FROM public.cms_ordering_positions WHERE model = 'products' AND source = 'global' AND context_id = '' AND locale = 'pl' ORDER BY rank, document_id COLLATE "C"`)
        expect(persisted.map(row => String(row.document_id))).toEqual(['doc_a', 'doc_d', 'doc_c', 'doc_b'])

        const sourceKey = 'out:products:categories'
        const listingSourceKey = 'in:listings:products'
        const sources = await ops.sources({ model: 'products' })
        expect(sources.sources.map(source => source.key)).toContain(sourceKey)
        expect(sources.sources.map(source => source.key)).toContain(listingSourceKey)
        const configured = await ops.configureSources({ model: 'products', enabled: [sourceKey, listingSourceKey], globalEnabled: true, expectedVersion: sources.version })
        expect(configured.sources.filter(source => source.enabled).map(source => source.key)).toEqual([sourceKey, listingSourceKey])
        const contexts = await ops.contexts({ model: 'products', source: sourceKey, contextId: '', offset: 0, limit: 50 })
        expect(contexts.contexts.map(context => context.id)).toEqual(['cat_shoes', 'cat_sport'])
        const shoesIdentity = { model: 'products', source: sourceKey, contextId: 'cat_shoes' }
        const sportIdentity = { model: 'products', source: sourceKey, contextId: 'cat_sport' }
        const shoes = await ops.snapshot({ ...shoesIdentity, offset: 0, limit: 50 })
        const sport = await ops.snapshot({ ...sportIdentity, offset: 0, limit: 50 })
        expect(shoes.items.map(item => item.id)).toEqual(['doc_a', 'doc_b'])
        expect(sport.items.map(item => item.id)).toEqual(['doc_b', 'doc_c'])
        const shoesMoved = await ops.save({ ...shoesIdentity, expectedVersion: shoes.version, placements: [{ id: 'doc_b', beforeId: 'doc_a' }] })
        expect(shoesMoved.items.map(item => item.id)).toEqual(['doc_b', 'doc_a'])
        const sportAgain = await ops.snapshot({ ...sportIdentity, offset: 0, limit: 50 })
        expect(sportAgain.items.map(item => item.id)).toEqual(['doc_b', 'doc_c'])
        const globalAgain = await ops.snapshot({ ...identity, locale: 'pl', offset: 0, limit: 50 })
        expect(globalAgain.items.map(item => item.id)).toEqual(['doc_a', 'doc_d', 'doc_c', 'doc_b'])
        const listingIdentity = { model: 'products', source: listingSourceKey, contextId: 'listing_featured' }
        const listing = await ops.snapshot({ ...listingIdentity, offset: 0, limit: 50 })
        expect(listing.items.map(item => item.id)).toEqual(['doc_b', 'doc_c'])
        const publicIncomingContext = await content.query({ operation: 'find', model, locale: 'en', draft: false, sort: [],
          order: { scope: 'context', relationship: listingSourceKey, contextId: 'listing_featured' }, pagination: { mode: 'page', page: 1, limit: 10 },
          projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } } as ContentQuery)
        expect(publicIncomingContext.rows.map(row => (row.value as { id: string }).id)).toEqual(['doc_b', 'doc_c'])
        await raw.unsafe(`UPDATE orderable_categories_fixture SET title = 'Shoes renamed' WHERE id = 'cat_shoes'`)
        const renamed = await ops.snapshot({ ...shoesIdentity, offset: 0, limit: 50 })
        expect(renamed.items.map(item => item.id)).toEqual(['doc_b', 'doc_a'])
        await raw.unsafe(`INSERT INTO product_categories_relations(source_id,target_id,position) VALUES ('doc_c','cat_shoes',2)`)
        const afterRelationAdd = await ops.snapshot({ ...shoesIdentity, offset: 0, limit: 50 })
        expect(afterRelationAdd.items.map(item => item.id)).toEqual(['doc_b', 'doc_a', 'doc_c'])
        await raw.unsafe(`DELETE FROM product_categories_relations WHERE source_id = 'doc_c' AND target_id = 'cat_shoes'`)
        const afterRelationRemove = await ops.snapshot({ ...shoesIdentity, offset: 0, limit: 50 })
        expect(afterRelationRemove.items.map(item => item.id)).toEqual(['doc_b', 'doc_a'])
        await raw.unsafe(`INSERT INTO products(id,title) VALUES ('doc_e','E')`)
        await raw.unsafe(`INSERT INTO product_categories_relations(source_id,target_id,position) VALUES ('doc_e','cat_shoes',3)`)
        const publicContext = await content.query({ operation: 'find', model, locale: 'en', draft: false, sort: [],
          order: { scope: 'context', relationship: sourceKey, contextId: 'cat_shoes' }, pagination: { mode: 'page', page: 1, limit: 10 },
          projection: { fields: [{ name: 'id', mode: 'identity', identity: true }] } } as ContentQuery)
        expect(publicContext.rows.map(row => (row.value as { id: string }).id)).toEqual(['doc_b', 'doc_a', 'doc_e'])
      } finally { await orm.close() }
    })
  }, 120_000)
})
