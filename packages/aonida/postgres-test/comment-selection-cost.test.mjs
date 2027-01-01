import { Model, richText } from '../src/models/declarations.js'
import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

const story = Model({ name: 'selectionCostStory', localization: 'field', lifecycle: { drafts: true, revisions: true }, schema: {
  body: richText({ required: false, localized: true }),
  other: richText({ required: false, localized: true }),
} })

// Run with the isolated profiling PostgreSQL fixture used by editing-cost.test.mjs.
test.skipIf(process.env.AONIDA_MEASURE_EDITING !== '1')('comment remapping reads and writes only the changed field in bounded pages', () =>
  scenario(async ({ dashboard, sql }) => {
    await sql`CREATE EXTENSION pg_stat_statements`
    const client = await dashboard()
    const model = 'selectionCostStory', locale = 'pl'
    const value = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted text.' }] }] }
    let { document } = await client.createDocument(model, { locale, data: { body: value, other: value } })
    const key = path => JSON.stringify(['localized', locale, [path]])
    const activity = async () => (await sql`SELECT
      coalesce(sum(calls) FILTER (WHERE query ILIKE 'select t.id, t.anchor_key%'), 0)::int AS reads,
      coalesce(sum(calls) FILTER (WHERE query ILIKE 'update public.editorial_comment_threads t%'), 0)::int AS writes,
      coalesce(sum(rows) FILTER (WHERE query ILIKE 'update public.editorial_comment_threads t%'), 0)::int AS rows
      FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname=current_database()) AND toplevel`)[0]
    const seed = async (path, count) => {
      const block = document[path].content[0]
      const anchor = { scope: 'localized', locale, path: [path], selection: {
        version: 1, sourceVersion: document.version, sourceUpdatedAt: document.updatedAt,
        start: { blockId: block.attrs.id, offset: 0 }, end: { blockId: block.attrs.id, offset: 6 },
        quote: 'Quoted', before: '', after: ' text.',
      }, selectionMapping: { sourceVersion: document.version, targetVersion: document.version } }
      await sql`INSERT INTO public.editorial_comment_threads (id, model, document_id, anchor_key, anchor, created_at)
        SELECT gen_random_uuid(), ${model}, ${document.id}, ${key(path)}, ${JSON.stringify(anchor)}::jsonb, now()
        FROM generate_series(1, ${count}::int)`
    }
    const measure = async (suffix) => {
      const prior = await activity()
      const block = document.body.content[0]
      const before = performance.now()
      const result = await client.updateDocument(model, document.id, { locale, scope: 'localized', expectedVersion: document.version,
        data: { body: { ...document.body, content: [{ ...block, content: [{ type: 'text', text: 'Quoted text.' + suffix }] }] } },
        selectionMappingKeys: [key('body')],
      })
      const ms = +(performance.now() - before).toFixed(2)
      document = result.document
      const after = await activity()
      return { ms, reads: after.reads - prior.reads, writes: after.writes - prior.writes, rows: after.rows - prior.rows }
    }

    const zero = await measure(' zero')
    await seed('other', 129)
    const unrelated = await measure(' unrelated')
    await seed('body', 129)
    const busy = await measure(' busy')
    expect(zero).toMatchObject({ reads: 1, writes: 0, rows: 0 })
    expect(unrelated).toMatchObject({ reads: 1, writes: 0, rows: 0 })
    expect(busy).toMatchObject({ reads: 2, writes: 2, rows: 129 })
    expect(await sql`SELECT anchor_key, count(*)::int AS total, count(*) FILTER (WHERE anchor ? 'selection')::int AS active
      FROM public.editorial_comment_threads WHERE document_id = ${document.id} GROUP BY anchor_key ORDER BY anchor_key`)
      .toEqual([{ anchor_key: key('body'), total: 129, active: 0 }, { anchor_key: key('other'), total: 129, active: 129 }])
    console.info('Comment remapping', JSON.stringify({ zero, unrelated, busy }))
  }, [], undefined, undefined, undefined, { models: [story] }), 60_000)
