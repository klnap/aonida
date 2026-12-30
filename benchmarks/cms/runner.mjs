import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import pg from 'pg'
const who = basename(process.cwd())
assert(['app', 'stable', 'beta'].includes(who))
const a = who === 'app'
const [mode, sizeText, trial] = process.argv.slice(2)
const size = Number(sizeText)
const url = new URL(process.env.DATABASE_URL)
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
assert.equal(url.port, process.env.PGPORT)
assert.equal(url.pathname, '/stage12_app')
assert(!url.search && !url.hash)
url.pathname =
  '/stage12_' + who + (['writes', 'native', 'extended', 'extra'].includes(mode) ? '_trial' : '')
process.env.DATABASE_URL = url.href
const sql = new pg.Pool({ connectionString: url.href, max: 5 })
const start = performance.now()
const log = (record) =>
  console.log('RESULT ' + JSON.stringify({ who, size, trial, mode, ...record }))
const seed = mode === 'seed'
assert.equal(
  (await sql.query('show cluster_name')).rows[0].cluster_name,
  process.env.BENCH_CLUSTER,
)
const { open } = await import(a ? process.env.WORKSPACE + '/host.mjs' : './payload.mjs')
const host = await open(url.href, seed, process.env.BENCH_PASSWORD, mode)
const { call } = host
const init = performance.now() - start
const create = (model, data, extra) => call('create', model, { data, ...extra })
const slug = (n) => 'p' + String(n).padStart(7, '0')
const product = (n) => ({
  slug: slug(n),
  title: 'Product ' + n,
  segment: n % 17 === 0 ? 'rare' : 'common',
  description: n % 5 === 0 ? null : 'x'.repeat(20 + ((17 * n) % 450)),
})
try {
  if (seed) {
    const first = await create('product', product(1))
    console.log(first)
    const asset = await create('asset', { title: 'Portrait', mime: 'image/png' })
    const author = await create('author', { title: 'Ada', portrait: asset.id })
    const categories = []
    for (const title of ['Travel', 'Books', 'Food'])
      categories.push((await create('category', { title })).id)
    const variant = await create('variant', { title: 'Large', product: first.id })
    writeFileSync(
      'ids.json',
      JSON.stringify({ first: first.id, author: author.id, categories, variant: variant.id }),
    )
  }
  const ids = JSON.parse(readFileSync('ids.json'))
  const byID = (model, id, args) => call(a ? 'findById' : 'findByID', model, { id, ...args })
  const article = (i, locale = 'en') => ({
    title: locale + ' story ' + i,
    story: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Story '.repeat(i % 2 ? 80 : 2048) }],
        },
      ],
    },
    layout: [
      { type: 'hero', title: 'Headline ' + i },
      { type: 'copy', body: 'Hello' },
    ],
  })
  const graph = (i) => ({
    ...article(i),
    author: ids.author,
    categories: ids.categories.slice(0, (i % 3) + 1),
  })
  const version = async (id, locale = 'en') =>
    (await call('getLifecycleMetadata', 'article', { ids: [id], locale }))[0].version
  const publish = async (id, locale = 'en') =>
    a
      ? call('publish', 'article', {
          id,
          locale,
          expectedVersion: await version(id, locale),
          includeShared: true,
        })
      : call('update', 'article', { id, locale, data: { _status: 'published' } })
  if (mode === 'graph') {
    ids.articles ??= []
    for (let i = ids.articles.length; i < 12; i++) {
      const row = await create('article', graph(i), { locale: 'en', ...(!a && { draft: true }) })
      if (a)
        await call('createLocale', 'article', {
          id: row.id,
          locale: 'pl',
          data: article(i, 'pl'),
          expectedVersion: await version(row.id),
        })
      else
        await call('update', 'article', {
          id: row.id,
          locale: 'pl',
          data: article(i, 'pl'),
          draft: true,
        })
      if (i < 9) {
        await publish(row.id)
        if (a) await publish(row.id, 'pl')
        else if (who === 'beta')
          await call('update', 'article', {
            id: row.id,
            locale: 'pl',
            data: { ...article(i, 'pl'), _status: 'published' },
            draft: false,
          })
      }
      ids.articles.push(row.id)
      writeFileSync('ids.json', JSON.stringify(ids))
    }
    log({ ms: performance.now() - start })
  }
  if (mode === 'load' || mode === 'extended') {
    assert([1000, 10000, 100000, 1000000].includes(size))
    const before = performance.now()
    const previous = Number((await sql.query('select count(*) as n from product')).rows[0].n)
    assert(previous <= size)
    // Only the flat model has no locale, publication or relationship side tables.
    await sql.query(
      `insert into product (${a ? 'id,' : ''}slug,title,segment,description)
      select ${a ? "'product_' || lpad(i::text,26,'0')," : ''} 'p'||lpad(i::text,7,'0'),'Product '||i,
      case when i%17=0 then 'rare' else 'common' end,
      case when i%5<>0 then repeat('x',20+(17*i)%450) end from generate_series($1::int,$2::int) i`,
      [previous + 1, size],
    )
    await sql.query('vacuum analyze product')
    log({
      previous,
      ms: performance.now() - before,
      ...(
        await sql.query(
          "select count(*)::int as rows,pg_table_size('product')::int8 as heap,pg_indexes_size('product')::int8 as indexes from product",
        )
      ).rows[0],
    })
  }
  if (['extra', 'extended'].includes(mode))
    await (
      await import('./extra.mjs')
    ).extra({ a, host, ids, call, log, sql, slug, size, mode, article, product })
  if (mode === 'editorial') {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    log({ name: 'idle', init, rss: process.memoryUsage().rss })
    const read = async () => {
      const row = await byID('article', ids.articles[2], {
        locale: 'pl',
        ...(a ? { stage: 'published' } : { draft: false }),
      })
      const expected = article(2, 'pl')
      assert.equal(row.title, expected.title)
      assert.deepEqual(row.layout, expected.layout)
      if (a) {
        const { id } = row.story.content[0].attrs
        assert.equal(typeof id, 'string')
        expected.story.content[0].attrs = { id }
      }
      assert.deepEqual(row.story, expected.story)
      assert.equal(row.author, ids.author)
      assert.deepEqual(row.categories, ids.categories)
      return row
    }
    const expand = async (depth) => {
      const row = await read()
      const [author, ...categories] = await Promise.all([
        byID('author', row.author),
        ...(depth > 1 ? row.categories.map((id) => byID('category', id)) : []),
      ])
      assert.equal(author.title, 'Ada')
      if (depth > 1)
        assert.deepEqual(
          categories.map((c) => c.title),
          ['Travel', 'Books', 'Food'],
        )
      if (depth > 2) assert.equal((await byID('asset', author.portrait)).title, 'Portrait')
    }
    for (const [name, work] of Object.entries({
      layout: read,
      author: () => expand(1),
      multiple: () => expand(2),
      portrait: () => expand(3),
    })) {
      const us = []
      for (let i = 0; i < 45; i++) {
        const before = performance.now()
        await work()
        if (i >= 5) us.push(Math.round(1000 * (performance.now() - before)))
      }
      log({ name, us })
    }
  }
  if (mode === 'writes')
    await (
      await import('./writes.mjs')
    ).writes({ host, call, ids, create, article, graph, byID, version, product, a, log, sql })
  if (mode === 'native')
    await (await import(process.env.WORKSPACE + '/native.mjs')).native({ host, ids, log, sql })
  if (mode === 'profile') await (await import('./profile.mjs')).profile({ call, sql, log, slug })
  if (['check', 'run', 'diagnose', 'pressure', 'arrivals'].includes(mode)) {
    const { run } = await import('./work.mjs')
    await run({ host, ids, byID, product, a, call, sql, init, size, mode, log, slug, article })
  }
} finally {
  await host.close()
  await sql.end()
}
process.exit(0)
