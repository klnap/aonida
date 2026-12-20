import assert from 'node:assert/strict'

// Each run starts in a separate clone. Setup and readback are outside the timed interval.
export async function writes({
  host,
  call,
  ids,
  create,
  article,
  graph,
  byID,
  version,
  product,
  a,
  log,
  sql,
}) {
  const values = new Map()
  async function time(name, work) {
    const start = performance.now()
    const result = await work()
    if (!values.has(name)) values.set(name, [])
    values.get(name).push(Math.round(1000 * (performance.now() - start)))
    return result
  }
  const prod = (id, data) => call('update', 'product', { id, data })
  const read = (id) =>
    byID('article', id, { locale: 'en', ...(a ? { stage: 'draft' } : { draft: true }) })
  const edit = async (id, data, scope = 'localized') => {
    const args = a ? { expectedVersion: await version(id), scope } : { draft: true }
    return () =>
      call('update', 'article', {
        id,
        data,
        ...(scope === 'localized' && { locale: 'en' }),
        ...args,
      })
  }
  for (let i = 0; i < 21; i++) {
    const item = await time('create', () => create('product', product(2000000 + i)))
    assert.equal(item.slug, product(2000000 + i).slug)
    await time('update', () => prod(item.id, { title: 'Changed' }))
    assert.equal((await byID('product', item.id)).title, 'Changed')
    await time('multi', () => prod(item.id, { title: 'Updated', description: 'Replaced' }))
    assert.equal((await byID('product', item.id)).description, 'Replaced')
    await time('delete', () => call('delete', 'product', { id: item.id }))
    const remaining = await call('find', 'product', {
      where: { slug: { [a ? 'eq' : 'equals']: item.slug } }, ...(a && { pagination: { total: true } }),
    })
    assert.equal(a ? remaining.pagination.total.items : remaining.totalDocs, 0)
    const { id } = await time('draft', () =>
      create('article', graph(i), { locale: 'en', ...(!a && { draft: true }) }),
    )
    await time('save', await edit(id, { title: 'Saved' }))
    assert.equal((await read(id)).title, 'Saved')
    await time('structured', await edit(id, { layout: article(i + 1).layout }))
    assert.equal((await read(id)).layout[0].title, 'Headline ' + (i + 1))
    await time('relations', await edit(id, { categories: ids.categories.toReversed() }, 'shared'))
    assert.deepEqual((await read(id)).categories, ids.categories.toReversed())
    const rev = a ? await version(id) : undefined
    await time('publish', () =>
      a
        ? call('publish', 'article', {
            id,
            locale: 'en',
            expectedVersion: rev,
            includeShared: true,
          })
        : call('update', 'article', {
            id,
            locale: 'en',
            draft: false,
            data: { _status: 'published' },
          }),
    )
    assert.equal(
      (
        await byID('article', id, {
          locale: 'en',
          ...(a ? { stage: 'published' } : { draft: false }),
        })
      ).title,
      'Saved',
    )
    if (a) {
      const published = await version(id)
      const revisions = await call('findRevisions', 'article', {
        id,
        locale: 'en',
        scope: 'locale',
      })
      const original = revisions.results.find((r) => r.operation === 'publish')
      assert(original)
      await time('unpublish', () =>
        call('unpublish', 'article', { id, locale: 'en', expectedVersion: published }),
      )
      assert.equal(await byID('article', id, { locale: 'en', stage: 'published' }), null)
      await (
        await edit(id, { title: 'Later' })
      )()
      const current = await version(id)
      await time('restore', () =>
        call('restoreRevision', 'article', {
          id,
          locale: 'en',
          revisionId: original.id,
          expectedVersion: current,
        }),
      )
      assert.equal((await read(id)).title, 'Saved')
    } else {
      await time('unpublish', () =>
        call('update', 'article', { id, locale: 'en', data: { _status: 'draft' } }),
      )
      assert.equal((await read(id))._status, 'draft')
    }
  }
  const group = []
  for (let i = 0; i < 10; i++) group.push((await create('product', product(3000000 + i))).id)
  for (const kind of ['independent', 'mixed', 'contended']) {
    const conflicts = []
    for (let i = 0; i < 21; i++) {
      const titles = group.map((_, j) => kind + i + '-' + j)
      const results = await time(kind, () =>
        Promise.allSettled(
          group.map((id, j) =>
            kind === 'mixed' && j > 0
              ? byID('product', ids.first).then((row) => assert.equal(row.title, 'Product 1'))
              : prod(kind === 'contended' ? group[0] : id, { title: titles[j] }),
          ),
        ),
      )
      const completed = []
      for (const [j, result] of results.entries()) {
        if (result.status === 'rejected') {
          if (result.reason.code !== 'REFERENCE_BUSY' || kind !== 'contended') throw result.reason
        } else completed.push(titles[j])
      }
      conflicts.push(10 - completed.length)
      if (kind === 'independent')
        for (const [j, id] of group.entries())
          assert.equal((await byID('product', id)).title, titles[j])
      else assert(completed.includes((await byID('product', group[0])).title))
    }
    log({ name: kind + 'Conflicts', conflicts })
  }
  for (const [name, [cold, ...us]] of values) log({ name, cold, us })
}
