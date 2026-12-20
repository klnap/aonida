import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

export async function extra({ a, host, ids, call, log, sql, slug, size, mode, article, product }) {
  const cases = {}
  const eq = (value) => ({ [a ? 'eq' : 'equals']: value })
  const find = async (where) => {
    const result = await call('find', 'product', {
      where, ...(a ? { pagination: { limit: 10, total: true }, sort: ['slug'] } : { limit: 10, sort: 'slug' }),
    })
    return a ? { rows: result.results, count: result.pagination.total.items } : { rows: result.docs, count: result.totalDocs }
  }
  cases.compound = async () => {
    const result = await find({ and: [{ slug: eq(slug(17)) }, { segment: eq('rare') }] })
    assert.equal(result.count, 1)
    assert.equal(result.rows[0].title, 'Product 17')
  }
  cases.common = async () => {
    const result = await find({ segment: eq('common') })
    assert.equal(result.count, size - Math.floor(size / 17))
    assert.equal(result.rows[9].slug, slug(10))
  }
  const route = (q) => host.path + '?query=' + encodeURIComponent(JSON.stringify(q))
  async function get(query) {
    const response = await host.handle(new Request('http://127.0.0.1' + (a ? route(query) : query)))
    const data = await response.json()
    assert(response.ok, JSON.stringify(data).slice(0, 200))
    return data
  }
  const path = (id) =>
    a
      ? { operation: 'findById', model: 'article', id, locale: 'en', select: { title: true } }
      : '/api/article/' + id + '?depth=0&locale=en'
  const response = await host.handle(
    new Request('http://127.0.0.1' + (a ? route(path(ids.articles[10])) : path(ids.articles[10]))),
  )
  const hidden =
    response.status === 404 ||
    response.status === 403 ||
    (response.ok && (await response.json()) === null)
  log({ name: 'draftVisibility', status: response.status, hidden })
  assert(hidden)
  if (mode === 'extended') {
    cases.lastSlug = async () =>
      assert.equal((await find({ slug: eq(slug(size)) })).rows[0].title, product(size).title)
    cases.sqlDeep = async () =>
      assert.equal(
        (await sql.query('select slug from product order by slug offset $1 limit 10', [size - 10]))
          .rows[9].slug,
        slug(size),
      )
  } else {
    cases.singleRelation = async () => {
      const row = await get(
        a
          ? {
              operation: 'findById',
              model: 'variant',
              id: ids.variant,
              select: { title: true, product: { slug: true } },
            }
          : '/api/variant/' + ids.variant + '?depth=1',
      )
      assert.equal(row.product.slug, slug(1))
    }
    cases.shortRich = async () => {
      const value = await get(
        a
          ? {
              operation: 'findById',
              model: 'article',
              id: ids.articles[1],
              locale: 'en',
              select: { story: true },
            }
          : '/api/article/' + ids.articles[1] + '?locale=en&depth=0',
      )
      assert.deepEqual(value.story, article(1).story)
    }
    cases.serialize = async () => {
      const value = JSON.stringify(article(2))
      assert(value.length > 12000)
    }
    if (a) {
      const page = (after) =>
        get({
          operation: 'find',
          model: 'product',
          sort: 'slug',
          select: { slug: true },
          pagination: { mode: 'cursor', limit: 10, ...(after && { after }) },
        })
      const first = await page()
      assert(first.pagination.nav.cursors.next)
      cases.cursor = async () =>
        assert.equal((await page(first.pagination.nav.cursors.next)).results[0].slug, slug(11))
      const readers = await host.readers()
      cases.sharedRole = async () =>
        Promise.all(
          readers.map(async (actor) => {
            const { results } = await host.app.api.find(
              { model: 'product', where: { slug: { eq: slug(1) } }, select: { title: true } },
              { actor },
            )
            assert.deepEqual(results, [{ title: 'Product 1' }])
          }),
        )
      await host.prepareSearch()
      cases.search = async () => {
        const result = await get({
          operation: 'find',
          model: 'category',
          search: 'Books',
          select: { title: true },
        })
        assert.equal(result.results[0].title, 'Books')
      }
    }
  }
  if (mode === 'extra') {
    const id = ids.articles[0]
    let previous = 'en story 0',
      i = 0
    cases.publishDuringReads = async () => {
      const title = 'edition ' + ++i
      const version = async () =>
        (await call('getLifecycleMetadata', 'article', { ids: [id], locale: 'en' }))[0].version
      await call('update', 'article', {
        id,
        locale: 'en',
        data: { title },
        ...(a ? { scope: 'localized', expectedVersion: await version() } : { draft: true }),
      })
      assert.equal((await get(path(id))).title, previous)
      const publish = a
        ? call('publish', 'article', { id, locale: 'en', expectedVersion: await version() })
        : call('update', 'article', {
            id,
            locale: 'en',
            draft: false,
            data: { _status: 'published' },
          })
      await Promise.all([
        publish,
        ...Array.from({ length: 3 }, async () =>
          assert([previous, title].includes((await get(path(id))).title)),
        ),
      ])
      assert.equal((await get(path(id))).title, title)
      previous = title
    }
  }
  for (const [name, fn] of Object.entries(cases)) {
    const us = []
    const n = mode === 'extended' ? 10 : 40
    for (let i = 0; i < n + 3; i++) {
      const start = performance.now()
      await fn()
      if (i >= 3) us.push(Math.round(1000 * (performance.now() - start)))
    }
    log({ name, us })
  }
}
