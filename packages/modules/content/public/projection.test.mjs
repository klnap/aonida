import { expect, test } from 'vite-plus/test'
import { formatContentLink } from '../rich-text/url.js'
import { createPublicProjection } from './projection.js'
import { CONTENT_QUERY_LIMITS } from './types.js'

const news = { id: 'news', contentPublic: true }
const schema = {
  models: [
    news,
    { id: 'internal', contentPublic: false },
    { id: 'assets', contentPublic: true, upload: {} },
  ],
}
const id = 'doc_01ar8z5nr9rdqag8m75zcdr001'
const posterId = 'doc_01ar8z5nr9rdqag8m75zcdr002'
const href = formatContentLink('news', id)
const query = {
  model: news,
  locale: 'en',
  draft: false,
  projection: {
    fields: [
      { name: 'destination', field: { type: 'link' } },
      { name: 'body', field: { type: 'richText', richTextFeatures: ['notes'] }, toc: true },
      {
        name: 'grid',
        field: {
          type: 'table',
          columns: [{ name: 'source', type: 'link', label: 'Source', internal: true }],
        },
      },
      {
        name: 'hero',
        field: { type: 'assetUsage', relationTo: 'assets' },
        media: ['url', 'poster', 'alt'],
      },
    ],
  },
}
const doc = (...content) => ({ type: 'doc', content })
const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) })

test('links share visibility reads within one locale and stage only, including rich text and table links', async () => {
  const reads = []
  const projection = createPublicProjection(
    schema,
    {
      async visible(model, ids, locale, draft) {
        reads.push([model.id, ids, locale, draft])
        return new Set(locale === 'en' && draft ? ids : [])
      },
    },
    undefined,
    [],
  )
  const value = {
    destination: href,
    body: doc(
      text('Read', [
        { type: 'link', attrs: { href, secret: true } },
        { type: 'link', attrs: { href: 'javascript:alert(1)' } },
      ]),
    ),
    grid: {
      columns: [{ id: 'mirror', type: 'link' }],
      rows: [
        { cells: { source: href, mirror: formatContentLink('internal', id) } },
        { cells: { source: formatContentLink('assets', id), mirror: 'https://example.org/' } },
      ],
    },
  }
  const views = [query, { ...query, draft: true }, { ...query, draft: true, locale: 'pl' }]
  for (const view of views) await projection.collect(view, value)
  await projection.load(() => {})
  expect(reads).toEqual([
    ['news', [id], 'en', false],
    ['news', [id], 'en', true],
    ['news', [id], 'pl', true],
  ])
  for (const view of views) {
    const visible = view === views[1] ? href : null
    const result = await projection.render(view, value)
    expect(result.destination).toBe(visible)
    expect(result.body.content[0].marks).toEqual(visible ? [{ type: 'link', attrs: { href } }] : [])
    expect(result.grid.columns[0]).not.toHaveProperty('internal')
    expect(result.grid.rows).toEqual([
      { cells: { source: visible, mirror: null } },
      { cells: { source: null, mirror: 'https://example.org/' } },
    ])
  }
  expect(value.grid.rows[0].cells.source).toBe(href)
})

test('only declared scalar extensions survive, hidden headings stay out of navigation and cells retain shape', async () => {
  const projection = createPublicProjection(schema, {}, undefined, [
    {
      name: 'notes',
      publicContent: { nodes: { note: ['tone', 'metadata'] }, marks: { tag: ['label'] } },
    },
  ])
  const hidden = { type: 'internal', content: [{ type: 'heading', content: [text('Secret')] }] }
  const body = doc(
    hidden,
    { type: 'heading', attrs: { level: 2, anchor: 'start' }, content: [text('Start')] },
    {
      type: 'note',
      attrs: { tone: 'warning', metadata: { private: true }, secret: true },
      content: [
        text('Notice', [
          { type: 'tag', attrs: { label: 'Beta', private: true } },
          { type: 'private' },
        ]),
      ],
    },
    { type: 'blockquote', content: [hidden] },
    { type: 'tableCell', attrs: { rowspan: 101, colspan: 2 }, content: [hidden] },
  )
  const result = await projection.render(query, { body })
  expect(result.body.toc).toEqual([{ id: 'start', level: 2, text: 'Start' }])
  expect(result.body.content).toEqual([
    body.content[1],
    {
      type: 'note',
      attrs: { tone: 'warning' },
      content: [text('Notice', [{ type: 'tag', attrs: { label: 'Beta' } }])],
    },
    { type: 'tableCell', attrs: { colspan: 2 }, content: [{ type: 'paragraph' }] },
  ])
})

test.each(['missing', 'unsafe', 'public'])(
  'video delivery filters a %s poster across rich text and a selected field',
  async (mode) => {
    const reads = [],
      resolutions = []
    const projection = createPublicProjection(
      schema,
      {
        async assets(model, ids) {
          reads.push([model.id, ids])
          return ids
            .filter((key) => key === id || mode !== 'missing')
            .map((key) => ({ id: key, width: 640, height: 360, storageKey: 'private' }))
        },
      },
      {
        publicMediaUrl(ref) {
          resolutions.push(ref.id)
          return ref.id === id
            ? 'https://cdn.test/video'
            : mode === 'unsafe'
              ? 'https://cdn.test/cover?token=private'
              : 'https://cdn.test/cover?w=640'
        },
      },
      [],
    )
    const hero = {
      model: 'assets',
      assetId: id,
      alt: 'Demo',
      poster: { model: 'assets', assetId: posterId },
    }
    const value = { hero, body: doc({ type: 'mediaVideo', attrs: { usage: hero } }) }
    await projection.collect(query, value)
    await projection.load(() => {})
    const result = await projection.render(query, value)
    const poster =
      mode === 'public'
        ? {
            id: posterId,
            width: 640,
            height: 360,
            url: 'https://cdn.test/cover?w=640',
            framing: null,
          }
        : null
    expect(result.hero).toEqual({ alt: 'Demo', url: 'https://cdn.test/video', poster })
    const attrs = result.body.content[0].attrs
    expect(attrs.asset.poster).toEqual(poster)
    expect(attrs.usage.poster).toEqual(poster ? hero.poster : undefined)
    expect(attrs.asset).not.toHaveProperty('storageKey')
    expect(reads).toEqual([['assets', [id, posterId]]])
    expect(resolutions).toEqual(mode === 'missing' ? [id] : [id, posterId])
  },
)

test('projection rejects truncated inputs, excessive depth and cumulative relation expansion', async () => {
  const projection = createPublicProjection(schema, {}, undefined, [])
  const limited = { code: 'QUERY_LIMIT' }
  let body = text('end')
  for (let i = 0; i < 64; i++) body = { type: 'blockquote', content: [body] }
  await expect(projection.collect(query, { body })).resolves.toBeUndefined()
  await expect(projection.collect(query, { body: doc(body) })).rejects.toMatchObject(limited)
  await expect(projection.collect(query, { body: { $contentLimit: true } })).rejects.toMatchObject(
    limited,
  )
  const related = {
    ...query,
    projection: {
      fields: [{ name: 'related', mode: 'relation', projection: { fields: [{ name: 'name' }] } }],
    },
  }
  await expect(
    projection.collect(related, { related: { $contentLimit: true } }),
  ).rejects.toMatchObject(limited)
  await projection.collect(related, {
    related: Array(CONTENT_QUERY_LIMITS.relationExpansions).fill({ name: 'one' }),
  })
  await expect(projection.collect(related, { related: { name: 'extra' } })).rejects.toMatchObject(
    limited,
  )
})
