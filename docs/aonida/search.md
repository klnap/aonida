# PostgreSQL search

See [encryption and data protection](encryption.md) for protected field, index, cache and migration rules.

Search uses the application database. No separate server, worker or shared result cache is required. Provision the projection before serving search requests.

## Use Cases

- **Find a product after a typo.** A shopper remembers a product name but misspells one word. If the single-word query has no stronger match, Aonida can suggest a close match from an eligible public product name. The shopper can open the published product without knowing the exact spelling.
- **Look up an internal reference.** An editor receives a support ticket that lists only a supplier code. Searching the collection by that code finds the matching document when the editor can read the indexed field. The code can stay outside public search.
- **Find a Polish destination without a Polish keyboard.** A visitor types `lodz` on a travel site. Aonida normalizes the query and searchable city names, so the visitor can find the Polish page for Łódź in the selected locale.
- **Jump between collections.** An editor remembers a campaign name but cannot recall whether it appeared in an article or an event. The Dashboard command palette searches eligible resources together, so the editor can open an authorized result without checking each collection separately.

## Choose fields

```ts
import { Model } from 'aonida'
import { text, richText } from 'aonida/fields'

export default Model({
  name: 'article',
  content: { public: true },
  search: { fields: { title: 'high', description: 'medium', body: 'low' } },
  dashboard: { search: { exclude: ['internalNotes'] } },
  schema: {
    title: text({ required: false, content: { public: true, search: true } }),
    description: text({ required: false, content: { public: true, search: true } }),
    body: richText({ required: false, content: { public: true, search: true } }),
    internalNotes: text({ required: false }),
  },
})
```

The same configuration works with `singleton: true` for global discovery. Single-document Content operations don't accept list search.

- Without model configuration, the public field selection uses eligible title and slug text fields and registered module contributions. Title selection prefers title, name or label, then the first eligible scalar. Use `search.titleField` to choose a different eligible title. The model and the complete path must be public and the leaf must grant Content search. Credentials may narrow these grants further.
- `search: { fields: ['title', 'description', 'body'] }` uses high weight for primary fields and medium elsewhere. A weighted map accepts high, medium, low or false. Declare at most 64 public paths. A module can contribute paths through `searchableFields`. Use dot paths such as `seo.summary`, `links.label` and `layout.hero.title`. Compilation validates the merged schema, including extensions, paths and weights.
- **Upgrade**. Previously `search: false` also removed a model from editorial discovery. It now disables public search only. Review existing exclusions before rebuilding. Set `dashboard: { search: false }` to disable administrative search, or exclude paths and entire subtrees. For uploads, exclude `@filename` to suppress administrative filename matching. Apply both policies to prevent storage of a value in the shared projection. Search exclusions do not control document reads.
- Administrative discovery includes tracked text, textarea, slug, email, URL, identifier, scalar select, rich text and supported nested group, array and block paths. Numeric and date-like scalars use normalized exact equality. Repeated leaves are combined within a path, so use native filters for individual repeated numbers or range comparisons. A registered reference-free string field can declare `searchText: true`. Relationships use native filters. Conditional Dashboard fields, untracked fields and recognized credential names are skipped in automatic discovery. Name checks cannot infer arbitrary business secrets. Keep credentials outside content and review both configurations for sensitive fields.
- Tiptap extraction walks known containers including paragraphs, headings, lists, tables and captions. It concatenates inline fragments, separates blocks and ignores link targets, styling, arbitrary attributes and unknown node subtrees. Structured blocks use declared fields. Custom rich text features are excluded from public search. Extraction limits include 64 levels, 8,192 fragments, 4,096 characters per text node, 128 repeated values and 32,768 characters per field. Rich text stores full-text tokens only.

## Query

Use a verified actor from [application execution](application.md). Never pass through client-provided permissions.

```ts
import { api } from 'aonida'

const options = { actor }
const page = await api.find({
  model: 'article', search: 'architecture', locale: 'en', pagination: { page: 1, limit: 20 },
}, options)
const all = await api.search({ query: 'architecture' }, options)
const articlesOnly = await api.search({ model: 'article', query: 'architecture' }, options)
const hits = await api.search({
  model: ['article', 'author'], query: 'architecture', locale: 'en', pagination: { limit: 10 },
}, options)
```

