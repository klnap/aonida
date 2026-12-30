import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { mediaUsageKey } from 'aonida/dashboard/api/media-state.js'
import { MediaReferences } from './media-inspector.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  Link: ({ children, 'aria-label': label }: React.ComponentProps<'a'>) => <a href="/" aria-label={label}>{children}</a>,
}))

test('usage links distinguish repeated occurrences by authorized path, locale and stage', () => {
  const cache = new QueryClient()
  const asset = { model: 'image', id: 'hero' }
  const docs = ['en', 'pl'].flatMap(locale => ['a', 'b'].map(row => ({
    occurrenceId: `${locale}-${row}`, model: 'article', id: 'item', title: 'Story',
    path: `gallery[${row}].image`, locale, scope: 'working', poster: false,
  })))
  docs.push({ ...docs[0]!, occurrenceId: 'published-en-a', scope: 'published' })
  cache.setQueryData([...mediaUsageKey, asset.model, asset.id, 1], {
    ready: true, total: 5, documents: 1, working: 4, historical: 0, published: 1, posters: 0, docs,
  })
  const bootstrap = { models: [{ id: 'article', label: 'Article', fields: [
    { name: 'gallery', type: 'array', localized: true, fields: [{ name: 'image', type: 'assetUsage' }] },
  ] }] }
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={cache}>
        <MediaReferences asset={asset as never} client={{} as never} bootstrap={bootstrap as never} suspended={false} />
      </QueryClientProvider>,
    )
    for (const { locale, path, scope } of docs) {
      expect(html).toContain(`aria-label="Story · Article · ${locale.toUpperCase()} · media.scopes.${scope} · ${path}">Story</a>`)
    }
  } finally { cache.clear() }
})

test('a denied usage refresh hides cached occurrence details and totals', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  const asset = { model: 'image', id: 'hero' }
  const queryKey = [...mediaUsageKey, asset.model, asset.id, 1]
  const usage = {
    ready: true, total: 1, documents: 1, working: 1, historical: 0, published: 0, posters: 0,
    docs: [{ occurrenceId: 'ref', model: 'article', id: 'item', title: 'Private draft', path: 'cover', scope: 'working' }],
  }
  cache.setQueryData(queryKey, usage)
  const render = (suspended = false) => renderToStaticMarkup(
    <QueryClientProvider client={cache}>
      <MediaReferences asset={asset as never} client={{} as never} bootstrap={{ models: [] } as never} suspended={suspended} />
    </QueryClientProvider>,
  )
  try {
    expect(render()).toContain('Private draft')
    expect(render(true)).not.toContain('Private draft')
    await expect(cache.fetchQuery({ queryKey, queryFn: async () => { throw new Error('Forbidden') } })).rejects.toThrow('Forbidden')
    expect(cache.getQueryData(queryKey)).toEqual(usage)
    const html = render()
    expect(html).toContain('media.usageUnavailable')
    expect(html).not.toContain('Private draft')
    expect(html).not.toContain('media.documentCount')
    expect(html).not.toContain('cover')
  } finally { cache.clear() }
})
