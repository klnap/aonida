import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { mediaUsageKey } from 'aonida/dashboard/api/media-state.js'
import { MediaReferences } from './media-inspector.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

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
