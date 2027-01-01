// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vite-plus/test'
import { mediaRetirementKey, mediaUsageKey } from 'aonida/dashboard/api/media-state.js'
import { MediaReferences } from './media-inspector.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  Link: ({ children, 'aria-label': label, hash, search }: React.ComponentProps<'a'> & {
    hash: string; search: Record<string, string>
  }) => <a href={`/?${new URLSearchParams(search)}#${hash}`} aria-label={label}>{children}</a>,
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
    const links = new DOMParser().parseFromString(html, 'text/html').links
    expect(links).toHaveLength(docs.length)
    for (const [index, { locale, path, scope }] of docs.entries()) {
      expect(html).toContain(`aria-label="Story · Article · ${locale.toUpperCase()} · media.scopes.${scope} · ${path}">Story</a>`)
      const url = new URL(links[index]!.href)
      expect(url.searchParams.get('locale')).toBe(locale)
      expect(url.searchParams.get('stage')).toBe(scope === 'working' ? 'draft' : 'published')
      const hash = new URLSearchParams(url.hash.slice(1))
      expect(hash.get('field')).toBe(JSON.stringify([locale, 'gallery', index % 2 ? '@b' : '@a', 'image']))
      expect(hash.get('media')).toBe(JSON.stringify(['image', 'hero', 'asset']))
    }
  } finally { cache.clear() }
})

test('Back from a document restores each nested asset’s usage page and authorized occurrence', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const asset = { model: 'image', id: 'hero' }
  const docs = ['a', 'b'].map(id => ({
    occurrenceId: id, model: 'article', id: 'item', title: 'Story',
    path: `body{${id}}`, locale: 'en', scope: 'working', poster: false,
  }))
  const nested = { model: 'video', id: 'clip' }
  const bootstrap = { models: [{ id: 'article', fields: [{ name: 'body', type: 'richText' }] },
    { id: 'video', upload: true, fields: [{ name: 'poster', type: 'assetUsage' }] }] }
  const assetQuery = [...mediaUsageKey, asset.model, asset.id]
  cache.setQueryData([...assetQuery, 1], { ready: true, total: 12, docs: [] })
  cache.setQueryData([...assetQuery, 2], { ready: true, total: 12, docs: [docs[0],
    { ...docs[1], ...nested, occurrenceId: 'clip-poster', path: 'poster', title: 'Clip' }] })
  cache.setQueryData([...mediaUsageKey, nested.model, nested.id, 1], { ready: true, total: 2, docs })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const mount = (current = asset) => flushSync(() => root.render(<QueryClientProvider client={cache}>
    <MediaReferences asset={current as never} client={{} as never} bootstrap={bootstrap as never} />
  </QueryClientProvider>))
  const leave = () => {
    const link = host.querySelectorAll('a')[1]!
    link.addEventListener('click', event => event.preventDefault())
    link.click()
    flushSync(() => root.render(null))
  }
  const previous = history.state
  try {
    history.replaceState({ __TSR_key: 'asset-entry' }, '')
    mount()
    flushSync(() => host.querySelector<HTMLButtonElement>('button:not(:disabled)')!.click())
    await vi.waitFor(() => expect(host.querySelectorAll('a')).toHaveLength(2))
    leave()
    history.replaceState({ __TSR_key: 'clip-entry' }, '')
    mount(nested)
    leave()
    mount(nested)
    expect(document.activeElement?.getAttribute('aria-label')).toContain('body{b}')
    flushSync(() => root.render(null))
    history.replaceState({ __TSR_key: 'asset-entry' }, '')
    mount()
    expect(document.activeElement?.getAttribute('aria-label')).toContain('Clip ·')
    leave()
    cache.setQueryData([...assetQuery, 2], { ready: true, total: 11, docs: docs.slice(0, 1) })
    mount()
    expect(host.querySelectorAll('a')).toHaveLength(1)
    expect(document.activeElement).toBe(document.body)

    // The last occurrence on page two disappears while the inspector is open.
    cache.setQueryData([...assetQuery, 2], { ready: true, total: 1, docs: [] })
    cache.setQueryData([...assetQuery, 1], { ready: true, total: 1, docs: docs.slice(0, 1) })
    await vi.waitFor(() => expect(host.querySelectorAll('a')).toHaveLength(0))
    const previousPage = host.querySelector<HTMLButtonElement>('button:not(:disabled)')
    expect(previousPage?.textContent).toContain('media.previous')
    flushSync(() => previousPage!.click())
    await vi.waitFor(() => expect(host.querySelector('a')?.getAttribute('aria-label')).toContain('body{a}'))
    expect(document.activeElement).toBe(document.body)
  } finally {
    root.unmount()
    host.remove()
    history.replaceState(previous, '')
    cache.clear()
  }
})

