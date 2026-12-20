import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { once } from 'node:events'

export async function run({
  host,
  ids,
  byID,
  product,
  a,
  call,
  sql,
  init,
  size,
  mode,
  log,
  slug,
  article,
}) {
  const started = performance.now()
  const at = (n) => byID('product', n)
  const check = (obj, n) => {
    const expected = product(n)
    for (const key in expected) assert.equal(obj[key] ?? null, expected[key], key)
  }
  check(await at(ids.first), 1)
  log({
    name: 'startup',
    init,
    first: performance.now() - started,
    uptime: process.uptime(),
    rss: process.memoryUsage().rss,
  })
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/empty') return res.end('{"ok":true}')
      const response = await host.handle(new Request('http://127.0.0.1' + req.url))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      res.writeHead(500).end()
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const get = async (path) => {
    const res = await fetch(origin + path, { signal: AbortSignal.timeout(30000) })
    const body = await res.text()
    if (mode === 'pressure' && res.status === 503)
      throw Object.assign(new Error('Unavailable'), { code: 'HTTP_503' })
    assert(res.ok, res.status + ' ' + body.slice(0, 200))
    return { data: JSON.parse(body), bytes: Buffer.byteLength(body) }
  }
  const route = (query) => host.path + '?query=' + encodeURIComponent(JSON.stringify(query))
  const one = a
    ? route({ operation: 'findById', model: 'product', id: ids.first })
    : '/api/product/' + ids.first + '?depth=0'
  const beforeHTTP = performance.now()
  const first = await get(one)
  check(first.data, 1)
  if (mode === 'arrivals') {
    log({ name: 'firstHTTP', ms: performance.now() - beforeHTTP, uptime: process.uptime() })
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    try {
      for (const [name, path, rate] of [
        ['control', '/empty', 1000],
        ['light', one, 100],
        ['moderate', one, 500],
        ['heavy', one, 1000],
        ['recovery', one, 100],
      ]) {
        const cpu = process.cpuUsage()
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ['arrivals.mjs', origin + path, String(rate)],
          { env: { NODE_ENV: 'production' } },
        )
        const usage = process.cpuUsage(cpu)
        const result = JSON.parse(stdout)
        log({
          name,
          ...result,
          cpuMs: (usage.user + usage.system) / 1000,
          rss: process.memoryUsage().rss,
        })
        if (name === 'recovery') assert.equal(result.n, result.ok)
      }
    } finally {
      server.close()
      server.closeAllConnections()
    }
    return
  }
  const graph = async (locale, depth) => {
    const index = 2
    const id = ids.articles[index]
    const path = a
      ? route({
          operation: 'findById',
          model: 'article',
          id,
          locale,
          select: {
            title: true,
            story: true,
            ...(depth && {
              author: { title: true, ...(depth > 1 && { portrait: { title: true } }) },
              categories: { title: true },
            }),
          },
        })
      : '/api/article/' + id + '?locale=' + locale + '&depth=' + depth
    const { data, bytes } = await get(path)
    const expected = article(index, locale)
    for (const k of ['title', 'story']) assert.deepEqual(data[k], expected[k])
    if (depth) {
      assert.equal(data.author.title, 'Ada')
      assert.deepEqual(
        data.categories.map((x) => x.title),
        ['Travel', 'Books', 'Food'],
      )
      if (depth > 1) assert.equal(data.author.portrait.title, 'Portrait')
    }
    return bytes
  }
  const list = async (http, page = 1, rare = false, select = false) => {
    const where = rare ? { segment: { [a && !http ? 'eq' : 'equals']: 'rare' } } : {}
    const fields = select ? { select: { slug: true, title: true } } : {}
    let rows, total, bytes
    if (http) {
      const path = a
        ? route({
            operation: 'find',
            model: 'product',
            sort: 'slug',
            ...(rare && { where }),
            ...fields,
            pagination: { mode: 'page', page, limit: 10, total: true },
          })
        : '/api/product?sort=slug&depth=0&limit=10&page=' +
          page +
          (rare ? '&where[segment][equals]=rare' : '') +
          (select ? '&select[slug]=true&select[title]=true' : '')
      const result = await get(path)
      rows = a ? result.data.results : result.data.docs
      total = a ? result.data.pagination.total.items : result.data.totalDocs
      bytes = result.bytes
    } else {
      const result = await call('find', 'product', {
        where,
        ...fields,
        sort: a ? ['slug'] : 'slug',
        ...(a ? { pagination: { page, limit: 10, total: true } } : { page, limit: 10 }),
      })
      rows = a ? result.results : result.docs
      total = a ? result.pagination.total.items : result.totalDocs
    }
    assert.equal(total, rare ? Math.floor(size / 17) : size)
    assert.equal(rows.length, 10)
    rows.forEach((row, i) => {
      const n = (10 * (page - 1) + i + 1) * (rare ? 17 : 1)
      if (!select) check(row, n)
      else {
        assert.equal(row.slug, slug(n))
        assert.equal(row.title, product(n).title)
        assert(!('description' in row))
      }
    })
    return bytes
  }
  const deep = size / 10
  const filter = { slug: { [a ? 'eq' : 'equals']: slug(size - 1) } }
  const cases = {
    sqlID: async () =>
      check((await sql.query('select * from product where id=$1', [ids.first])).rows[0], 1),
    sqlDeep: async () => {
      const r = await sql.query('select slug from product order by slug offset $1 limit 10', [
        size - 10,
      ])
      assert.equal(r.rows[9].slug, slug(size))
    },
    sqlRare: async () => {
      const r = await sql.query(
        "select slug,title,count(*) over() as total from product where segment='rare' order by slug limit 10",
      )
      assert.equal(+r.rows[0].total, Math.floor(size / 17))
    },
    id: async () => check(await at(ids.first), 1),
    unique: async () => {
      const result = await call('find', 'product', {
        where: filter, ...(a ? { pagination: { limit: 1, total: true } } : { limit: 1 }),
      })
      check((a ? result.results : result.docs)[0], size - 1)
    },
    findOne: async () =>
      check(
        a
          ? await call('findOne', 'product', { where: filter })
          : (await call('find', 'product', { where: filter, limit: 1 })).docs[0],
        size - 1,
      ),
    count: async () => {
      const n = await call('count', 'product', {})
      assert.equal(a ? n : n.totalDocs, size)
    },
    list: () => list(false),
    selected: () => list(false, 1, false, true),
    rare: () => list(false, 1, true),
    deep: () => list(false, deep),
    draft: async () =>
      assert.equal(
        (
          await byID(
            'article',
            ids.articles[10],
            a ? { stage: 'draft', locale: 'en' } : { draft: true, locale: 'en' },
          )
        ).title,
        'en story 10',
      ),
    published: async () =>
      assert.equal(
        (
          await byID(
            'article',
            ids.articles[2],
            a ? { stage: 'published', locale: 'pl' } : { draft: false, locale: 'pl' },
          )
        ).title,
        'pl story 2',
      ),
    httpID: async () => {
      const r = await get(one)
      check(r.data, 1)
      return r.bytes
    },
    httpList: () => list(true),
    httpSelected: () => list(true, 1, false, true),
    httpRare: () => list(true, 1, true),
    httpDeep: () => list(true, deep),
    localized: () => graph('pl', 0),
    expanded: () => graph('en', 1),
    nested: () => graph('en', 2),
    page: async () =>
      (await Promise.all([graph('en', 2), list(true, 1, false, true)])).reduce((x, y) => x + y),
    empty: async () => {
      const r = await get('/empty')
      assert(r.data.ok)
      return r.bytes
    },
  }
  if (a) {
    cases.echo = async () =>
      assert.equal(await host.app.api.execute('probe.echo', 42, host.options), 42)
    cases.composite = async () => {
      const r = await get(
        route({
          queries: {
            story: {
              operation: 'findById',
              model: 'article',
              id: ids.articles[2],
              locale: 'en',
              select: {
                title: true,
                story: true,
                author: { title: true, portrait: { title: true } },
                categories: { title: true },
              },
            },
            products: {
              operation: 'find',
              model: 'product',
              sort: 'slug',
              select: { slug: true, title: true },
              pagination: { mode: 'page', page: 1, limit: 10, total: true },
            },
          },
        }),
      )
      assert.equal(r.data.story.title, 'en story 2')
      assert.equal(r.data.products.results[9].slug, slug(10))
      return r.bytes
    }
  }
  async function measure(name, fn, n = 40, c = 1) {
    const pre = performance.now()
    for (let i = 0; i < 5; i++) await fn(i)
    const begin = performance.now(),
      cpu = process.cpuUsage()
    const samples = []
    let bytes = 0,
      issued = 0
    const errors = {}
    async function worker() {
      while (issued < n) {
        const i = issued++
        const start = performance.now()
        try {
          const value = await fn(i)
          samples.push(Math.round((performance.now() - start) * 1000))
          if (typeof value === 'number') bytes += value
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e
          const key = e.code || e.name
          errors[key] = (errors[key] ?? 0) + 1
        }
      }
    }
    await Promise.all(Array.from({ length: c }, worker))
    const elapsed = performance.now() - begin
    const usage = process.cpuUsage(cpu)
    const ordered = samples.toSorted((x, y) => x - y)
    const p = (q) => ordered[Math.ceil(q * ordered.length) - 1] / 1000
    log({
      name,
      c,
      n,
      warmMs: begin - pre,
      elapsed,
      ok: samples.length,
      errors,
      bytes,
      cpuMs: (usage.user + usage.system) / 1000,
      rss: process.memoryUsage().rss,
      p50: p(0.5),
      p95: p(0.95),
      rps: (samples.length * 1000) / elapsed,
      us: samples,
    })
    if (mode !== 'pressure' || name === 'recovered') assert.equal(samples.length, n)
  }
  async function diagnose(name, fn) {
    await fn()
    await sql.query('select pg_stat_statements_reset()')
    await fn()
    const { rows } =
      await sql.query(`select calls::int,rows::int,total_exec_time as ms,shared_blks_hit as hits,shared_blks_read as reads,temp_blks_written as temp,left(query,200) as stmt
      from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not like '%pg_stat_statements%' order by calls desc`)
    log({ name, rows })
  }
  try {
    for (const [name, fn] of Object.entries(cases)) {
      if (mode === 'check') console.log('checking', name)
      await fn()
      if (mode === 'diagnose') await diagnose(name, fn)
      if (mode === 'run') await measure(name, fn)
    }
    if (mode === 'pressure') {
      for (const c of [1, 5, 10, 25, 50, 100]) {
        await measure('empty', cases.empty, 300, c)
        await measure('httpID', cases.httpID, Math.max(150, c * 4), c)
        await measure('list', cases.list, Math.max(120, c * 3), c)
      }
      await measure('recovered', cases.httpID, 100)
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