Use `model` for one registered name or a nonempty readonly array of up to 512 names. A single name and a one-element array are equivalent. Repeated names count once in results. Omit `model` to search all eligible authorized models. An explicit selection only narrows access. Selecting only inaccessible models yields no hits. Empty arrays, unknown identifiers and the old `models` search option are rejected. Keep `Config({ models: [...] })` for registration.

Dashboard search and the Media catalog use the same selector. HTTP clients send one query parameter, for example `model=article,author`. For Management Media, pass up to 100 upload models with `?model=asset,photo` or `bun run aonida management media list --model asset,photo`. Restricted Media callers must still name permitted upload collections.

Managed lists combine search with where, tags, selection, stage and page options. Explicit sort wins. The Management API collection GET accepts `search`. Global application search defaults to draft, returns `results` and `pagination`, and accepts limits from 1 to 50. Hits carry kind, model, id, an authorized title or identity fallback, and an optional locale. Use it outside document transactions. The server derives access from the current actor. No client flag grants administrator access.

Use the [generated SDK](interfaces.md) with a public client. The Content API accepts `search` on collection queries and uses the existing composite envelope for multiple models. Each named result has independent ordering and pagination.

```ts
const articles = await client.find({
  model: 'article', search: 'architecture', select: { title: true },
  pagination: { mode: 'page', page: 1, limit: 10 },
})
const grouped = await client.query({ queries: {
  articles: { model: 'article', search: 'architecture', select: { title: true } },
  authors: { model: 'author', search: 'architecture', select: { name: true } },
} })
```

See [global and grouped search](pagination.md) for direct SDK calls and cursor navigation. Public search excludes preview drafts, Native Tags and private fields. The Content planner supplies the selected published representation and its effective locale. A model without publication uses its current public data. No automatic translation or cross-language stemming occurs. For restricted managed reads supply the authorized locale explicitly. Global discovery checks the live registry and model selections and deduplicates by model and document.

## Example usage

Create a client with your [generated public schema](interfaces.md). These examples assume searchable articles and products, public media fields and an equality filter on `active`.

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

const aonida = createClient<ContentSchema>({ url: 'https://cms.example.org' })
await aonida.search({ query: 'christmas' })
await aonida.search({ query: 'christmas', model: 'article' })
await aonida.search({ query: 'christmas', model: ['article', 'product'] })

