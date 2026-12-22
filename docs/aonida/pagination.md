# Pagination

## Use cases and example usage

Generate the [Content schema](interfaces.md) for your application. These examples assume public collections with the named fields and search grants. Replace the URL and identifiers with your own.

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const aonida = createClient<ContentSchema>({ url: 'https://cms.example.org' })
const first = await aonida.find({ model: 'article' })
```

Omit `pagination` or pass `true` for page 1 with the configured limit and no count. Configure the application with `Config({ pagination: { defaultLimit: 20, maxLimit: 100, maxUnpaginatedItems: 1000 } })`. Each setting is optional. Public requests and specific operations can have stricter limits. Set `contentAPI.cursorSecret` to at least 32 bytes of server-only entropy shared by application replicas before enabling cursors. Rotating it invalidates issued cursors.

### Traditional server-side pagination

```ts
const { results, pagination } = await aonida.find({
  model: 'article', pagination: { page: 2, limit: 20, total: true },
})
const { from, to } = pagination.range
const { items, pages } = pagination.total
```

Empty pages preserve the requested number and report a zero range. An empty collection has zero pages. For Previous and Next without COUNT, omit `total` and use `first.pagination.nav.pages.prev` and `first.pagination.nav.pages.next`. A missing direction is null. Reset the page when changing filters or ordering.

### Next.js Server Component

The reference application type-checks this component in `apps/web/src/cms/article-page.tsx`. Its server-only `cms()` creates the SDK client with the generated schema and bounded fetch.

```tsx
import { cms } from './client'

export async function ArticlePage({ page = 1 }: { page?: number }) {
  const aonida = cms()
  const { results, pagination } = await aonida.find({
    model: 'articles',
    select: { id: true, title: true },
    pagination: { page, limit: 20, total: true },
  })
  return <section>
    <p>{pagination.range.from}–{pagination.range.to} / {pagination.total.items}</p>
    <ul>{results.map(article => <li key={article.id}>{article.title}</li>)}</ul>
  </section>
}
```

### Infinite scrolling and Load More

Call the same function from an intersection observer or a Load More button. Allow one request at a time and retain only the visible batches. Requesting the exact total on the first batch is optional.

```ts
async function load(after?: string) {
  return aonida.find({
    model: 'article',
    pagination: { mode: 'cursor', limit: 20, total: !after, ...(after ? { after } : {}) },
  })
}
const batch = await load()
const next = batch.pagination.nav.cursors.next
if (next) await load(next)
```

Cursor totals contain only `items`. For reverse navigation send `before` with `nav.cursors.prev`. Keep the model, filters, order, stage, locale and authorization context stable. Start again when any changes. Treat tokens as opaque. You can change limit, count preference and representation-only selection.

### Global and grouped search

```ts
const hits = await aonida.search({
  query: 'christmas', model: ['article', 'product'],
  pagination: { limit: 20, total: true },
})
for (const { model, data } of hits.results) console.log(model, data.id)

const groups = await aonida.search({
  query: 'christmas', groupBy: 'model',
  model: {
    product: { select: { name: true }, pagination: { mode: 'cursor', limit: 12, total: true } },
    article: { select: { title: true }, pagination: { page: 2, limit: 3, total: true } },
    category: { pagination: false },
  },
})
const after = groups.pagination.product.nav.cursors.next
if (after) await aonida.search({
  query: 'christmas', groupBy: 'model',
  model: { product: { select: { name: true }, pagination: { mode: 'cursor', after, limit: 12 } } },
})
```

Global results share one relevance order. Use grouped search for independent sorting and navigation. Each group's documents are available directly under `groups.results`. The public planner limits model branches, combined page sizes and projection work. Queries without pagination still consume the applicable resource budget.

### Disabled pagination

```ts
const categories = await aonida.find({ model: 'category', pagination: false })
```

The response has `pagination: false`. An oversized result fails with `UNPAGINATED_RESULT_LIMIT_EXCEEDED`. Switch to iteration for large sets.

### Automatic iteration, batch processing and resume

```ts
const controller = new AbortController()
for await (const article of aonida.paginate({
  model: 'article', pagination: { mode: 'cursor', limit: 100 },
}, { signal: controller.signal, maxItems: 500 })) {
  await processArticle(article)
}

const saved = await readCheckpoint()
for await (const page of aonida.paginate({
  model: 'article',
  pagination: { mode: 'cursor', limit: 100, ...(saved ? { after: saved } : {}) },
}, { maxPages: 10 }).pages()) {
  await processBatch(page.results)
  await saveCheckpoint(page.pagination.nav.cursors.next)
}
```

Record completion separately when the next token is null. Persist a checkpoint only after durable processing. Make retries idempotent. Breaking out of either loop stops further requests. Each request gets a fresh authorized view. For mutation-safe processing, traverse in stable identifier order, keep the same filter and remove only processed rows from that filter. Changing a sort key or inserting new matches can change subsequent pages. Separate requests do not share an immutable snapshot.

### Local API and migration

Import `api` from `aonida`. Pass trusted actor options separately, for example `api.find({ model: 'article', pagination: { limit: 20 } }, { actor })`. Use `api.findById`, `api.findOne`, `api.count`, `api.search` and `api.paginate` in the same execution context. Local global discovery returns authorized editorial summaries. Public queries use Content grants and the published representation when available.

Move top-level page and limit into `pagination`. Replace list-level `docs` or `items` with `results` and `pageInfo` with `pagination`. Request `total: true` explicitly before reading `total.items` or numbered `total.pages`. Use `nav.has.prev` and `nav.has.next` instead of inferring availability from batch length. Restart old cursors after upgrading. Single-resource reads, named composite responses and domain-specific reports such as media usage retain their own shapes.

### Management and Dashboard migration

For Management GET requests, encode the pagination value as JSON in the single `pagination` query parameter. Keep filters and sort outside it. The Management envelope retains `contractVersion`. For example, a user table can request an exact total for the second page.

```ts
const params = new URLSearchParams({
  pagination: JSON.stringify({ page: 2, limit: 20, total: true }),
})
const response = await fetch('/api/admin/management/v1/access/users?' + params, { signal })
if (!response.ok) throw new Error('User lookup failed')
const { results, pagination } = await response.json()
```

The same migration applies to teams, invitations, redirect rules, releases and scheduled publications. The Native Tags list command takes `{ action: 'list', pagination: { limit: 20 } }`. Read its `results` and `pagination`. Tag edits and assignment commands keep their mutation or assignment payloads. Revision history and other operations that include a named listing keep the surrounding operation data.

The Dashboard uses numbered collection and library pages. Search and pickers use server cursors where configured. A cursor belongs to the authorized query that created it. After changing the actor, filters, model selection, stage, locale or ordering, begin again without a cursor. Changing only the page size, total preference or representation does not require restarting.
