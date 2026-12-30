import { expect, test } from 'vite-plus/test'
import { createClient, localizedStaticPaths, StaticPathCollisionError } from '../src/index.js'

const shape = {
  fields: [{
    name: 'slug', type: 'text', dataType: 'string', localized: true,
    required: false, nullable: true, filterable: false, filter: [], sort: true,
  }],
  search: false, searchFields: [], publishing: true,
  lifecycle: { drafts: false, revisions: false }, localization: 'document',
} as const

test('uses typed published SDK pagination and returns stable routes across localized pages', async () => {
  const schema = {
    cursor: true, locales: ['en', 'fr'],
    models: [{ ...shape, id: 'article', single: false }],
  } as const
  const requests: unknown[] = []
  const client = createClient<typeof schema>({
    url: 'https://content.example.test',
    fetch: async (_url, init) => {
      if (typeof init?.body !== 'string') throw new TypeError('Expected JSON request body.')
      const request = JSON.parse(init.body) as { locale: string; pagination: { after?: string } }
      requests.push(request)
      const first = request.pagination.after === undefined
      const slug = request.locale === 'en'
        ? first ? 'zebra' : 'alpha'
        : first ? 'bonjour' : 'article'
      const next = first ? request.locale + '-next' : null
      return Response.json({
        results: [{ id: request.locale + '-' + slug, slug }],
        pagination: {
          mode: 'cursor', limit: 1,
          nav: {
            has: { prev: !first, next: next !== null },
            cursors: { prev: first ? null : request.pagination.after!, next },
          },
        },
      })
    },
  })

  // Keep the SDK's public sort type aligned with the server's null ordering forms.
  const typedSorts = () => {
    client.find({ model: 'article', sort: 'slug:nulls-first' })
    client.find({ model: 'article', sort: 'slug:nulls-last' })
    client.find({ model: 'article', sort: '-slug:nulls-first' })
    client.find({ model: 'article', sort: '-slug:nulls-last' })
    // @ts-expect-error null ordering only accepts first or last
    client.find({ model: 'article', sort: 'slug:nulls-middle' })
    // @ts-expect-error unknown and non-sortable fields are excluded
    client.find({ model: 'article', sort: 'missing:nulls-first' })
  }
  void typedSorts

  const paths = await localizedStaticPaths({
    model: 'article',
    locales: ['fr', 'en'],
    read: locale => client.paginate({
      model: 'article', locale, draft: false, select: { id: true, slug: true },
      sort: 'slug', pagination: { mode: 'cursor', limit: 1 },
    }),
    slug: record => record.slug,
  })

  expect(paths).toEqual([
    { params: { locale: 'en', slug: 'alpha' }, props: { id: 'en-alpha', locale: 'en', slug: 'alpha' } },
    { params: { locale: 'en', slug: 'zebra' }, props: { id: 'en-zebra', locale: 'en', slug: 'zebra' } },
    { params: { locale: 'fr', slug: 'article' }, props: { id: 'fr-article', locale: 'fr', slug: 'article' } },
    { params: { locale: 'fr', slug: 'bonjour' }, props: { id: 'fr-bonjour', locale: 'fr', slug: 'bonjour' } },
  ])
  expect(requests).toHaveLength(4)
  expect(requests.every(request => (request as { draft?: boolean }).draft === false)).toBe(true)
})

test('rejects localized route collisions with model, locale, path, and both record IDs', async () => {
  async function* read() {
    yield { id: 'one', slug: 'same' }
    yield { id: 'two', slug: 'same' }
  }
  await expect(localizedStaticPaths({
    model: 'article', locales: ['en'], read: () => read(), slug: record => record.slug,
  })).rejects.toMatchObject({
    name: 'StaticPathCollisionError',
    model: 'article',
    locale: 'en',
    slug: 'same',
    recordIds: ['one', 'two'],
    message: expect.stringContaining('/en/same'),
  })
  expect(StaticPathCollisionError).toBeTypeOf('function')
})

test('allows the same slug in different locales and skips records without a public slug', async () => {
  async function* read(locale: string) {
    yield { id: locale + '-missing', slug: null }
    yield { id: locale + '-same', slug: 'same' }
  }
  await expect(localizedStaticPaths({
    model: 'article', locales: ['fr', 'en'], read: locale => read(locale), slug: record => record.slug,
  })).resolves.toEqual([
    { params: { locale: 'en', slug: 'same' }, props: { id: 'en-same', locale: 'en', slug: 'same' } },
    { params: { locale: 'fr', slug: 'same' }, props: { id: 'fr-same', locale: 'fr', slug: 'same' } },
  ])
})

test.each(['', '.', '..', 'a/b', 'a\\b', '%2fhidden', '%2e%2e', 'bad%'])(
  'rejects unsafe slug route segment %s',
  async slug => {
    async function* read() { yield { id: 'one', slug } }
    await expect(localizedStaticPaths({
      model: 'article', locales: ['en'], read: () => read(), slug: record => record.slug,
    })).rejects.toThrow('Invalid slug route segment')
  },
)

test('rejects unsafe locales, duplicate locales, and invalid record identities', async () => {
  async function* read() { yield { id: 'one\nforged', slug: 'valid' } }
  await expect(localizedStaticPaths({
    model: 'article', locales: ['en/../secret'], read: () => read(), slug: record => record.slug,
  })).rejects.toThrow('Invalid locale route segment')
  await expect(localizedStaticPaths({
    model: 'article', locales: ['en', 'en'], read: () => read(), slug: record => record.slug,
  })).rejects.toThrow('Static path locales must be unique')
  await expect(localizedStaticPaths({
    model: 'article', locales: ['en'], read: () => read(), slug: record => record.slug,
  })).rejects.toThrow('Invalid record identity')
})