const website = await aonida.search({
  query: 'christmas',
  highlight: true,
  model: {
    product: {
      select: { name: true, thumbnail: true, price: true },
      where: { active: { eq: true } },
    },
    article: { select: { title: true, slug: true, cover: true } },
  },
  pagination: { limit: 20, total: true },
})
for (const hit of website.results) {
  const title = hit.model === 'product' ? hit.data.name : hit.data.title
  const parts = hit.meta.highlights[hit.model === 'product' ? 'name' : 'title']
  // Render parts as text with emphasis on matched segments. Fall back to title.
}
```

Global search ranks across models before pagination. The public query parser maps `eq` to the existing `equals` operator. Both require the same field filter grant. Select media and relationships using the same public projection as `find`. Omit `total` for Previous and Next without a count. Searchable Rich Text contributes tokens even when you select only a title.

### Independent groups and Load More

```ts
const shop = await aonida.search({
  query: 'christmas', highlight: true, groupBy: 'model',
  model: {
    product: { select: { name: true, thumbnail: true }, pagination: { mode: 'cursor', limit: 12 } },
    article: { select: { title: true, slug: true }, pagination: { page: 1, limit: 5 } },
  },
})
const after = shop.pagination.product.nav.cursors.next
if (after) {
  const more = await aonida.search({
    query: 'christmas', highlight: true, groupBy: 'model',
    model: { product: { select: { name: true, thumbnail: true }, pagination: { mode: 'cursor', limit: 12, after } } },
  })
  // Append more.results.product and keep the existing articles.
}
```

Use per-model sorting in grouped search or a single-model query. The group budget is 200 results across up to ten models. The Local API accepts an actor as the second argument, for example `api.search({ query: 'christmas', model: ['article', 'product'] }, { actor })`. Local global results contain authorized editorial summaries. Use a grouped model map for local document projections and filters.

### Structured highlights

Highlights are off by default. Pass `highlight: true` to get display hints from the projected data without extra database queries. A title such as “Christmas gift guide” produces `[{ text: 'Christmas', matched: true }, { text: ' gift guide', matched: false }]`. Global hits carry `meta.highlights`. For grouped documents, read `shop.meta.highlights.article[i]` alongside `shop.results.article[i]`. The arrays use the same order. No HTML is generated.

Only selected, readable top-level search strings are inspected, or the visible title for local summaries. Each hit has at most three fragments, one per field. Matching examines the first 4,096 UTF-16 units and retains up to 48 code points on each side. Matches longer than 160 UTF-16 units are skipped. Literal matching folds case, whitespace, combining accents and Ł while preserving display text. A hit can have an empty highlights object, including for Rich Text, stemming, typo matches such as `articel` for Article, or database normalization without a corresponding literal span. Rendering the original field remains the fallback.

## Relevance and access

Use plain text or double quotes around a phrase. Enter at most 120 characters and 16 terms. Blank or punctuation-only search yields no hits. Clear a list search by omitting the parameter. Full identifiers, codes with punctuation and email addresses can match as whole normalized values. Relevance prioritizes document IDs and typed exact values, whole primary values, other whole values and phrase matches, field prefixes, weighted full text, substrings and finally approximate matches. Full text uses cover density with length normalization. The best field wins with stable identity ties. A quoted phrase uses PostgreSQL token positions and language rules. A prefix starts at the beginning of a scalar field.

A single word of 4–64 letters can use trigram word similarity on medium and high weight normalized fields when no stronger authorized match exists across the candidate set. Page size does not switch this fallback. Short searches favor equality and prefixes. Managed collection queries also check two-character fragments of primary values. NFKC, unaccent, explicit Ł/ł folding and Unicode case folding support queries such as lodz, zolc, krakow, cafe and munchen. English, German, French, Spanish, Italian and Portuguese use built-in dictionaries. Shared text, Polish and other locales use simple tokenization. Polish inflection is not implemented.

The collection query intersects native record predicates and permitted fields before scoring, counting and limiting. Global search uses explicit grants. Restricted actors skip resources requiring unsupported record predicates, uploads and singletons. Use a single authorized collection query for record policies. Role and credential restrictions may further restrict searchable fields. Global search omits unsupported resources even if an individual document might be readable. Module deactivation removes eligibility. Rebuild after registration changes.

Use Ctrl+K or Cmd+K, arrow keys, Enter and Escape. Navigation filtering stays local. Two or more characters with a letter or digit enable a debounced, cancellable request for documents and permitted tags. The palette groups each ranked window by model, in order of first appearance. Choose a collection in the area selector to page through that collection alone. Title emphasis preserves the original accents, including Łódź for lodz. The search summary carries no thumbnail URL. Recent document resolution remains administrator-only. Collections and paged reference selectors use managed search. Filtered transfers are disabled while a search is active. The Media Library uses native substring matching on allowed scalar metadata and permitted filename and content type. Tag catalog search covers name and description. These catalogs preserve their own ordering.

## Provision and recover

Use PostgreSQL 18 or newer with UTF8. Apply application migrations first. Have the provisioning role install pg_trgm and unaccent in stable schemas and grant the application its normal schema, function and projection access. Do not grant the runtime extension installation rights. Playground history already installs both extensions.

```sh
bun run aonida search status
bun run aonida search reindex
bun run aonida search reindex --model article
bun run aonida search status --json
```

Run from the application directory with the intended database configuration. The colon spellings `search:status` and `search:reindex` also work. Playground also gates the palette through DASHBOARD_LOCAL_SEARCH=1. Use a maintenance window and a single operator. Preparation locks affected sources, replaces owned synchronization triggers and clears derived rows. **Search is unavailable across the projection until all batches finish**, including during a scoped rebuild. Ordinary reads and writes can continue between batches. Batches lock up to 500 source rows, synchronize current values and commit progress atomically. Retry an interrupted command with the same scope. A completed reindex command invoked again starts a fresh rebuild. Check ready and pending before reopening search.

Use a full rebuild on first installation, after this upgrade or after changes to compiled fields, weights, exclusions, source mappings, modules or normalization. The scoped command requires a compatible, prepared schema. Locale selection is evaluated at read time. Synchronization follows changes to stored translations. Full rebuilds replace derived data only. Do not edit historical migrations or rebuild at application startup.

PostgreSQL triggers maintain field rows, active draft overlays and published values in the writing transaction, including ordinary direct row writes. Unchanged values avoid replacement. The projection uses shared B-tree and GIN indexes. Truncation, bulk loading with triggers disabled and manual changes to derived data require a full rebuild. Monitor WAL, GIN growth, vacuum and lock waits. Broad queries with many matches can cost more than selective searches and can time out. Diagnose extension, schema and backfill errors before retrying.