test('a denied usage refresh hides cached occurrence details and totals', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  const asset = { model: 'image', id: 'hero' }
  const queryKey = [...mediaUsageKey, asset.model, asset.id, 1]
  cache.setQueryData([...mediaRetirementKey, asset.model, asset.id], {
    model: asset.model, id: asset.id, actor: { type: 'user', id: 'editor' }, scope: 'media.permanent-delete',
    expectedVersion: 1, expectedSourceVersion: 'a'.repeat(64), status: 'blocked',
    evidence: { referenceIndex: 'complete', assetVersion: 'verified', currentSource: 'verified', retainedSources: 'none' }, impactToken: 'b'.repeat(64),
  })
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

test('active release impact is announced accessibly without starting a mutation', () => {
  const cache = new QueryClient()
  const asset = { model: 'image', id: 'hero' }
  cache.setQueryData([...mediaUsageKey, asset.model, asset.id, 1], {
    ready: true, retirement: 'blocked', total: 1, documents: 1, working: 0, published: 0, historical: 1, pinned: 1, posters: 0, docs: [],
  })
  cache.setQueryData([...mediaRetirementKey, asset.model, asset.id], {
    model: asset.model, id: asset.id, actor: { type: 'user', id: 'editor' }, scope: 'media.permanent-delete',
    expectedVersion: 1, expectedSourceVersion: 'a'.repeat(64), status: 'blocked',
    evidence: { referenceIndex: 'complete', assetVersion: 'verified', currentSource: 'verified', retainedSources: 'none' }, impactToken: 'b'.repeat(64),
  })
  const mediaUsage = vi.fn()
  const deleteMedia = vi.fn()
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={cache}>
        <MediaReferences asset={asset as never} client={{ mediaUsage, deleteMedia, mediaRetirement: vi.fn() } as never}
          bootstrap={{ models: [] } as never} suspended={false} />
      </QueryClientProvider>,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('media.retirementActiveRelease')
    expect(mediaUsage).not.toHaveBeenCalled()
    expect(deleteMedia).not.toHaveBeenCalled()
  } finally { cache.clear() }
})

test('history review rechecks the exact scope and source without executing deletion', async () => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const asset = { model: 'image', id: 'hero' }
  const input = { ...asset, scope: 'media.permanent-delete', expectedVersion: 7,
    expectedSourceVersion: 'a'.repeat(64), impactToken: 'b'.repeat(64) } as const
  const review = { ...input, actor: { type: 'user', id: 'editor' }, status: 'history-only',
    evidence: { referenceIndex: 'complete', assetVersion: 'verified', currentSource: 'verified', retainedSources: 'none' },
  } satisfies import('@aonida/modules/browser').MediaRetirementReview
  cache.setQueryData([...mediaUsageKey, asset.model, asset.id, 1], {
    ready: true, total: 1, documents: 1, working: 0, published: 0, historical: 1, pinned: 0, posters: 0, docs: [],
  })
  cache.setQueryData([...mediaRetirementKey, asset.model, asset.id], review)
  const client = { confirmMediaRetirement: vi.fn(async () => ({ confirmed: true, current: review })), deleteAssets: vi.fn() }
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    flushSync(() => root.render(<QueryClientProvider client={cache}>
      <MediaReferences asset={asset as never} client={client as never} bootstrap={{ models: [] } as never} />
    </QueryClientProvider>))
    expect(host.textContent).toContain('media.retirementHistoricalUse')
    expect([...host.querySelectorAll('summary')].map(item => item.textContent)).toEqual([
      'media.retirementArchive', 'media.retirementReplace', 'media.retirementPermanent',
    ])
    expect(client.confirmMediaRetirement).not.toHaveBeenCalled()
    host.querySelector('details:last-of-type button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await vi.waitFor(() => expect(host.textContent).toContain('media.retirementUnchanged'))
    expect(client.confirmMediaRetirement).toHaveBeenCalledExactlyOnceWith({ ...input, confirm: true })
    expect(client.deleteAssets).not.toHaveBeenCalled()
  } finally { root.unmount(); cache.clear() }
})
