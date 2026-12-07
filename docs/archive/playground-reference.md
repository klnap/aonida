# Historical workspace reference

Archived at commit `2424aae` from the README that described the standalone Playground. The [application guide](../../README.md) defines the installed framework commands and configuration. Paths and commands below describe the historical arrangement. The [frozen Drizzle snapshots](drizzle-snapshots/) record former model metadata. The applied SQL and journal remain under `apps/playground/migrations/`.


This project is an early headless TypeScript CMS framework. Its MVP includes module and model registries, a single Logical Schema Compiler, an optional PostgreSQL adapter, a server-side Local API, an explicitly scoped HTTP Content API, and opt-in publishing and revisions. The schema-driven Dashboard is a trusted local development tool. Production IAM and the Preview authorization protocol are deferred.

## Repository

- `cms/` — `@klnap/cms`: schema compiler, runtime, operations, Local/Content/Management APIs, SDK, public renderers, MCP tools and the browser-safe `dashboard-contract` and `browser` entries.
- `dashboard/` — `@klnap/dashboard`: the React Dashboard (Medusa UI today), its stylesheet and i18n catalog. It depends on `@klnap/cms` only through browser-safe entries. Source layout: `app/` (composition root), `core/` (API, navigation, extensions, workspace, layout), `layouts/`, `components/`, `modules/<domain>/`, `i18n/`, `styles/`, `assets/`.
- `packages/database-postgres/` — optional PostgreSQL package built on MikroORM and its Kysely integration, including the migration runner, Better Auth integration and layout preference storage.
- `modules/example/` — a consumer-style example module (`@klnap/cms-example-module`).
- `apps/playground/` — a Bun consumer app with models, local PostgreSQL seed, Hono transport and Vite host for the Dashboard.
- `apps/web/` — a Next.js consumer of the public Content API.
- `apps/medusa-reference/` — an unrelated Medusa Commerce reference project. It is outside the Bun workspace, the architecture gate and Graphify.
- `docs/architecture/` — implemented behavior, planned work, and open decisions.

### Architecture checks and navigation

- `bun run check:architecture` runs Dependency Cruiser twice: a full import graph (package boundaries, Dashboard layers, undeclared packages, unresolved imports; type-only imports included) and a runtime-only graph (import cycles, Node built-ins reachable from the browser entries). Workspace packages resolve to source through `tsconfig.architecture.json`, so no build is needed. The one accepted cycle is nested media editing through the lazy `MediaEditor` boundary, documented in `.dependency-cruiser-runtime.cjs`.
- `bun run graphify:setup|build|update|query|path|explain` drives the local Graphify code graph (see AGENTS.md). Output stays in the Git-ignored `graphify-out/`.
- The Medusa-based Dashboard stays reproducible through the tags `medusa-dashboard-baseline` (before the transformation) and `medusa-dashboard-organized` (extracted and organized, before any visual migration). A local worktree lives outside the repository: `git worktree add ../TBD-CMS-medusa-reference medusa-dashboard-organized`.

## Release roadmap

1. Source Implementation Closeout
2. Content SDK & TypeGen
3. Public UI SDK
4. Transactional Outbox & Cache Invalidation
5. Real-world Next.js integration
6. Rust Architecture & Feasibility Study
7. IAM & Audit Log
8. Dashboard Polish & Visual Acceptance
9. Architecture & Technology Review
10. Refactoring
11. Engineering & Production Acceptance
12. Release 0.1.0

Preview UI, sessions, ticket exchange, Share Preview, Live Preview, and click-to-edit are scheduled after 0.1.0. The draft-aware Content API remains in scope and external draft requests fail closed. The Rust study evaluates options for the current engine. Database Inspector is outside the product scope.

## Setup

```sh
bun install
bun run typecheck
bun run build
bun run playground
```

The root is a private Bun workspace. The CMS package emits ESM JavaScript and TypeScript declarations to `cms/dist`; consumers import explicit package exports. CMS core does not import React; React, TanStack, and Medusa packages are optional peers for `admin` and `ui` entrypoints.

### First-run project setup

Localized models need no project locale list in source configuration. After applying the consumer-owned PostgreSQL migrations, initialize the project once and select its first content locale. A fresh consumer installation with an empty registry uses this setup page; the bundled Playground migration intentionally initializes its demo registry. Provision a one-time operator credential before opening setup:

```sh
export DASHBOARD_SETUP_TOKEN="$(openssl rand -hex 32)"
bun run playground
```

Enter the project name and initial language in the setup page. The token is sent only in the setup request's Authorization header and is cleared from the form after submission. The setup route is protected by this operator-provisioned 256-bit credential, the local server's loopback/same-origin checks, and an atomic database initialization. It becomes unusable after initialization. The Playground refuses production mode and is not a production Admin API. If setup is unavailable, do not remove the protection; use trusted server-side initialization or configure the Playground token.

Trusted application code can instead supply one-time initialization input, for example `initialization: { projectName: 'Example CMS', locale: { code: 'en' } }`, or call `runtime.project.initialize(...)`. Existing database state always wins; these values are never synchronized after the project is initialized. A fresh install defaults to suggesting `en` in the UI. No sample content is created.

For an existing installation, keep the former `localization` configuration with its complete locale list and default through the first startup after applying the registry migration. `createRuntime` uses it once to preserve legacy identities and settings. Remove it after the backfill succeeds. If the registry is empty but documents already exist, normal first-run setup is rejected with a migration diagnostic rather than relabeling the project.

## Configuration examples

```ts
import type { Collection, Singleton } from '@klnap/cms'

export const Articles: Collection = {
  id: 'articles',
  label: 'Articles',
  labels: { singular: 'Article', plural: 'Articles' },
  // document localization is the default; choose field or none explicitly when needed.
  fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'content', type: 'richText', localized: true },
  ],
}

export const Settings: Singleton = {
  id: 'settings',
  singleton: true,
  localization: 'none',
  fields: [{ name: 'siteName', type: 'text' }],
}
```

Optional `Model.admin` metadata configures root-field tabs and scalar collection columns. `Field.admin.order` orders sibling fields, and matching `Field.admin.section` identities group them for presentation only. These options do not change stored values or public Content API output. Tab field names refer to root schema fields; unassigned fields (including module extensions) remain in General. Collection columns are optional scalar fields, while the document identity column remains visible. Editors can change column visibility and order, and Saved Views preserve those choices in the existing actor-scoped browser preferences. Blocks can declare up to four safe scalar summary fields and an optional semantic icon (`text`, `media`, `quote`, `code`, `link`, or `document`).

Within each rendered sibling group (a root tab or a nested field list), fields in one presentation section must be adjacent after configured ordering is applied. Schema validation rejects a section that would resume after another section or an ungrouped field, preventing presentation grouping from moving fields across their configured order.

```ts
export const Articles: Collection = {
  id: 'articles',
  admin: {
    tabs: [
      { id: 'story', label: 'Story', fields: ['title', 'body'] },
      { id: 'details', label: 'Details', fields: ['slug', 'featured'] },
    ],
    columns: [
      { field: 'title', width: 'wide' },
      { field: 'slug' },
      { field: 'featured', visible: false, width: 'compact' },
    ],
  },
  fields: [
    { name: 'title', type: 'text', admin: { order: 10, section: { id: 'story', label: 'Story' } } },
    { name: 'body', type: 'richText', admin: { order: 20, section: { id: 'story', label: 'Story' } } },
    { name: 'slug', type: 'text' },
    { name: 'featured', type: 'checkbox' },
  ],
}
```

Blocks may provide up to four unconditional scalar `summary` fields. The Dashboard shows these values as a compact item summary and falls back to safe identifying fields when no explicit summary is configured.

`Field.admin.condition` can make a field available only when a sibling field (or an explicit `$root.<path>`) matches one comparison. Use `equals`, `notEquals`, `in`, or `notIn`; paths and comparison values are validated during schema compilation. `conditionDescription` supplies the explanatory text shown while the field is unavailable. This is presentation metadata only: values are retained, and conditions do not authorize access or bypass server validation.

A module is a plain object. It can provide models and field types and extend a registered model:

```ts
import type { Module } from '@klnap/cms'

export const Example: Module = {
  id: 'example',
  fields: [{ type: 'color', dataType: 'string' }],
  extensions: [{ model: 'articles', fields: [{ name: 'subtitle', type: 'text' }] }],
}
```

`createRuntime(config)` returns isolated registries and a Local API. `runtime.models.get('articles')` reads the resolved definition including module extensions. The public runtime type is `Runtime`. Use `OperationError` with its structured `code` and optional field details. Earlier public imports remain available as deprecated aliases.

Rich Text stores one validated ProseMirror JSON document in the normal field/lifecycle pipeline. The editor uses Tiptap 3 in Dashboard; public frontend consumers can render the same JSON without a CMS instance or database:

```ts
import { renderRichTextToHTML, richTextToPlainText } from '@klnap/cms/rich-text'

const html = renderRichTextToHTML(article.content)
const text = richTextToPlainText(article.content)
```

An optional React projection is exported from `@klnap/cms/rich-text/react`. Custom module nodes must be statically registered with the CMS and supplied to independent renderers using the same feature definitions. The example module provides a Callout feature. Rich Text field configs can select `richTextFeatures`; Tiptap JSON is authoritative, while HTML is rendered output only.

### Rich Text heading anchors and table of contents

The CMS stores a separate `attrs.anchor` on headings. It derives new anchors from visible inline text, lowercases them, folds diacritics (including `Ł` and `ł`), and replaces punctuation and whitespace with hyphens. Unicode letters and numbers are allowed. A heading without a usable slug gets `heading`. The CMS reserves existing anchors within the field before allocating suffixes such as `gold-2`. Renaming, changing the level, or moving an existing heading preserves its anchor. Deleting a heading does not renumber the others.

The Dashboard's **Table of contents** toolbar action lists headings in the current editor, including unsaved edits. Selecting one moves focus and scrolls inside the existing workspace. Entering text in a new heading assigns its anchor from the first text-bearing edit. The write pipeline also normalizes imported values and restored snapshots. Old published content uses deterministic read-time normalization without writing back to storage. Each localized representation has its own anchors.

Use the actual Rich Text field name from your public schema. For a field named `body`, the wire selections are:

```js
// Standard Rich Text with anchored headings
{ select: { body: true } }

// The same document plus its table of contents
{ select: { body: { toc: true } } }
```

The same syntax works inside nested selections and Composite Queries. Omitted selection uses the standard representation. Null remains null, and an explicitly requested TOC on a document with no nonempty headings is `[]`. Every TOC item contains `id`, `level`, and `text`. Public data respects the existing locale, visibility, and publication rules.

The existing React rendering entrypoint accepts the Content API result directly:

```tsx
import { RichText, TableOfContents } from '@klnap/cms/rich-text/react'

export function ArticleBody({ article }) {
  if (!article.body) return null
  return <>
    <TableOfContents data={article.body.toc} aria-label="Article contents" />
    <RichText data={article.body} />
  </>
}
```

For multiple Rich Text values on a page, pass the same stable namespace to the renderer and its TOC, for example `idPrefix="article"` on one pair and `idPrefix="description"` on another. Prefixes use the anchor format of up to 80 lowercase NFC letters or numbers separated by hyphens. The rendered fragment for anchor `gold` becomes `#article-gold`. Existing authored links keep their original destinations. Consumers choose unique prefixes for the page.

`TableOfContents` is also available on its own from `@klnap/cms/rich-text/toc`. Both React components can render on the server. React and HTML Rich Text renderers consume the supplied anchors. Query legacy documents through Content API to receive deterministic anchors before rendering. The existing RichText implementation uses the Tiptap static renderer to honor module extensions. The standalone TOC component uses no Tiptap runtime. The Content SDK infers whether a selection includes the TOC.


### Upload collections and local media

Collections can opt into streamed file uploads:

```ts
export const Assets: Collection = {
  id: 'assets',
  localization: 'none',
  upload: true,
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'alt', type: 'text' },
    { name: 'framing', type: 'mediaFraming', defaultValue: {} },
    { name: 'poster', type: 'relationship', relationTo: 'assets' },
    { name: 'posterFraming', type: 'mediaFraming', defaultValue: {} },
  ],
}
```

The default storage is local at `./data/media` relative to the server process working directory (created only when the first upload arrives; in the playground this resolves to `apps/playground/data/media`). It is ignored by Git and kept outside Dashboard's static assets. Set `upload: { storage, mimeTypes, maxSizeBytes }` to constrain an upload collection, or provide named server-side storage adapters through `Config.storage`. `defaultStorage` selects the default named adapter (otherwise the first configured adapter is used; built-in `local` is used when none are configured). The adapter contract is exported from `@klnap/cms/storage`; the filesystem adapter is available from `@klnap/cms/storage/local`. Browser-safe framing contracts are exported from `@klnap/cms/media`.

Start the local Playground Dashboard with local document and media operations enabled by default:

```sh
bun run dashboard
```

For an explicit read-only local instance, set `DASHBOARD_LOCAL_MUTATIONS=0`. The legacy variable `TBD_CMS_LOCAL_MUTATIONS` is still accepted. Conflicting values stop startup. The server binds to loopback, refuses `NODE_ENV=production`, and accepts only the dedicated local Playground database; this is not authentication and is not suitable for network exposure.

The Dashboard accepts streamed raw file bodies, validates file signatures for supported common formats, enforces byte limits while streaming, and delivers content by model and asset ID. GET, HEAD, and single byte ranges are supported. Images, video, and audio are served inline with `nosniff`; other formats are downloaded as attachments. Local storage does not generate transformed variants, and metadata that cannot be read cheaply (for example video duration) remains unknown. The playground Assets collection includes validated `mediaFraming` fields for asset defaults and poster framing, an alt-text field, and a poster relationship. The lazy-loaded Medusa FocusModal edits crop, focal point, aspect ratio, poster association, and alt text while preserving the original file. Frame capture uses the browser Canvas API and the regular image upload path. Asset records can be dropped onto the collection upload action.

Document models can declare `{ name: 'illustration', type: 'assetUsage', relationTo: 'assets' }`.
A saved value identifies the collection and immutable asset and carries its own presentation settings.

```ts
const usage = {
  model: 'assets',
  assetId: image.id,
  framing: { aspectRatio: 16 / 9, focalPoint: { x: 0.6, y: 0.4 } },
  alt: 'Product photograph',
}
```

A video usage can include `poster: { model, assetId, framing }`. Dashboard initializes framing, alt text and poster association from the selected asset. Later changes to asset defaults do not change saved usages. The same value is used by Tiptap's image and video nodes when a Rich Text field enables `editor: { features: ['media'] }`. Field and Rich Text usages follow the document's working, published and revision lifecycle.

For server-side output, pass a synchronous resolver you populate from your own media data. It returns URL, kind and oriented dimensions for each asset. The renderer makes no requests.

```ts
import { renderMediaToHTML } from '@klnap/cms/media'
import { renderRichTextToHTML } from '@klnap/cms/rich-text'

const resolveMedia = ({ model, assetId }) => assetsByIdentity.get(`${model}/${assetId}`)
const imageHTML = renderMediaToHTML('image', usage, resolveMedia)
const bodyHTML = renderRichTextToHTML(article.richContent, {
  featureNames: ['media'],
  resolveMedia,
})
```

React consumers can use `Media` from `@klnap/cms/media/react` or pass `resolveMedia` to the Rich Text React renderer. Video framing uses the shared crop geometry and CSS `object-fit: cover`/`object-position`; this works without `object-view-box` and keeps controls within the media viewport. An independent poster usage is previewed with its own framing before playback. React playback lazily loads Media Chrome controls around native audio/video elements; static HTML remains usable with browser-native controls and needs no hydration.

Media metadata uses `image-meta` 0.3.1 for bounded image header reads (including EXIF orientation where available) and Mediabunny 1.66.5 for ranged audio/video container and track metadata. Duration is read from container metadata; expensive full packet scans are not run during upload. Unsupported or incomplete metadata remains unknown and does not reject the original upload. Metadata is advisory, not a decoder or malware security check. Existing catalog entries are not reprocessed automatically.

The Image FocusModal's explicit **Download cropped image** action uses Jimp 2.2.2 core with only its JPEG/PNG formats and crop/resize plugins. It processes sources up to 25 MB and 20 megapixels, serializes exports to one browser job at a time, and caps the output edge at 4096 pixels without upscaling. It applies the saved normalized crop and EXIF orientation, emits PNG or JPEG bytes, and never changes or creates an asset. Standard Save continues to persist framing metadata only. Media Chrome 4.19.5 supplies playback controls; Mediabunny's CanvasSink extracts the selected video frame when the browser's WebCodecs runtime supports its codec, with the existing HTMLVideoElement/Canvas capture as a fallback. Both decoders are disposed after use.

Dependencies are MIT-licensed except Mediabunny, which is MPL-2.0. No Sharp, FFmpeg, server processing service, URL transformation endpoint, or transcoding pipeline is used. Jimp is loaded only for the explicit export action; Media Chrome is split from the initial Dashboard entry. Metadata readers run only on uploads, use bounded reads, and remain advisory. JPEG/PNG are the only processed export formats; other accepted image originals remain stored and previewed unchanged.

Run `bun run db:migrate` and then `bun run media:reconcile` before using legacy assets in the picker or deleting assets. The command builds the reference index from current and retained content, adopts existing files, reports missing and untracked objects, and retries pending cleanup. Storage metadata is read outside database transactions; reconciliation updates the media journal and any corresponding public-media event in one transaction. A confirmed missing object loses its derived file metadata until storage is available again. Application code can also call `runtime.media.reconcile()`. `runtime.media.delete({model, id})` and ordinary document deletion share the same reference check. An in-use asset is rejected with a reference owner and scope. File deletion starts after database commit and is retried by reconciliation. New file content is uploaded as a different asset.

An image uploaded or captured while editing a poster is an ordinary asset as soon as its upload commits. Cancelling leaves it available in Assets. Removing a poster or other usage only changes the association.

Upload collections use `localization: 'none'` with publishing disabled. Local Storage uses a durable filesystem. Dashboard mutations remain local and explicitly enabled, and legacy records without files are reported without changing those records.

### Media Library and Asset Picker

Open **Media** in Dashboard at `/dashboard/media` when the instance has at least one upload collection. The library provides Justified, Grid and List views, filename/MIME/title search, collection and media type filters, a creation date range, byte size bounds, and sorting on filename, date and size. The library stores its filters, sort, page and view in the URL. Selection is local, stays selected across views, filters and pages, and is keyed by collection and asset ID. Page selection applies to the visible page only.

Upload supports file selection and drag and drop. Choose a destination when viewing multiple upload collections. Each file goes through the collection's existing Media Engine. The queue runs up to three uploads at once and shows each result. Stop cancels waiting uploads, allowing in-flight requests to finish. A disconnected request can have an unknown outcome and should be checked in the library before retry. Uploads that commit stay available even when a picker is cancelled.

The inspector opens the existing image/video editor and asset record, downloads the original, and loads **Used in documents** on demand. Counts distinguish unique owner documents from reference rows, including published, working, historical and poster usage. Working and published links open the corresponding document and locale. Historical rows identify the revision but do not link to a specific history selection. Bulk delete checks up to 100 explicitly selected assets through the normal deletion lifecycle. Each asset has an independent outcome, including referenced, deleted, awaiting physical cleanup or failed.

One Medusa FocusModal picker reuses the Media Workspace for `assetUsage`, Rich Text images/videos and video posters. Selection is confirmed with **Select**. A field restricts selection to its configured collection. The Rich Text editor can use any compatible upload collection. Asset-level poster fields stay within their relationship target, while document video usage can refer to an image from another upload collection.

The trusted server API exposes `runtime.media.list({ models, kinds, search, sort, page, limit, from, to, minBytes, maxBytes })`, `runtime.media.usage({ model, id, page, limit })`, and `runtime.media.deleteMany([{ model, id }])`. Date ranges use inclusive `from` and exclusive `to` in UTC. The Dashboard includes its chosen “Through” date through the end of that UTC day. Types are exported from `@klnap/cms/media`. Dashboard access uses its existing loopback-only transport. These DTOs omit storage keys and filesystem paths. Run `bun run db:migrate` and `bun run media:reconcile` to populate catalog data for existing uploads. The playground seed includes working assets and references in Assets and Downloads.

```ts
const runtime = await createRuntime(config)
try {
  const article = await runtime.api.create({
    model: 'articles',
    data: { title: 'First article', slug: 'first-article' },
  })
  const english = await runtime.api.createLocale({
    model: 'articles', id: article.id, locale: 'en',
    data: { title: 'First article', slug: 'first-article-en' },
  })
  console.log(article.id === english.id, article.localeId !== english.localeId)
} finally {
  await runtime.close()
}
```

The public API includes `create`, `createLocale`, `find`, `findOne`, `findById`, `update`, `delete`, `deleteLocale`, `count`, `get` for singletons, and callback-based `transaction`. Localized models default to the persisted project default locale; exact locale reads never fall back to another language. Database operations require a configured adapter and an initialized project.

Publishing-enabled models additionally expose draft/published reads, `publish`, `unpublish`, `discardDraft`, `findRevisions`, `findRevision`, and `restoreRevision`. Mutations use `expectedVersion`; drafts and published projections remain separate. `findActivity` provides a paginated, resource-scoped operation history with action, locale/shared, changed-field, and date filters. Successful records are committed atomically with document changes and revisions. Unknown actor identity is recorded as `unknown`; no user identity is inferred from Dashboard transport.

Field values can be excluded from recorded diffs and revision read projections with `trackChanges: false`. Stored snapshots still retain them for restore, so this setting is a history display policy rather than a secret-storage feature.

## Database schema and migrations

The PostgreSQL adapter is optional. Add `postgres({ url })` to a consumer config; locale registration is persisted runtime project data, not model schema configuration:

```ts
import type { Config } from '@klnap/cms'
import { postgres } from '@klnap/database-postgres'

export const config: Config = {
  database: postgres({ url: process.env.DATABASE_URL! }),
  models: [Articles, Settings],
}
```

`createRuntime` compiles the logical schema and initializes the adapter. It never runs migrations automatically. Schema generation does not require a database. The PostgreSQL migration creates `cms_content_locales` and singleton `cms_project_settings` tables; the default locale has a restrictive foreign key to the registry and canonical codes have a case-insensitive unique index. New languages require ordinary registry writes and no further DDL. Adding a language creates no empty translations and changes no document identity, revision, or publication state. The Playground’s database commands are restricted to its dedicated local database at `127.0.0.1:55432/tbdcms`:

```sh
bun run db:up
bun run db:generate
bun run db:migrate
bun run db:seed
bun run dashboard
```

Generated SQL is a proposal, not a data-preserving migration plan. Review every statement before applying it, especially drops, type changes, nullability changes, and uniqueness changes. A field rename or data transformation must be represented by an explicit migration that preserves the existing values; do not accept a generated drop-and-add as a rename. Never edit an applied migration; add a forward migration instead. The supported `bun run db:migrate` command holds a PostgreSQL session advisory lock while the migrator reads migration history and applies pending migrations, so concurrent uses of that command serialize. Calling MikroORM's Migrator directly bypasses this lock. The runner applies pending SQL and its history records in one transaction; the checked-in migrations use transactional PostgreSQL DDL. Runtime initialization does not compare the complete live schema with the compiled schema. PostgreSQL document operations and Outbox storage report `DATABASE_MIGRATION_ERROR` for a missing required table or column. The public Content API keeps its generic internal-error contract, and other schema incompatibilities may surface at the operation that uses them.

Migration `0019_dynamic_locales.sql` is an app-owned Playground migration. It seeds the Playground's previous `pl`/`en` registry to preserve demo content. Consumer applications apply their own structural migrations; their former locale list/default/metadata cannot be inferred safely from documents alone, so retain that legacy `Config.localization` input until its one-time runtime backfill completes. If no legacy list is available, stop and resolve the locale identities/default explicitly before initialization. The migration is not applied by `createRuntime` or an HTTP request.

Run `bun run dashboard` during development. Vite serves the Dashboard and its styles from workspace source and updates the UI as those files change. Bun watches the API's TypeScript sources. Vite proxies `/api/admin` through the same browser origin. Neither service needs a package build in this mode.

The development UI defaults to `http://127.0.0.1:5173/dashboard/` and the API process defaults to loopback port 4173. Set `DASHBOARD_PORT=4180 bun run dashboard` to use port 4180 in the browser, or set `DASHBOARD_API_PORT` when the internal API port is occupied. Run `DASHBOARD_LOCAL_MUTATIONS=0 bun run dashboard` for read-only development. The UI Playground is at `/dashboard/ui-playground`.

The server still binds only to loopback, refuses production mode, requires same-origin JSON mutations, and only accepts the dedicated Playground database. Do not expose it to a network or use it as a production admin API.

### Dashboard routing and navigation

Dashboard Home lives at `/dashboard`. A collection has `/dashboard/:model`, `/dashboard/:model/create` and `/dashboard/:model/:id`. A singleton has only `/dashboard/:model`. Editorial links keep their existing search state, for example `/dashboard/articles/doc_01example?locale=pl&stage=draft`. Media, Content Health, Trash and UI Playground use `/dashboard/media`, `/dashboard/content-health`, `/dashboard/trash` and `/dashboard/ui-playground`. Query Playground opens over the current route using its existing search marker. Module pages use `/dashboard/extensions/:module/:route`.

Configure navigation in the Dashboard client entry point. The automatic Sidebar uses the available models, system pages and registered application pages, without model-type headings. The brand links to Home in all modes.

```tsx
import { Dashboard } from '@klnap/dashboard'

export default function App() {
  return <Dashboard />
}
```

Provide `navigation.items` to curate one Sidebar. Models inherit schema labels and icons. Use `label`, `labelKey` or `icon` for each occurrence's presentation. An item with children can have its own destination. Use `collapsible: false` to keep children visible under a heading.

```tsx
import { Dashboard, type DashboardNavigation } from '@klnap/dashboard'

const navigation = {
  items: [
    { destination: { model: 'articles' }, children: [{ destination: { model: 'categories' } }] },
    { label: 'Site', collapsible: false, children: [{ destination: { model: 'pages' } }, { destination: { model: 'settings' } }] },
    { destination: { system: 'media' } },
  ],
} satisfies DashboardNavigation

export default function App() {
  return <Dashboard navigation={navigation} />
}
```

Use `navigation.sections` for the icon rail and contextual Sidebar. Select a section to return to its last available registered destination, its configured landing, or its first available destination, in that order. A section with just a `landing` can link directly to a page. Use distinct `id` values for repeated entries when their saved expansion and selection should survive reordering. The current URL stays canonical when the same model appears in multiple sections.

```tsx
import { lazy } from 'react'
import { DocumentText, Images, SquaresPlus } from '@medusajs/icons'
import { Dashboard, type DashboardNavigation, type DashboardPage } from '@klnap/dashboard'

const Home = lazy(() => import('./home.js'))
const Editorial = lazy(() => import('./editorial.js'))
const Guide = lazy(() => import('./guide.js'))
const pages = [
  { id: 'editorial', path: '/editorial', label: 'Editorial overview', component: Editorial },
  { id: 'guide', path: '/workspace-guide', label: 'Workspace guide', component: Guide },
] satisfies readonly DashboardPage[]

const navigation = {
  sections: [
    { id: 'editorial', label: 'Editorial', icon: DocumentText, landing: { page: 'editorial' }, items: [
      { id: 'editorial-articles', destination: { model: 'articles' }, children: [{ destination: { model: 'categories' } }] },
      { destination: { model: 'settings' } },
    ] },
    { id: 'library', label: 'Library', icon: Images, landing: { system: 'media' }, items: [
      { destination: { system: 'media' } },
      { id: 'library-articles', label: 'Article references', destination: { model: 'articles' } },
    ] },
    { id: 'guide', label: 'Guide', icon: SquaresPlus, landing: { page: 'guide' } },
  ],
} satisfies DashboardNavigation

export default function App() {
  return <Dashboard home={Home} pages={pages} navigation={navigation} />
}
```

Each lazy module in this example default-exports an ordinary React view. The optional `home` prop replaces the built-in page body at `/dashboard` inside the existing shell. `pages` can be used in any navigation mode. An installed module's existing route contribution can appear in the same tree using `destination: { extension: 'example', route: 'reference' }`. System references are `home`, `media`, `health`, `trash` and `playground`. Explicit navigation does not append extra entries. Search and account controls remain available through the shell, and Global Search discovers available destinations across the application.

The built-in home is an editorial workspace. In the writable working perspective, Create searches eligible collections locally and opens their standard creation route. Upload opens the shared Media upload queue in a FocusModal. **Continue working** offers Drafts, Recently edited, Recently viewed, and Recently published in the working perspective. Drafts is the default, and the workspace remembers the last available tab in the existing actor-scoped preferences. The Published perspective offers Recently viewed and Recently published. Recently viewed uses the Sidebar's existing navigation history and appears alongside the server feeds when its reference lookup is available.

The Playground's internal editorial endpoint reads only the active server tab. PostgreSQL ranks matching documents across accessible content collections and singletons, with a default of 20 rows and a maximum of 50. Upload collections remain in the Media workspace. Drafts compare working and published field values and ordered relationships. Recently edited uses the working timestamps for shared and localized rows. Equal-value writes and Trash restoration preserve those timestamps. Recently published uses the latest timestamp of the current published projections. Publishing advances the timestamp for each changed projection. Unpublishing removes the affected locale from Recently published while retaining its working copy. Previously written timestamps are retained as stored.

A specific locale returns that exact variant. All locales returns each logical record once with the locale responsible for the selected result. Published results open the Published perspective, and working results open the editor. The loopback Playground explicitly enables the feed for its trusted Dashboard actor. Future hosts must derive a server-side allowlist from the authenticated actor's permissions for identities and timestamps. Each grant covers one model and perspective, with explicit record and locale scope. Publication comparisons and title projection require their own permission. A policy that cannot safely be expressed by this contract must omit the affected scope. Public Content API visibility remains separate. An adapter or host without the capability keeps the existing Recently viewed card. The PostgreSQL implementation uses existing tables and requires no migration.

Saved views appear when the existing actor-scoped browser preferences contain views for accessible collections. Opening a view applies its stored search, filters, sorting, and view identity through the collection route. Needs attention appears when recent, accessible documents have unexpired local edits in the matching editor recovery scope. Resume editing opens the normal editor, where the existing recovery and conflict checks apply.

Registered pages own one static segment. Page IDs, paths and explicit navigation occurrence IDs must be unique within their respective registries. `media`, `content-health`, `trash`, `ui-playground`, `extensions` and `_assets` are reserved at the root. `settings` and `assets` can be model names. The collection child `create` is reserved for creation, and the document child requires a logical document ID. Removing a destination from navigation leaves its route directly reachable when access permits. A custom page can use `available(context)` for discovery and route entry. Backend operations enforce their own access rules and must still authorize all reads and writes.

The Playground defaults to the built-in home and a single Sidebar. Set `VITE_DASHBOARD_NAVIGATION=sections` to show the two-level example or `VITE_DASHBOARD_NAVIGATION=automatic` to use automatic navigation. Set `VITE_DASHBOARD_HOME=example` to demonstrate the existing `home` override with any Sidebar configuration.

Run the explicit lifecycle demonstration against the dedicated local PostgreSQL database with `bun run playground:lifecycle`. It creates temporary data, checks draft/public isolation, locale and shared publication, restore/discard, a concurrent version conflict, outer transaction rollback, and post-commit events, then removes its document.

Operation history is distinct from content revisions: revisions are immutable restore snapshots for publishing-enabled models; activity records summarize committed operations and structured field changes for all models, including non-publishing collections and singletons. Activity rows are append-only through the Local API and intentionally have no resource foreign key, so document deletion does not erase the operation history. This is an activity foundation, not a compliance-grade tamper-proof audit log, access log, event bus, or transactional outbox. Fields marked `trackChanges: false` are omitted from operation diffs and revision read projections; current database snapshots still retain their stored value for restore, so the flag is not encryption or protection from database operators.

Trusted server-side modules can record an arbitrary named operation transactionally with `tx.recordActivity({ action: 'media.upload', resource: { type: 'asset', id }, context, changedFields, changes, redactFields })` inside `runtime.api.transaction(...)`. `runtime.api.recordActivity(...)` runs the same operation in its own transaction. `OperationContext.action` can assign one existing content mutation a module namespace (for example `example.record.rename`) without writing a second activity row. The API accepts trusted server code only; Hono does not expose a generic activity-write endpoint. Operation/resource/action identity is protected by an additive unique index, and repeat registration returns the existing record. For module-provided sensitive changes, pass `redactFields`; this affects history output, while internal content restore snapshots retain source values.

The Revision Workspace compares two resolved persisted points: revision/revision, revision/current draft, revision/current published, or current draft/current published. Snapshot data is resolved on the server and cannot be supplied by clients; revisions must belong to the route's document and compatible locale scope. Text and textarea comparisons include bounded word-level highlighting rendered by the UI. “View history” on fields opens the existing Changelog with that field's canonical path and locale/shared scope. Current unpublished perspectives show an explicit missing state; they never fall back to another locale or stage.

Open <http://127.0.0.1:5173/dashboard/>. `db:up` creates/restarts only the specifically labelled `tbd-cms-playground-postgres` container, publishes PostgreSQL on loopback, and uses the persistent `tbd-cms-playground-pgdata` volume. The explicit seed is idempotent and does not reset or delete records. Use `bun run dashboard:serve` to build the static Dashboard and serve it through Hono at <http://127.0.0.1:4173/dashboard/> without Vite. Both modes are local-only and refuse production mode. Neither provides production authentication.

`db:generate` builds a disposable database from the committed migrations, compares the compiled model schema with it (read-only) and writes a reviewable MikroORM migration under `apps/playground/migrations/orm/`. It never reads or changes the working database. `schema:check` fails when model-owned tables and migrated history disagree, and `persistence:check` exercises concurrent writes, publication and revisions on a disposable database. Playground migration commands reject any database except the dedicated loopback playground database.

The Playground migration sequence includes `0020_model_locale_policies.sql` and `0021_locale_integrity_indexes.sql` after `0019_dynamic_locales.sql`. The indexes support restrictive deletion and policy-usage checks. Other deployments apply their own reviewed structural migrations in order; migrations remain consumer-owned and are not run by HTTP requests. Registering a locale or changing a model's locale policy later is a database data operation and does not require another migration.

The Dashboard supports Single Locale and field-oriented All Locales editing. Administrators manage registered content languages and model policies under Settings → Locales. Each localized model defaults to dynamic **All locales**; administrators can instead choose **Selected locales**. Registering another language expands All models only. A Selected policy restriction is rejected while excluded content or history remains, and a locale selected by a model cannot be deleted. Display labels, direction, and optional flags are runtime metadata. Localized publishing models can opt into `publicationCompleteness: 'all-locales'` or `'started-locales'`. Set the root `translationDrift.sourceLocale` to enable advisory field review; that source locale must also be registered. See the [Localization Workspace architecture](docs/architecture/foundation.md#localization-workspace) for schema semantics and editorial behavior.

To see both policy modes in the Playground, register `de` under Settings → Locales, set Pages to Selected (`pl`, `en`), and leave Articles at All. Pages remains limited to Polish and English; Articles immediately includes German. The CMS does not create translations or publish content when a locale or policy changes.

The single Logical Schema Compiler resolves model and field localization, nested groups, arrays, blocks, and relationships. Localized models always have a parent table and a locale table; `localization: 'none'` models only have the parent table. Field schema determines Shared versus Localized values; a runtime model policy determines which registered locales are applicable. Locale values are validated against the runtime registry and model policy at authoritative operation boundaries. Adding a registered language or changing a model policy does not require a physical schema change.

The PostgreSQL adapter persists `text`/`textarea`, `number`, `checkbox`, `select`, `date`, `datetime`, and `json` fields. Groups flatten to typed columns and arrays/blocks use JSONB when their descendants share one localization scope. Single relationships use foreign keys and many relationships use junction tables. Mixed-localization groups are supported. Mixed-localization arrays/blocks and relationships nested inside JSON structures are rejected explicitly. `required` is metadata and does not add `NOT NULL`, so incomplete drafts remain possible. `unique` creates a database constraint in the applicable parent or locale scope.

The Local API validates input through the compiled field schema, applies static defaults on create, and runs query filtering, sorting, pagination, and counts in the adapter. `required` is checked for complete creates but does not become a SQL `NOT NULL` constraint. `unique` is enforced by PostgreSQL constraints. API writes are atomic, and explicit `api.transaction` calls share one real adapter transaction. Before hooks run inside that transaction; after hooks run after commit. This is a trusted server-side API, not an HTTP endpoint.

## Programmatic management in the local Playground

The trusted server-side Local API is the authoritative programmatic domain interface. The Playground exposes a machine-oriented subset at `/api/admin/management/v1`. Every route calls the same `runtime.project`, `runtime.api` or `runtime.media` operation as the Dashboard, so validation, version guards, locale policies, reference integrity, activity and Outbox effects are identical. Schema discovery describes the compiled schema; server validation remains authoritative. Model capabilities describe supported schema behavior, not caller permissions.

| Area | Operations |
|---|---|
| Project | status and locale registry, diagnostics, compiled models and focused model schema, OpenAPI description |
| Localization | locale list, get, add, update, default, delete; model locale policy get, set, reset (expected-policy guarded) |
| Documents | list with `where`, `sort`, `fields`, `locale`, `stage`; get; create; update (shared or localized scope); singleton get and save; localization workspace; quality; lifecycle |
| Locale variants | explicit create and delete |
| Publication | publish or unpublish one locale; `publish-all` for every changed locale; discard draft; impact preview |
| Bulk | `collection-changes/preview` then `/execute` (up to 50 documents, signed review token) |
| References | incoming and outgoing dependencies, impact preview |
| History and recovery | revision list, get, restore into the draft; Trash list, move and restore |
| Media | catalog, metadata, usage, streamed upload and download, metadata update guarded by `expectedUpdatedAt`, delete |

Not exposed: permanent Trash deletion, purge, Outbox controls, arbitrary SQL, and Saved Views. Saved Views are browser-local, actor-scoped presentation preferences stored in `localStorage`; the server owns no Saved View resource, so they are not a missing server capability and have no endpoint or migration. There is no duplicate or copy operation in the product, so the API has none.

Consequential operations are explicit. Publishing every variant is `publish-all`, never a side effect of an update. Trash and restore need the `impactToken` returned by the impact preview, and Core rejects a blocked or changed impact. Versioned writes need `expectedVersion`; a stale version returns 409 and is never retried. Failures use `{ error: { code, message, ... } }`; successes carry `contractVersion: 1`.

Machine-readable contract: `GET /api/admin/management/v1/openapi.json` serves an OpenAPI 3.1 description built by `managementOpenApi()` from the same `managementInputSchemas` that validate requests at runtime. The committed copy is `docs/management-openapi.json`; regenerate it with `bun run management:openapi`. It documents the local development API only, has no security scheme, and describes core-owned structures (documents, revisions, impact) by their stable members. A future MCP adapter can reuse `managementInputSchemas`, `validateManagementInput` and the response types exported from `@klnap/cms`.

`GET /diagnostics` reports `available` or `unavailable` only for the project registry read. Media and Outbox report `configured` or `unconfigured`, which is wiring and not health. Migration status, Outbox backlog and dispatcher state are `not_implemented`; they belong to the operational foundation task.

Use the Bun-first local CLI (`--help` lists every command):

```sh
bun run --filter @klnap/cms-playground tbd -- status --url http://127.0.0.1:4173 --json
bun run --filter @klnap/cms-playground tbd -- models inspect articles --url http://127.0.0.1:4173
bun run --filter @klnap/cms-playground tbd -- documents list articles --where '{"title":{"contains":"cms"}}' --sort -updatedAt --fields title,slug --url http://127.0.0.1:4173 --json
bun run --filter @klnap/cms-playground tbd -- documents update articles doc_... --file patch.json --version 7 --locale pl --url http://127.0.0.1:4173 --json
bun run --filter @klnap/cms-playground tbd -- documents impact articles doc_... --operation trash --url http://127.0.0.1:4173
bun run --filter @klnap/cms-playground tbd -- media upload media ./hero.jpg --url http://127.0.0.1:4173
bun run --filter @klnap/cms-playground tbd -- media download media doc_... --out ./hero.jpg --url http://127.0.0.1:4173
```

Other workflows include `locales add de --label German`, `models locales set pages --locales pl,en`, `singleton set settings --file data.json`, `documents publish museum-objects doc_... --locale de --version 8`, `revisions restore ...` and `trash move ...`. These are examples only; mutation commands were not run as part of this source change.

### Next.js consumer (`apps/web`)

`apps/web` is the official Next.js 16.5.0 consumer example (App Router, React Server Components, Cache Components). It talks only to the public Content API of a running CMS (`CMS_URL`): no CMS runtime, no database adapter, no Management API, no credentials. The CMS Core stays framework-independent. Copy `apps/web/.env.example`; run it against the Playground with `bun run web` (source development; nothing is published, and `@klnap/cms-sdk` resolves from the built package, so run `bun run build` first). `bun run --filter @klnap/cms-web-example content:typegen` regenerates `src/cms/schema.generated.ts` from the CMS's public query schema, which gives the typed SDK client (`createClient<ContentSchema>`) its inference. The types describe the schema at generation time; locales are runtime data and stay plain strings.

**Locales are four separate things.** The CMS registry says which locales exist, each model's policy says which of them it supports, the application says which it exposes, and the website has a default. Exposure is application-owned content: the published `site-settings` singleton carries `websiteLocales` (comma-separated, for example `pl,en`) and `defaultWebsiteLocale`, edited in the Dashboard and published like any content. `WEBSITE_LOCALES` and `WEBSITE_DEFAULT_LOCALE` are only the deployment fallback (used while the singleton list is empty) and the prerender sample. A request locale is served only if it is exposed, registered in the CMS and, for the page's model, supported by that model's policy (`resolveLocale`, `modelSupportsLocale` in `src/cms/locales.ts`); otherwise the page answers 404, with no fallback to another language. Registering a CMS locale never makes it public. To add German: register it (or apply declarative configuration), let the relevant models support it, add `de` to `websiteLocales` and publish the singleton. The Outbox events invalidate the localization and site-settings tags immediately (site-settings is an immediate-expiry model, never stale-while-revalidate), so `/de` becomes routable and a removed locale stops being accepted without a rebuild, after delivery. For example, with CMS locales pl, en, de, Pages `Selected(pl, en)`, museum objects `All` and a website exposing pl and en, German museum-object content can exist without a German website. A CMS outage throws `CmsUnavailableError` instead of looking like a missing page, and it is never cached. The added fields need migration `0023_site_settings_website_locales` (authored, applied by you).

**Routing.** `app/[locale]` owns `<html lang dir>` (direction from the CMS registry; an unknown locale renders `lang="und"` and the page returns 404 through `notFound()`), with `app/(root)` redirecting `/` to the default website locale resolved from application configuration and the cached CMS registry (no Proxy, no per-request CMS call). `generateStaticParams` in the locale layout returns the configured website locales, a non-empty sample and not an allow list: any exposed, registered locale added later is rendered on demand and cached, with no rebuild. Article slugs are runtime data, so article pages have no static list and are rendered on first request, then cached. A production build prerenders the locale pages and therefore needs the CMS reachable at build time (or those reads moved behind Suspense).

**Caching.** Every read is a `'use cache'` function in `src/cms/data.ts` with `cacheLife('cmsLocalization' | 'cmsContent')` and `cacheTag(...)`. Profiles are defined in `next.config.ts`: `stale` 300 s, `revalidate` one year (`CMS_CACHE_REVALIDATE_SECONDS`), `expire` 30 days longer. Long lifetimes depend on reliable invalidation; entries can still be evicted, deployments start cold, and the client router keeps its own cache, so none of this guarantees a year of residency or refreshes open tabs. Function arguments (namespace, locale, slug, page) are explicit and serializable and form the cache key; request APIs are never read inside cached scopes, and no draft is ever requested (the Content API serves the published snapshot).

**Tag vocabulary** (`src/cms/cache.ts`, shared by tagging and invalidation, long values are hashed to Next.js's 256-character limit): `tbd:<ns>:localization`, `:model:<model>`, `:model:<model>:locale:<locale>`, `:document:<model>:<id>`, `:document:<model>:<id>:locale:<locale>`, `:slug:<model>:<locale>:<slug>` (`shared` stands for a locale-less model). Lookups tag their exact slug so a cached "not found" is invalidated when that slug appears; results that expand another model also carry that model's model-wide tag, a conservative dependency because the Content API has no finer one.

**Invalidation.** The CMS Transactional Outbox delivers `tbd.cms.content.changed.v1` and `tbd.cms.localization.changed.v1` after commit through the signed HTTP Dispatcher (see above); draft saves emit nothing. The example uses `@klnap/cache-invalidation` 0.5.0 (`consumers/next`) because it already provides Standard Webhooks signature and replay verification over the raw body, a body bound, event validation and planning; the CMS Core does not depend on it or on Next.js. `POST /api/revalidate` maps events to the tags above and never accepts tags or URLs from the request. Creation, removal (which includes unpublication) and slug changes expire tags immediately (`{ expire: 0 }`, old and new slug both); an ordinary update uses stale-while-revalidate (`revalidateTag(tag, 'max')`); locale registry, default and public model-policy changes expire the localization and model tags immediately. Without `CACHE_INVALIDATION_SECRET` and `CMS_EVENT_SOURCE` (which must equal the Outbox `source`) the route answers 503. Webhook acceptance only means the event was received: delivery is retried by the Outbox with possible duplicates (invalidation is idempotent), a missed event leaves content stale until `cacheLife` or the next event, and an in-process cache is per instance. Several instances, serverless or a CDN need a shared cache handler or their own invalidation fan-out, which this example does not provide. Draft Mode and Preview are not part of it.

Future acceptance (Task 4): production build and export resolution, bundle isolation (server-only modules), prerendered versus on-demand routes, adding and removing a locale without a rebuild, model policy enforcement, cache hit and miss, document, singleton, list, relationship and slug invalidation including a previously cached not-found, unpublication, invalid signature and malformed event rejection, duplicate and failed Outbox delivery, multiple instances, and draft isolation.

### Authentication (Better Auth)

The Dashboard and every privileged HTTP route require an authenticated administrator. Better Auth 1.7.29 owns passwords, sessions and cookies; TBD owns authorization. The integration is a supported product module, `@klnap/database-postgres/authentication` (Better Auth, its API key plugin and `pg` are optional peer dependencies of that package), and the capability vocabulary and policy live in the Core (`authorization.ts`, `principal.ts`, and the access rule of every operation in `management-operations.ts`). The Playground only composes it: environment, HTTP gate, mail sender, branding and migrations. The Core, the public Content API and the Next.js consumer never import Better Auth and perform no session or key lookup. The Core only ever sees a `TrustedPrincipal` that becomes the actor of document mutations, revisions, comments, publication, media and configuration changes: a human administrator (`user:<id>`) or a machine credential (`key:<id>`, recorded as an integration). Historical actor identities are not rewritten, and browser-local preferences such as Saved Views are scoped by the real account (views saved under the old development identity are not carried over).

**Storage and migrations.** Tables live in a dedicated `auth` schema (`user`, `session`, `account`, `verification`, `rate_limit`), selected through `search_path` on Better Auth's own `pg` pool only (at most 3 connections, owned by the authentication module and closed with the server; it is separate from the adapter's postgres-js client because Better Auth's Kysely dialect needs a `pg` pool). TBD adds `public.cms_administrators`, the explicit administrator grant, with a unique index that allows exactly one first administrator. Migration `0025_authentication` was derived from Better Auth's own migration compiler (read-only introspection) and is applied only by you with `bun run db:migrate`, after `0023` and `0024`. Until it is applied the privileged API answers 503 `AUTHENTICATION_UNAVAILABLE`, `/health/ready` reports 503, and the Dashboard says sign-in is unavailable.

**Configuration** (server environment, never exposed through any API, log or bundle): `BETTER_AUTH_SECRET` (at least 32 random characters; without it the Playground uses a development-only secret and sessions end on restart), `AUTH_BASE_URL` (stable application origin, default `http://127.0.0.1:<port>`), `AUTH_TRUSTED_ORIGINS` (extra exact origins besides the Dashboard's loopback origins), `AUTH_TRUSTED_PROXY_HEADER` (for example `x-forwarded-for`, only behind a proxy you control; otherwise the socket address is the client address and any client-supplied address header is discarded), `DASHBOARD_SETUP_TOKEN` (first-run setup). `createAuthentication({ production: true })` refuses a missing or short secret, a non-https base URL and an empty trusted-origin list. Sessions last seven days with a daily sliding refresh, are stored in PostgreSQL, use host-only HttpOnly `SameSite=Lax` cookies (Secure in production) and no cookie cache; revoking a session takes effect on the next request. Passwords need 15 to 128 characters and no composition rules. Rate limits (database-backed): 5 sign-ins and 5 password changes per minute, 3 recovery requests and 5 resets per five minutes per client address; setup attempts are limited in process.

**Routes.** `/api/auth` forwards only an allow-list to Better Auth: sign-in, sign-out, session, list, revoke, revoke others, change password and, only when recovery email is configured, request and reset password. Sign-up, user update and deletion, email change, social and account-linking, verification and everything else answer 404, and are also disabled in the Better Auth configuration. Everything under `/api/admin` requires an administrator (401 without a valid session, 403 for a valid session without the grant), except `bootstrap` (a signed-out browser receives only the sign-in state, the setup state and translations) and the two token-protected setup routes. Public routes are `/api/content/*`, public media, `/health/*` and the static Dashboard shell. Loopback Host, Origin checks and `DASHBOARD_LOCAL_MUTATIONS` remain as extra restrictions; none of them grants identity. A refreshed session cookie is propagated to the browser.

**First administrator.** Setup needs the operator credential (`DASHBOARD_SETUP_TOKEN`) and works only until an administrator exists. A fresh installation creates the project, first locale and administrator together (`POST /api/admin/setup`); an initialized project without an administrator provisions only the account (`POST /api/admin/setup/administrator`) and never touches locales or content. The account is created through Better Auth's own sign-up API on a second, never-mounted instance (so public sign-up stays disabled on the served one) under a PostgreSQL advisory lock, and is then granted in a separate step. The steps commit separately, so this is recoverable, not atomic: if the project exists but the account step failed, the Dashboard offers the administrator form; if a user was created without the grant it has no access and a retry with the same email replaces it; after the grant exists both routes answer 409 and an old token confers nothing. Concurrent attempts serialize on the lock and the unique index admits only one first administrator.

**Recovery.** With a configured sender (`createAuthentication({ sendRecoveryEmail })`; none is configured in the Playground, so the forgot-password screen is not shown and its routes answer 404) recovery uses Better Auth's one-hour token, a generic response that does not reveal whether an account exists, a link built from the fixed base URL (never a caller-supplied redirect, and never logged), and revokes all sessions on reset. Without a sender, a trusted operator runs `printf '%s' "$NEW_PASSWORD" | bun run auth:reset-password you@example.com` with shell access to the database and `BETTER_AUTH_SECRET`; it uses Better Auth's own hashing and revokes the user's sessions.

Future acceptance (Task 4): fresh and upgraded migration, first-administrator provisioning including concurrent and interrupted attempts, sign-in, sign-out, expiry, refresh and revocation, password change and recovery (invalid and expired tokens, session invalidation, no account enumeration), rate limits, CSRF and Origin and forwarded-header spoofing, open-redirect resistance, public sign-up rejection, unauthenticated and unauthorized access to every admin route, the existing editorial journeys as an administrator, public Content API isolation, bundle boundaries, protected-request latency and connection usage, and shutdown.

### Machine credentials (agents, CLI, MCP)

A credential is a Better Auth API key (`@better-auth/api-key` 1.7.29, hashed at rest, always expiring, per-key rate limit of 600 requests a minute) issued by a signed-in administrator under **Account > Access tokens** (or `POST /api/admin/management/v1/credentials`). It acts **as itself**: its principal is `key:<id>`, recorded in activity, revisions and publication as an integration, and it never inherits its issuer's authority, never creates a human session (`enableSessionForAPIKeys` is off) and cannot reach the Dashboard, account, session, setup or credential routes. The issuer is only the owner of the record: deleting the issuer deletes its credentials. There are no fake users, organizations or agent accounts.

- **Lifecycle.** Create (1 to 365 days, explicit permissions, models and locales), list safe metadata (name, prefix, status, issuer, expiry, last use, grants; never the secret or hash), revoke (disables it: verification fails from the next request; work already authorized and in progress is not cancelled). The complete secret is returned once, in the create response, and the Dashboard shows it once and keeps it only in memory. Rotation is create a replacement, switch the tool, revoke the old one.
- **Sending it.** Header `x-api-key` only, never a URL, path or body. A request with both a session cookie and a key is rejected as ambiguous (401); a failed key never falls back to a session. 401 means missing, invalid, expired or revoked; 403 means the credential lacks the permission, model or locale; 429 is the key rate limit. The CLI and local MCP read it from the `TBD_API_KEY` environment variable only and send it to the loopback target only.
- **Permissions** (deny by default, each separate): `schema:read`, `documents:read`, `documents:write` (drafts, including creating variants), `documents:delete` (delete a variant, discard a draft), `publication:publish`, `publication:unpublish`, `revisions:read`, `revisions:restore`, `references:read`, `trash:read`, `trash:write`, `media:read`, `media:write`, `media:delete`, `translation:generate` (sends content to the provider), `configuration:read`, `configuration:write`. Writing never implies publishing.
- **Models and locales are explicit** (`*` or a list; nothing is implied). A model-restricted credential cannot read or write other models and sees only its models in the list. A locale-restricted credential must name a permitted locale on every locale-bearing call, may write only the `localized` scope (Shared fields belong to every locale), and is refused every operation whose result or effect spans locales (localization workspace, lifecycle, revision detail, publish-all, trash, impact, references, configuration). Operations that span models (references, trash, configuration, media usage) need a credential with all models. The model's own locale policy still applies on top.
- **Human-only:** credentials, administrator provisioning, human account and session routes, locale registry and policy mutations, bulk collection changes, Outbox status and recovery, diagnostics, and every Dashboard route. They are marked `human` in the operation table and in OpenAPI.
- **Local MCP.** `tbd mcp` uses the same credential; `--allow-writes` and `--allow-translation` only narrow it (effective access is the credential's access intersected with the startup switches), and the CMS stays authoritative. MCP has no credential tool and never returns the key. Inject it from your secret manager, for example `TBD_API_KEY=$(secret-tool lookup tbd mcp) claude mcp add ...` or the host's environment passthrough; never commit it. `tbd_preview_collection_change` and `tbd_execute_collection_change` are refused to credentials (human-only), and diagnostics are omitted from `tbd_get_project` for credentials.
- **OAuth.** Remote MCP (below) resolves a different principal, a delegated OAuth grant, into the same access shape and reuses this permission vocabulary and the same operation table.

Future acceptance (Task 4), in addition to the lists above: credential creation and one-time disclosure, hashed storage, invalid, expired and revoked credentials, key rate limiting, read-only, draft versus publish separation, model and locale isolation (including relationships, revisions and bulk), human-only refusal and privilege-escalation attempts, concurrent revocation, CLI and MCP interoperability, actor attribution, secret leakage, public Content API isolation and migration integrity (`0026_api_keys`).

### Operations

The application owns infrastructure, migrations and deployment. The CMS runtime never applies migrations, never initializes a project by itself and installs no process signal handlers.

#### Migrations

Migrations live in `apps/playground/migrations` and are applied only by the explicit `bun run db:migrate`. The runner (`migrate()` in `@klnap/database-postgres`, called by `packages/database-postgres/migrate.ts`) holds a session-level advisory lock on one dedicated connection for the whole run. Migrations execute on MikroORM's own pool, so the lock connection is never shared. It waits at most 60 seconds for a competing migration, reports a lost lock connection, and its final unlock must succeed to prove the lock was held throughout. MikroORM runs all pending migrations in one transaction, so a failing migration leaves schema and history unchanged. History lives in `mikro_orm_migrations`.

History before MikroORM is frozen evidence: `meta/_journal.json` and `0000`–`0028` SQL files are never edited and run through the same Migrator as thin wrappers. Migrations created since live in `migrations/orm/*.ts`, extend `Migration` from `@klnap/database-postgres` and are forward-only. **Adopting an existing database:** run `bun run db:migrate` once. A database migrated by the previous tool carries `drizzle.__drizzle_migrations`; the runner checks that it is a strict prefix of the journal, that each recorded hash equals the SHA-256 of the committed SQL file, and that tables created by the adopted migrations exist, then records those names in `mikro_orm_migrations` in one transaction and applies only what remains. Divergent, tampered or incomplete history is refused and nothing is recorded; adoption is repeatable and never replays applied SQL. The legacy ledger is left in place as evidence. Diagnostics report `pending` until an un-adopted database has run the command. Model-owned tables (documents, locales, published copies, revisions, relation tables) are described to MikroORM by `buildEntitySchemas`; framework tables (comments, trash, locale registry, outbox, search, authentication) change only through hand-written migrations. Generated migrations never drop anything (safe mode) and carry no automatic `down`.

`0022_rename_settings_model` renames the `settings` tables to `site_settings` in place, keeping documents, published snapshots, revisions and references. `0023` adds two nullable text columns, and `0024` adds one partial index. All three are additive and unapplied until you run them. A fresh database runs `0000` to `0024` in order; an existing Playground database applies only what its history lacks. Pass `migrations: { folder }` to `postgres()` and diagnostics compares the journal with the recorded history: `up-to-date`, `pending`, `incompatible` (history the manifest does not know, or an older missing entry that would never run) or `unavailable` (no manifest, or unreadable). A successful connection never counts as up to date.

#### Lifecycle

`createRuntime` fails early on invalid configuration, on an unreachable database and with `DATABASE_MIGRATION_ERROR` when a required table or column is missing; apply the migrations and start again. An uninitialized project is a normal state: it starts, reports `project: uninitialized`, and offers the protected first-run setup. `runtime.close()` aborts `runtime.signal` (pass it to `database.outbox.process({ signal })` so shutdown stops claiming new deliveries), then closes the connections this runtime opened (`close()` is safe to call twice). The adapter always creates and owns its own pool; there is no way to hand it a consumer pool, so it never closes one. A delivery in flight at shutdown keeps its lease and is recovered after it expires, so its outcome stays uncertain and the event may be delivered again. The hosting application decides when to call `close()` and registers its own signal handlers, as the Playground server does.

#### Health and diagnostics

`createHealthHandler(() => runtime.ready())` is a framework-independent `Request` handler; the Playground serves `GET /health/live` (the process answers; no dependency is touched) and `GET /health/ready` (the database answers a trivial query and the project registry is readable, within 3 seconds). An uninitialized project is ready, because it is waiting for setup; an absent Outbox, translation adapter or storage adapter never affects readiness. Bodies are only `{"status":"ok"|"ready"|"unavailable"}`, responses are `no-store`, and 503 means not ready. Nothing about hosts, errors or topology is exposed.

`GET /api/admin/management/v1/diagnostics` (`tbd diagnostics`, and inside `tbd_get_project`) is protected by the Management boundary and reports evidence: `database` from a bounded query, `schema` from reading the registry (`incompatible` for a missing table or column), `project`, `migrations`, `storage` and `translation` as wiring only (never probed, never a provider call), and the Outbox queue. `dispatcher` is always `unknown`: a dispatcher is an external process, so only its persisted effects are visible. Every probe is bounded by 3 seconds and read-only.

#### Outbox operations

`GET /outbox` (`tbd outbox status`) returns bounded counts (each stops at 10,000 and says so) of pending, claimed (pending with a held lease), accepted, skipped, rejected and exhausted deliveries, plus the age of the oldest due delivery. It reads persisted rows and says nothing about whether a worker runs; diagnostics marks the Outbox `degraded` when terminal failures exist or due deliveries are older than 10 minutes. `GET /outbox/failures` (`tbd outbox failures`) pages terminal deliveries without payloads (event id, target, type, subject, attempts, last outcome, safe error code, HTTP status). `POST /outbox/retry` (`tbd outbox retry --id ... --target ...`) requeues one `rejected` or `exhausted` delivery in a single guarded statement: an active or successful delivery is never touched, the event identity is kept (receivers deduplicate on source and id), attempts restart at zero for a fresh budget of eight, and the normal lease and backoff rules apply. It may deliver the event again; delivery is at least once, never exactly once. Retention is unchanged: pending and leased deliveries are never pruned, completed ones after 30 days, terminal failures after 90. There is no purge or replay tool. Retry is not exposed through MCP.

#### Logging

Pass `logger` to `createRuntime` (for example `jsonLogger()`, one JSON object per line on stderr) and to `postgres({ outbox: { logger } })`. Entries carry `level`, `component`, `event`, safe `code`, `requestId` and `durationMs`, plus ids and targets, never payloads, documents, secrets, authorization headers or connection strings. The CMS is silent without a logger. The Management API gives every request a server-generated `X-Request-Id` (a caller-supplied value is ignored), includes it in 500 bodies and logs failures with it and stack frames only; the Content API already returns its own request id. Observability products are the application's choice: a logger is a plain function.

#### Deployment contract

Provide, per environment: `DATABASE_URL` (PostgreSQL, a dedicated database), the application's runtime configuration, any storage adapters (the local filesystem storage is for development and does not survive an ephemeral filesystem), and the Outbox target secrets. Order of operations: run migrations, start the application, call the protected first-run setup once, point the platform probes at `/health/live` and `/health/ready`, and run the Outbox processor from a trusted worker or scheduled job. Each process holds a pool of at most `maxConnections` connections; size it against PostgreSQL's limit across instances, and use a pooler in transaction mode only if it preserves the session settings the adapter sets with `SET LOCAL`. Serverless and multi-instance hosting need an external pooler and have not been run; do not assume them. A frontend deployed separately receives cache invalidation through the signed webhook described above, and several frontend instances or a CDN need their own invalidation fan-out. The Management API requires an administrator session; the CLI and MCP stay unusable until scoped agent credentials exist.

#### Backup and restoration

A backup is four separate things, and configuration export is none of them: the PostgreSQL database, the media storage, the application's configuration and secrets, and the migration files that match the schema.

- **Database:** use native tools, for example `pg_dump --format=custom --file cms.dump "$DATABASE_URL"` (or the provider's snapshot facility) and verify with `pg_restore --list cms.dump`. Restore with a `pg_restore` of the same or a newer major version. The dump contains the Outbox tables, the migration history and the locale registry.
- **Media:** documents reference assets by immutable storage key, so back up the storage (the object store or the local directory) at nearly the same time as the database. After restoring, run `runtime.media.reconcile` to find objects missing from storage or unknown to the database; staged or pending cleanups finish through it.
- **Configuration and secrets:** keep the runtime configuration, `DATABASE_URL`, Outbox target secrets, cursor secret and setup token in your secret manager; they are not in the database. `tbd config export` captures only locales and locale policies and is a useful extra, not a backup.
- **Migrations:** restore a dump only with the migration files of that schema version; run `bun run db:migrate` afterwards if newer migrations exist.

Restore into a new, isolated environment first: create an empty database, `pg_restore` into it, point a non-production runtime at it with the Outbox targets disabled or pointed at a sink, check `diagnostics` (schema `available`, migrations `up-to-date`), reconcile media, then verify content, locales and publication state through the Management API. Restored Outbox rows that were pending or leased at backup time will be delivered again, and rows delivered after the backup but before the failure are lost from history; receivers deduplicate on source and event id, and frontends should treat invalidation as idempotent. Resume the processor only after verification, and expect a burst. A dump is consistent for the database alone: it is not point-in-time consistent with media storage or with already-delivered webhooks. Do not run restore against a database that serves traffic; replace an installation by switching to the verified copy.

Deferred acceptance (Task 4), in addition to the lists above: fresh PostgreSQL install and the supported upgrade path, `db:generate` correctness, migration locking under concurrency and failure cleanup, startup failures, health and readiness during a database outage and recovery, diagnostics states, Outbox backlog, terminal failures and safe retry, concurrent claims and dispatcher shutdown, native backup and isolated restore, media consistency, restored Outbox behavior, and sensitive-data isolation. Existing `i18n:check` findings, MCP protocol interoperability, production package builds and exports, the Next.js production build and live Outbox delivery remain deferred.

### Local MCP server and Agent Skill

`tbd mcp` serves the Management API to MCP hosts over stdio (official `@modelcontextprotocol/server` 2.4.0). It is a thin client: one fixed `--url` (loopback only, redirects refused), no CMS runtime, no database connection, no extra HTTP server, and no tool that takes a target or URL. Protocol messages are the only thing on stdout; diagnostics go to stderr; it exits when stdin closes or on SIGINT/SIGTERM, and host cancellation aborts the in-flight request. The CLI and the server share `apps/playground/management-client.ts` (target validation, bounded requests, timeouts, unknown-outcome handling), and tool inputs reuse `managementInputSchemas` through `@klnap/cms/management-contracts`.

It starts **read-only**. `--allow-writes` registers the state-changing tools and `--allow-translation` registers `tbd_translate`; tools that are not enabled are not advertised. These switches add to, never replace, the server's own checks (`DASHBOARD_LOCAL_MUTATIONS`, origin checks, production refusal). Local stdio is not authentication, and tool annotations are hints, not authorization.

- **Read:** `tbd_get_project`, `tbd_list_models`, `tbd_get_model`, `tbd_list_locales`, `tbd_list_documents`, `tbd_get_document`, `tbd_get_singleton`, `tbd_inspect_document`, `tbd_get_references`, `tbd_preview_impact`, `tbd_get_revisions`, `tbd_list_trash`, `tbd_list_media`, `tbd_get_media`, `tbd_export_configuration`, `tbd_plan_configuration`, `tbd_preview_collection_change`.
- **Write (`--allow-writes`):** `tbd_create_document`, `tbd_update_document`, `tbd_save_singleton`, `tbd_create_locale_variant`, `tbd_delete_locale_variant`, `tbd_publish`, `tbd_publish_all_locales`, `tbd_unpublish`, `tbd_discard_draft`, `tbd_trash_document`, `tbd_restore_trashed_document`, `tbd_restore_revision`, `tbd_execute_collection_change`, `tbd_update_media_metadata`, `tbd_delete_media`, `tbd_apply_configuration`. Publication, unpublishing, discarding and Trash are separate explicit tools; destructive ones carry `destructiveHint`.
- **Translation (`--allow-translation`):** `tbd_translate` (field, document or missing). It is annotated as open-world and not read-only because it sends content to your provider; it saves nothing.

Results are structured (`structuredContent` plus a JSON text block, capped at 400,000 characters). Failures return `isError` with `code`, `status`, `outcomeUnknown`, `retrySafe` and a hint. An unknown mutation outcome is never retried, a 409 is never overwritten, and a plan is never regenerated automatically. Not exposed: permanent deletion, locale registry mutations (use configuration or `tbd locales`), arbitrary HTTP, files or SQL, and binary media transfer (use `tbd media upload` / `tbd media download`; base64 media is deliberately avoided). Response schemas are documented in `docs/management-openapi.json`; the MCP output schema only asserts the `contractVersion` envelope.

Current development invocation (the package is unpublished; a package-distributed command will replace the path later):

```sh
# Claude Code (project scope writes .mcp.json)
claude mcp add --scope project --transport stdio tbd-cms -- bun --cwd /path/to/TBD-CMS/apps/playground cli.ts mcp --url http://127.0.0.1:4173
# add --allow-writes and/or --allow-translation after `mcp` to enable those tools
```

```toml
# Codex: ~/.codex/config.toml (or a trusted project's .codex/config.toml)
[mcp_servers.tbd-cms]
command = "bun"
args = ["--cwd", "/path/to/TBD-CMS/apps/playground", "cli.ts", "mcp", "--url", "http://127.0.0.1:4173"]
```

Any other MCP host: run `bun cli.ts mcp --url http://127.0.0.1:<port>` from `apps/playground` as a stdio server. The CMS package must be built (`bun run build`) so `@klnap/cms/management-contracts` resolves. Nothing here modifies a global agent configuration.

The consumer Agent Skill is `skills/tbd-cms/SKILL.md` (Agent Skills format). It teaches discovery, locales, drafts versus published, version conflicts, explicit publication, impact tokens, recovery, configuration and both translation paths. Install it by copying or symlinking the `skills/tbd-cms` directory into your agent's skills directory (for example `.claude/skills/` for Claude Code); it is separate from this repository's `AGENTS.md`. A future authenticated Remote MCP will reuse the same tool registration and client boundary behind Better Auth and scoped agent credentials; none of that exists yet.

Future acceptance (Task 4): protocol negotiation and tool discovery over real stdio, input and output validation, Codex and Claude Code interoperability, expected-version conflicts, publication, configuration plan and apply, translation, protected recovery, request cancellation and timeouts, shutdown on stdin close, oversized results, invalid or non-loopback targets, read-only versus opt-in modes, production refusal, skill discoverability, and agent task success without database access.

### Remote MCP and OAuth (optional)

Remote MCP serves the same semantic tools as the local server over HTTP to OAuth clients. It is **off unless configured**: without it there is no endpoint, no OAuth route, no discovery document, no signing key and no OAuth table is used, and the Admin, Content API, CLI and local MCP behave as before. Better Auth authenticates (official `@better-auth/mcp` 1.7.29, which is the OAuth provider, with the JWT plugin; `@better-auth/oauth-provider` 1.7.29 is its dependency), TBD authorizes, and the Core is untouched. Implementation ownership: OAuth, token verification, grant resolution and consent live in `@klnap/database-postgres/authentication` (`remote` option, optional peers `@better-auth/mcp` and `@better-auth/oauth-provider`), the tools and the endpoint in `@klnap/cms-mcp` (shared with the stdio server; optional peer `@modelcontextprotocol/server`), and the Playground only composes them (`packages/http/src/remote-mcp.ts`).

**Enable it.** Apply migration `0027_oauth_mcp` (after 0023 to 0026) and set `REMOTE_MCP_URL` to the canonical endpoint on the application's origin, for example `http://127.0.0.1:4173/mcp` (the Playground serves loopback only). Programmatic: `createAuthentication({ ..., remote: { resource, permissions?, accessTokenSeconds?, refreshTokenDays? } })`, then `createRemoteMcpEndpoint({ protect: auth.remote.protect, callFor, allowedHosts, allowWrites })`. Invalid configuration throws: the resource must share the base URL's origin, be a path (not `/`), carry no query, fragment or credentials and be https in production (http only on loopback). Issuer and resource are never inferred from request headers. `remote.permissions` is the installation policy (default: all 17 except `configuration:write`); access tokens last 15 minutes by default (60 to 3600 s) and refresh tokens 14 days (1 to 90), rotated on every use with no reuse window (`refreshTokenReuseInterval: 0`), authorization codes 60 seconds, PKCE (S256) required.

**Endpoints.** `POST /mcp` (the SDK's stateless web-standard handler, no session, no stored state; `GET` is answered 405). Discovery: `/.well-known/oauth-protected-resource/mcp` (RFC 9728, `resource` is the canonical URL, `authorization_servers` the issuer) and `/.well-known/oauth-authorization-server/api/auth` (RFC 8414, issuer `<origin>/api/auth`). `/api/auth` additionally allows only `GET /oauth2/authorize`, `POST /oauth2/token`, `POST /oauth2/revoke` and `GET /jwks` (public keys); every other provider route (client CRUD, consent, introspection, userinfo, dynamic registration, `/token`, `/sign-jwt`) answers 404. Supported protocol versions are the SDK's: MCP 2026-07-28 and, through its stateless compatibility mode, 2025-era Streamable HTTP clients (POST only). No standalone SSE, WebSocket or session store exists.

**Clients.** Registration is administrator-only: **Account > Connected applications > Register application** (or `POST /api/admin/management/v1/applications`) creates a public client (authorization code and refresh token, PKCE, no secret) with exact redirect URIs (https, or http on localhost; loopback ports follow the provider's standard loopback rule). Registration confers no access. Anonymous Dynamic Client Registration is disabled and not advertised. **Client ID Metadata Documents (CIMD) are disabled and not advertised**: Better Auth's documented safe transport (`@better-auth/cimd/node`, DNS pinning) is a Node `https` transport and has not been established on Bun, and a DNS check followed by an ordinary fetch would permit DNS rebinding, so it is not used. Consequence: hosts that can only register through DCR or CIMD cannot connect today; hosts that accept a pre-registered client ID can. Client names are untrusted text shown as plain text next to the redirect host, and logos are never fetched.

**Consent.** `/api/auth/oauth2/authorize` sends the browser to sign-in (the Dashboard resumes the request after sign-in) and then to `/dashboard/oauth/consent`. The screen shows the application, where it returns the browser and exactly the permissions it requested (with publishing, deleting, restoring and translation marked consequential). Reading is preselected and writing never is; the administrator picks the models and locales (nothing is preselected) and whether it may stay connected through refresh tokens, then approves or denies. The server, not the browser, determines the request: it verifies the signed, expiring authorization query, requires the request's `resource` to be this server, and grants the intersection of requested, selected and installation-allowed permissions. Consent is a same-origin, JSON-only, Origin-checked administrator call and is available even in read-only mode (it changes no content).

**Grant and verification.** The authoritative grant is `auth.mcp_grant` (permissions, models, locales, offline flag; one row per administrator and client), written before the provider records consent and restored if that fails. Every MCP request: (1) Better Auth verifies the bearer JWT (signature, issuer, audience equal to the canonical resource, expiry, authorized party); session tokens, ID tokens, other-audience tokens and API keys fail here; browser cookies are never consulted, tokens in URLs are never read; (2) the live grant is resolved: effective permissions are the token scopes ∩ the persisted grant ∩ the installation policy, requiring the consent row, an enabled client and the consenting administrator's **current** administrator grant. A missing grant answers 401 with the discovery challenge; a deauthorized administrator, 403. The principal is `delegated`, with actor `grant:<client id>:<user id>` recorded as an integration, so actions are attributable to the application and the administrator who authorized it, never to the human alone.

**Revocation.** Removing an application (Account or `DELETE /api/admin/management/v1/applications/{id}`) deletes its client, consents, grants and refresh tokens in one statement. Its next request is refused immediately because the grant is checked on every request, not trusted from the token; no new token can be issued. Requests already running are not cancelled. A removed administrator grant has the same immediate effect on delegated grants and on API keys that administrator issued (credentials do not outlive their issuer's authority). Access tokens themselves stay cryptographically valid until expiry (15 minutes) but are useless without the grant.

**Authorization and exposure.** Delegated calls go through the same Management API gate and operation table as API keys, in-process: the server registers the very `Request` object it builds as trusted for the verified principal, so no header, cookie or body can name one, and no token is forwarded anywhere. Model and locale restrictions, Shared-field protection, all-locale and all-model rules and human-only operations apply unchanged. Delegated grants never reach credentials, provisioning, account, locale registry or policy mutations, Outbox, diagnostics or Dashboard routes. Tools are those of the local server minus the three that need an administrator (`tbd_preview_collection_change`, `tbd_execute_collection_change`, `tbd_apply_configuration`), registered by the grant (write tools only with a write permission and when the installation allows mutations; `tbd_translate` only with `translation:generate`). Visibility is a convenience; each call is authorized independently. No binary upload or download, filesystem, HTTP, SQL or shell tool exists. Bounds: 256 KiB request bodies, 400,000-character results, 120 s per request (cancellation propagates), 600 requests a minute per grant (in-process, per instance), exact `Host` allow-list, and any `Origin` header is rejected (browser-based clients are not supported). Ambiguous mutation outcomes are reported as unknown and never retried, as in the local server.

**Client setup (documented intended compatibility; no host was exercised).** Verified against the vendors' current documentation, not against this server: Claude Code `claude mcp add --transport http tbd-cms http://127.0.0.1:4173/mcp` then sign in through `/mcp` (optionally `--client-id` and `--callback-port` with a client you registered, whose redirect URI must be registered here); Codex `[mcp_servers.tbd-cms]` with `url = "http://127.0.0.1:4173/mcp"` then `codex mcp login tbd-cms` (a pre-registered client uses `codex mcp add --oauth-client-id`, and the callback URL it prints must be registered); ChatGPT custom connectors need a public HTTPS endpoint and document CIMD, DCR or predefined clients, so they cannot use this server until a safe CIMD transport or approved DCR exists; any other standards-compliant client needs a pre-registered public client and PKCE. The Playground refuses non-loopback `Host` values on `/api/admin` and `/api/auth`, so authorization works from the same machine only; a product host that mounts these modules defines its own Host and TLS policy: terminate TLS at the proxy, forward the canonical `Host`, set `AUTH_BASE_URL` and `REMOTE_MCP_URL` to the public URLs and list the public host in `allowedHosts`. Rotate the signing keys by deleting a `jwks` row only after tokens signed with it expired.

**Limits.** No multi-instance, serverless or restored-database acceptance exists (the grant check is database-backed, the per-grant limiter is per process, a restored database restores grants and keys). Relation values written by a restricted grant may name documents in unauthorized models; no content is returned. Actor records hold `grant:<client>:<user>`, not display names.

Future acceptance (Task 4): migration 0027 fresh and upgrade; discovery documents and challenge; client registration and redirect validation; PKCE enforcement; sign-in resume; consent, denial, scope escalation and tampered or expired queries; token issuance and expiry; refresh rotation and reuse rejection; wrong issuer and audience, session JWT and ID token rejection; revocation and administrator deauthorization (including in-flight requests); model, locale and indirect resource isolation; human-only refusal; publication and translation separation; protocol negotiation for both eras; cancellation, response limits, rate limiting, Host and Origin handling; multiple instances and proxy deployment; secret isolation and log review; actor attribution; Claude, Codex and ChatGPT interoperability; local MCP, CLI and public Content API unaffected.

### Translation (optional)

Translation is an optional, provider-neutral capability. Without an adapter the CMS works exactly as before: translation controls are absent, `GET /translation` reports `available: false`, and nothing fails at startup. An external agent can always translate on its own: read the schema (`models inspect`), read source and target content (`documents get`/`documents localization`), and write the target through the ordinary guarded `documents update --scope localized`.

You provide the adapter in server configuration. It receives bounded text units and returns text; it never writes to the CMS, and its credentials never leave your server code (they are not part of schema discovery, Management responses, diagnostics, configuration exports or the Dashboard bundle).

```ts
import type { Config, TranslationAdapter } from '@klnap/cms'

// Skeleton for a service you operate. The request and response shape of that service is yours to define.
const adapter: TranslationAdapter = {
  async translate({ sourceLocale, targetLocale, units, signal }) {
    const response = await fetch(process.env.TRANSLATION_ENDPOINT!, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.TRANSLATION_TOKEN}` },
      body: JSON.stringify({ from: sourceLocale, to: targetLocale, texts: units.map(({ id, text, context }) => ({ id, text, context })) }),
    })
    if (!response.ok) throw new Error(`provider returned ${response.status}`)
    const { texts } = await response.json() as { texts: { id: string; text: string }[] }
    return { units: texts }
  },
}

export const config: Config = { /* … */ translation: { adapter, timeoutMs: 30_000 } }
```

The provider may receive editorial content, including unpublished drafts, whenever someone explicitly requests a translation, and each request may be billed. Retention, privacy and residency are decisions of the application developer; external translation is not private by default. `context` is the surrounding paragraph of a Rich Text fragment and is data, not an instruction. Full payloads are not logged, and a failure reports only its kind, never the provider's message.

- **Modes:** `translateField` (one field), `translateDocument` (every eligible field) and `translateMissing` (only values missing from the target). Each takes an explicit source and target locale that must both be registered, distinct and allowed by the model's locale policy. Nothing creates locales, widens a policy, creates a variant or publishes. A missing target variant must first be created with `documents locales create`.
- **Eligibility** is schema-driven: localized `text`, `textarea` and `richText` fields, and the same inside localized groups, arrays and blocks. Shared fields, unique fields, a field named `slug` and fields with `admin: { translate: false }` are never translated; numbers, dates, selects, links, relationships, media and JSON are copied or skipped, never sent. `assetUsage` and `json` are reported as `unsupported`.
- **Structure:** text is extracted into units, translated, and put back into a copy of the source structure. Array item IDs, block IDs and types, Rich Text node types, marks, link and reference attributes and node IDs are preserved; code blocks and code-marked text are not translated; heading anchors are copied unchanged, so internal `#fragment` links keep resolving in the target (the anchors stay in the source language). Provider output is validated: the unit IDs must match exactly, with no missing, extra or duplicate unit, and each text must be non-empty and bounded.
- **Existing values:** meaningful target content is kept (`existing-target`) unless the explicit replace option is used. Missing means blank text, an empty Rich Text document or an empty list; `0` or `false` is never treated as missing.
- **Bounds:** defaults of 100 units and 20,000 characters per provider call, at most 10 calls and 200,000 characters per operation, 60 s per call and a 120 s deadline for the whole operation, all set through `translation`. An operation needing more calls is rejected before any call. Calls run one after another, hold no database transaction or lock, and are never retried. Cancellation is passed to the adapter as a signal and is best effort.
- **Stale protection:** the suggestion records the document `version`. After the provider returns, the CMS re-reads the document and rejects the result with 409 if the touched source or target values changed. Saving then goes through the usual guarded update (`scope: localized`, `expectedVersion: suggestion.version`).

Interfaces: `runtime.translation.translateField/translateDocument/translateMissing/status`, `GET /translation` and `POST /models/{model}/documents/{id}/translation/{field|document|missing}` on the Management API (generation is a POST under the mutation switch, because it transmits content and may cost money), and `tbd translation status|field|document|missing`. The CLI returns the suggestion and saves nothing:

```sh
tbd translation missing pages doc_... --from pl --to en --output suggestion.json --url http://127.0.0.1:4173
tbd documents update pages doc_... --file values.json --scope localized --locale en --version 7 --url http://127.0.0.1:4173
```

In the Dashboard, a localized text field's menu offers **Translate from another locale** and the localization workspace offers **Translate…**, a review dialog with per-field source, current and proposed text. Both apply accepted values to the unsaved editor state only. Unsaved edits to the source or target block the request (save first), a late response is applied only to the exact field state it was requested for, and saving and publishing remain separate explicit actions. The Published perspective stays read-only. Dashboard translation needs local mutations enabled.

Known limits: field translation is offered for top-level localized fields; fields inside a group are translated through document translation. Arrays, blocks and Rich Text are replaced as a whole when replacement is chosen, because there is no safe item-level correspondence between locales.

### Declarative configuration: export, plan, apply

Runtime configuration is database-backed and stays administrator-editable. A configuration file is an explicit input, never a second authority: nothing reconciles the database against it. The format (JSON, `"version": 1`) manages only registered locales and their metadata, the global default locale, and per-model locale policies. Content schemas, documents, publication, revisions, media, users, credentials, environment and Saved Views are out of scope.

```json
{
  "version": 1,
  "localization": {
    "defaultLocale": "pl",
    "locales": [{ "code": "pl", "label": "Polish" }, { "code": "en" }, { "code": "de", "label": "German" }]
  },
  "models": {
    "pages": { "locales": { "mode": "selected", "locales": ["pl", "en"] } },
    "museum-objects": { "locales": { "mode": "all" } }
  }
}
```

```sh
tbd config export --output museum.json --url http://127.0.0.1:4173
tbd config plan --file museum.json --output plan.json --url http://127.0.0.1:4173
tbd config apply --file plan.json --url http://127.0.0.1:4173
```

- **Ownership:** only values present in the file are managed. An absent locale, default or model policy is preserved; omission never deletes or resets. `"mode": "all"` resets a model to dynamic All and is never expanded to a list. Selected replaces the model's set. Omitted locale metadata is preserved on an existing locale and inferred for a new one; `"flag": null` explicitly clears a registered flag. Locale deletion is not part of apply; use `locales delete`.
- **Export** (`GET /configuration`, `runtime.project.exportConfiguration()`) reads one transaction snapshot and returns every locale (sorted by code), the default, and every localized model's policy (sorted by ID), without timestamps or identities, so Git diffs show real changes.
- **Plan** (`POST /configuration/plan`, `planConfiguration()`) is read-only and stores nothing. It orders changes by domain invariants: register locales, update metadata, change the default, then model policies, so a policy or default may name a locale registered earlier in the same plan. Unknown or non-localized models, unregistered locales and policies that would exclude a locale with protected data are reported as `blockers` and the plan is not `eligible`. A plan is bound to the target by project name and `initializedAt`; that is the only installation identity the project has, so it is not a globally unique key.
- **Apply** (`POST /configuration/apply`, `applyConfiguration()`) treats the plan as untrusted. It rejects a plan whose `digest` no longer matches (hand edits), takes the project lock, checks the target, recomputes the changes from the embedded configuration and the current state, and rejects with 409 unless they equal the planned ones. Each planned change records the value it expects, so a concurrent administrator edit of any resource the plan touches, or of one it left unchanged, forces a new plan. The recomputed changes then run through the same project operations as the locale endpoints inside one transaction, with their locks, protected-locale checks and Outbox events; any failure rolls back everything. An unchanged plan returns `no-op` and writes nothing. Apply never publishes, translates, creates variants or rewrites documents. Lost responses are not retried: export and plan again.
- An uninitialized project is rejected; use the protected first-run setup, which still selects the first locale.
- Planning is read-only, so it stays available when `DASHBOARD_LOCAL_MUTATIONS=0`. All three operations share the local development boundary described above and need the future authentication layer before any production exposure.

Future acceptance (Task 4) should verify against the database: deterministic repeated export, portability between two installations, no-op plans writing nothing, rollback with no committed Outbox event after an induced mid-plan failure, stale plans under concurrent administrator and document edits, protected-locale rejection, CLI file behavior, and OpenAPI correspondence.

`--url` is required unless `TBD_CMS_URL` is set and must be an explicit `http://127.0.0.1:<port>` origin. The CLI has no database access and does not start another CMS runtime. It emits JSON results to stdout and structured diagnostics to stderr. JSON input is limited to 1 MiB; uploads stream a file of at most 100 MiB and downloads stream to `--out` through a temporary file, with a 1 GiB limit. It does not retry conflicts and reports a transport failure during a mutation as an unknown outcome. Inspect the resource before retrying. It never prompts, and `--file -` accepts piped JSON but refuses an interactive terminal.

This CLI and HTTP surface target only the explicitly local Playground, require an administrator session or a scoped machine credential (`TBD_API_KEY`), which binds loopback, restricts the dedicated local database, refuses production mode, and honors `DASHBOARD_LOCAL_MUTATIONS=0`. They are not authenticated production Management API access. Do not expose them over a network or treat loopback and same-origin checks as user or agent authentication. Production CLI, integrations, and MCP require the future Authentication and access-control boundary. The Content API remains the separate published-content delivery interface. See [the management and schema discovery contract](docs/architecture/foundation.md#operations-engine-and-local-api).

Models opt in to lifecycle with `publishing: true`. Such models accept incomplete but well-shaped drafts, expose `stage: 'draft' | 'published'` on reads, and require `expectedVersion` on mutations of existing documents. `publish`, `unpublish`, `discardDraft`, `findRevisions`, `findRevision`, and `restoreRevision` operate through the same Operations Engine. Each revision has a stable `rev_…` ID and immutable snapshot; restore changes only working state. First publication initializes shared values; later locale publication excludes shared changes unless `includeShared: true` is explicit. Published projections and revision records are written transactionally. Public content hooks run only after the outer transaction commits.

## Content API

`@klnap/cms` exposes the framework-independent Content API through `runtime.content.query`. The exported `createContentRequestHandler(runtime.content)` accepts a standard `Request` and returns a `Response`. The Playground mounts it with Hono as `GET` or `POST /api/content/v1/query`. It does not expose `runtime.api` or accept Local API operations. The Playground example is bound to loopback and is for local development.

Enable models and fields deliberately. A model must set `content.public: true`, and every field the Content API may return, filter, sort, search, or traverse must opt in separately. New fields remain private by default. Field capabilities are explicit.

```ts
import type { Collection, Config, Singleton } from '@klnap/cms'

const Articles: Collection = {
  id: 'articles',
  content: { public: true },
  publishing: true,
  search: { fields: ['title', 'slug'] },
  fields: [
    { name: 'title', type: 'text', content: { public: true, search: true, sort: true, filter: ['equals', 'contains', 'startsWith'] } },
    { name: 'slug', type: 'text', content: { public: true, search: true, sort: true, filter: ['equals'] } },
    { name: 'excerpt', type: 'textarea', content: { public: true, search: true } },
    { name: 'category', type: 'relationship', relationTo: 'categories', content: { public: true } },
  ],
}

const Categories: Collection = {
  id: 'categories',
  content: { public: true },
  fields: [{ name: 'name', type: 'text', content: { public: true } }],
}

const SiteSettings: Singleton = {
  id: 'settings',
  singleton: true,
  content: { public: true },
  fields: [{ name: 'siteName', type: 'text', content: { public: true } }],
}

const cursorSecret = process.env.CONTENT_CURSOR_SECRET
if (!cursorSecret || Buffer.byteLength(cursorSecret) < 32) {
  throw new Error('CONTENT_CURSOR_SECRET must contain at least 32 bytes.')
}

const config = {
  models: [Articles, Categories, SiteSettings],
  // Keep the secret outside source control and provide it only to server runtimes.
  contentAPI: { cursorSecret },
} satisfies Config
```

Nested groups, arrays, blocks, and relationship targets need explicit visibility at each selected level. `filter`, `sort`, and `search` grants do not make a field public by themselves. Rich Text is returned as structured framework-independent JSON after the configured public projection. Public asset projections use the configured delivery policy described below.

### HTTP query format

POST accepts up to 64 KiB of JSON. GET accepts a single `query` parameter and bounds the complete URL to 8 KiB. Both use the same validated request format and query execution.

```sh
curl -sS http://127.0.0.1:4173/api/content/v1/query \
  -H 'content-type: application/json' \
  --data '{"collection":"articles","locale":"pl","where":{"slug":{"equals":"nowosci"}},"select":{"title":true,"slug":true,"excerpt":true}}'
```

The HTTP operations are `find` (the default for `collection`), `findOne`, `findById`, `singleton` (the default for `singleton`), and `count`. `findOne` returns `null` when there is no match and reports a stable error if more than one eligible record matches. `findById` uses a logical document ID. A missing singleton returns `null`. Counts use the same publication, locale, visibility, filter, and search rules as `find`.

```json
{
  "collection": "articles",
  "locale": "pl",
  "where": { "slug": { "equals": "nowosci" } },
  "select": {
    "title": true,
    "slug": true,
    "category": { "id": true, "name": true }
  },
  "pagination": { "mode": "page", "page": 1, "limit": 24, "includeTotal": true }
}
```

`select` is one top-level object. `true` returns a field's safe public form. Nested selection expands only the named public fields. An unexpanded relationship returns a minimal reference. Explicit nested relationship objects can request a target projection. Structured groups, arrays, and blocks preserve their public shape and order. The API omits internal row IDs and retains public block type discriminators. Each Rich Text field is bounded to 512 KiB and 10,000 nodes per projected value; oversized values return an explicit query-limit error rather than a partial document. Rich Text removes editorial IDs, checks CMS identity links against visible targets, and keeps only supported node and mark types and their public attributes. Module features may declare `publicContent.nodes` and `publicContent.marks` with scalar attribute allowlists. The `$where`, `$sort`, and `$limit` directives constrain an expanded to-many relationship per parent. Relationships use the field’s declared target model. `$on` selects block-specific public projections. A relationship that can target different models has no current domain or PostgreSQL mapping.

Filtering supports schema-authorized typed operators such as `equals`, `notEquals`, `in`, `contains`, `startsWith`, `endsWith`, comparisons, `exists`, and logical `and`, `or`, `not`. Null matches only through equality and membership; `exists: false` means null or absent, while `exists: true` means non-null. Sibling field conditions are combined with AND. Nested arrays and to-many relationships use `some`, `none`, or `every`; empty eligible sets yield false, true, and true respectively. A conjunction inside one quantifier applies to the same item. An opted-in singular relationship accepts nested target predicates or logical identity comparisons against visible references. Links, media, Rich Text, and arbitrary JSON are projection-only for filtering. Sorting names public sortable scalar fields or group paths and allows a leading `-` for descending order. Unknown, unsupported, or unauthorized paths and operators are errors. Query strings and identifiers are validated and values are parameterized by the PostgreSQL adapter. Date filters use valid `YYYY-MM-DD`; date-time filters require an ISO timestamp with an explicit timezone.

### Pagination and search

Page pagination returns `items` and `pageInfo`. The default page is 1 with a limit of 20; page mode permits offsets up to 100,000 rows, while a requested limit cannot exceed 100. Sorting is stable, with the logical document ID as the final tie-breaker. Null sort values come last. Exact counts are opt-in. Exact `total` and `totalPages` are present only when `includeTotal` is true. Without an exact total, a bounded lookahead determines `hasNextPage`. Cursor pagination is keyset-based and returns an opaque, signed `nextCursor`; a terminal page returns `null`.

```json
{ "collection": "articles", "sort": ["title", "slug"], "pagination": { "mode": "cursor", "limit": 30 } }
```

Supply a stable server-only `contentAPI.cursorSecret` of at least 32 bytes to enable cursor pagination. A cursor is bound to the originating model, locale, filters, search, sort, perspective, and visibility. Rotating the key invalidates previously issued cursors. Concurrent writes between pages can change later results. The API does not claim a cross-request snapshot.

Search uses page mode. Cursor mode is rejected when combined with search. Search uses the PostgreSQL Global Search normalization and matching foundation, scoped to only fields explicitly marked searchable and visible to the Content API. Search combines with `where` before ranking and pagination. If search projection provisioning is incomplete or unavailable, the request returns a structured error. Follow the existing [PostgreSQL Global Search setup](docs/architecture/foundation.md#postgresql-global-search) before enabling public search. An explicitly empty or punctuation-only search returns no matches; it never becomes an unfiltered collection query. Without an explicit sort, relevance is primary and logical ID breaks ties. Explicit sort replaces relevance ordering. Cursor pagination with search is rejected until a relevance keyset contract is available.

```sh
curl -sS http://127.0.0.1:4173/api/content/v1/query \
  -H 'content-type: application/json' \
  --data '{"collection":"articles","locale":"pl","search":"nowosci","where":{"slug":{"equals":"nowosci"}},"select":{"title":true,"slug":true},"pagination":{"mode":"page","page":1,"limit":20}}'
```

To continue a cursor query, send the same model, locale, filters, and sort with `pagination.after` set to the prior response's `pageInfo.nextCursor`. The opaque cursor is bound to those inputs and the configured visibility context; do not edit or decode it.

### Composite queries and localization

Composite queries execute multiple operations in one HTTP request. POST is the preferred method for larger requests. The same query object is accepted by GET within its URL limit. Keys are preserved as response properties. Each subquery uses the same operations and projection contract; it can override the inherited locale.

```json
{
  "locale": "pl",
  "queries": {
    "settings": { "singleton": "settings" },
    "article": { "operation": "findOne", "collection": "articles", "where": { "slug": { "equals": "nowosci" } }, "select": { "title": true, "content": true } },
    "pages": { "collection": "pages", "select": { "title": true, "path": true }, "pagination": { "mode": "page", "page": 1, "limit": 12 } },
    "totalArticles": { "operation": "count", "collection": "articles" }
  }
}
```

Localized models use the persisted global default locale when a locale is omitted, provided that locale is effective for the requested model. If a Selected policy excludes the global default, the caller must request an applicable locale explicitly; the API does not choose the first selected language or add a per-model fallback. Explicit locale identifiers must be registered and permitted by the model policy. Reads do not fall back to another locale or materialize translations. Shared fields are read once with the selected locale representation. Non-localized models ignore the locale for their own representation and carry it into traversal of localized targets, whose own model policy still applies. `draft` defaults to `false` and reads the actual published representation for publishing-enabled models. Non-versioned public models use their current stored representation.

`GET /api/content/v1/localization` provides public, non-sensitive discovery as `{ defaultLocale, locales: [{ code, label, direction }], models: [{ model, locales }] }` and uses `Cache-Control: no-store`. The model list includes public models only and reports effective locales, not document availability or publication state. It does not expose unpublished content or administrative policy operations. Consumers may dynamically discover locales or maintain a developer-controlled frontend locale set. The consumer owns routes, interface translations, SEO, sitemaps, and whether a registered locale is exposed. Registered locales, model-effective locales, published document variants, and frontend-supported locales are distinct. Locale registry and public model-policy changes emit the existing `tbd.cms.localization.changed.v1` Outbox event when PostgreSQL Outbox delivery is configured; private model policies do not disclose their model IDs through this public event. Consumers should invalidate locale/model metadata and distinguish queries that explicitly selected a locale from acquisitions that used the global default; a model-policy change does not imply that every document changed.

The bundled HTTP handler always refuses `draft: true`. Request JSON, cookies, and headers cannot grant draft access. The runtime exposes a trusted server-only context for future verified Preview grants. This transport sends `Cache-Control: private, no-store` for every response. The handler emits no CORS allow headers. Put explicit origin policy at the deployment boundary when cross-origin websites need access, and do not enable credentialed wildcard CORS.

Errors use `application/problem+json` with `status`, stable `code`, safe `detail`, and a request ID. Validation and limit failures may include `path`, `limit`, and a Composite Query key. Errors are not converted to missing documents or empty result sets. Infrastructure failures omit database diagnostics.

GET uses the same JSON object encoded in the query parameter.

```sh
curl -sS -G http://127.0.0.1:4173/api/content/v1/query \
  --data-urlencode 'query={"operation":"count","collection":"articles","locale":"pl"}'
```

A successful `find` response with `includeTotal: true` looks like this.

```json
{
  "items": [{ "title": "Nowości", "slug": "nowosci" }],
  "pageInfo": { "mode": "page", "page": 1, "limit": 24, "hasNextPage": false, "hasPreviousPage": false, "total": 1, "totalPages": 1 }
}
```

An empty eligible page returns an empty `items` list. When requested, `totalPages` is zero for an empty result set. `hasPreviousPage` indicates that the requested page is greater than one. The final cursor is `null`. A malformed, altered or differently scoped cursor fails with `INVALID_CURSOR`.

The Content API is framework-neutral over HTTP. The Content SDK maps typed methods and pagination helpers onto this wire contract. The Public UI SDK will use `data` for renderers and preserve the existing authoritative anchor contract. The PostgreSQL outbox produces events from committed public content changes. Preview ticket exchange is scheduled after 0.1.0. See [Content API architecture and deferred acceptance](docs/architecture/foundation.md#content-api).

The server export `publicQuerySchema(runtime.schema, runtime.content.cursorAvailable === true)` projects public model and field metadata for developer tools and TypeGen. It describes locale defaults, publication and cursor capabilities, nested fields, block variants, relationship targets, enum values, filterability, sortable and searchable fields, media properties, and Rich Text TOC support. Wire nullability follows the public projections. Editorial `required` alone does not guarantee a non-null public value.

## Content SDK and TypeGen

Generate types when the application schema changes. The Playground command is `bun run --filter @klnap/cms-playground content:typegen`. It writes `apps/playground/.generated/cms.generated.ts` from the application configuration without opening a database. Set the same capability switches as the running application, including `CONTENT_CURSOR_SECRET` for cursor availability and `DASHBOARD_PUBLIC_MEDIA_IDS` for the optional local illustration selection.

In another application, call the generator from a server-side script with the same configuration as the deployed API.

```ts
import { writeFile } from 'node:fs/promises'
import { createRuntime } from '@klnap/cms'
import { generateContentTypes } from '@klnap/cms/sdk/typegen'
import { config } from './cms-config'

const { database: _database, ...schemaConfig } = config
const runtime = await createRuntime(schemaConfig)
try {
  await writeFile('cms.generated.ts', generateContentTypes(runtime.schema, {
    cursorAvailable: runtime.content.cursorAvailable === true,
  }))
} finally {
  await runtime.close()
}
```

The generated module contains public query capabilities and imports only the SDK type contract. It can be committed and used from server or frontend TypeScript.

```ts
import { createClient, pagination } from '@klnap/cms-sdk'
import type { Select } from '@klnap/cms-sdk'
import type { ContentSchema } from './cms.generated'

const content = createClient<ContentSchema>({
  url: process.env.CMS_URL!,
  locale: 'pl',
})

const articleSelect = {
  title: true,
  richContent: { toc: true },
  category: { id: true },
} as const satisfies Select<ContentSchema, 'articles'>

const article = await content.findOne({
  collection: 'articles',
  where: { slug: { equals: 'nowosci' } },
  select: articleSelect,
})
// null, or a record containing only title, richContent, and category.
// A non-null richContent has the complete document data and a required toc array.

const { items, pageInfo } = await content.find({
  collection: 'articles',
  select: { title: true },
  pagination: pagination.pages({ limit: 24, includeTotal: true }),
})
// pageInfo includes numeric total and totalPages.

const catalog = await content.query({
  queries: {
    articles: { collection: 'articles', select: { title: true } },
    total: { operation: 'count', collection: 'articles' },
  },
})
// catalog.articles contains items and pageInfo. catalog.total is a number.
```

Use `findById({ collection, id, select })` for a logical document ID, `singleton({ singleton, select })` for a public singleton and `count({ collection, where })` for a scalar count. A single-document result can be null. Selecting a relationship with `true` returns its logical identity. A nested selection requests the named fields instead. Select blocks with `$on` and their registered type names. Their returned records include the `type` discriminator. Select media properties explicitly where the model grants access. For Rich Text, `true` returns the complete document without a TOC. An explicit `{ toc: true }` adds its required TOC to the non-null result.

Use `pagination.infinite({ limit: 30, after })` with a cursor-enabled application. Omit `after` on the first request. The API returns `nextCursor: null` at the end. Use page pagination for search. Both helpers return configuration objects and leave acquisition to the caller.

Every client method sends one request to `/api/content/v1/query`. Composite Queries use that same single request. Methods default to POST with the query object in the JSON body. Pass `{ method: 'GET', signal, headers }` as the second argument to send the same object in the sole `query` parameter. Client headers are merged with request headers. Pass a custom `fetch` in the client configuration for deployment-specific behavior. HTTP errors expose status, code, path, request ID, query alias, and limits where available through `ContentRequestError.problem`. Network and abort failures retain their Fetch behavior. Public calls use the published representation by default and draft requests require existing server authorization.

## Public media delivery

Dashboard preview uses its authorized Media Engine route. Public Content API responses use the deployment's `contentAPI.publicMediaUrl` policy. A public field, a ready asset in an eligible upload collection, and a public delivery URL are all required before the API projects an asset. A field projection returns `null` for an unavailable or private asset. Unavailable embedded Rich Text media is omitted, and an unavailable poster is returned as `null` when selected. The projection uses the same policy for localized and shared fields, nested results, and embedded media.

```ts
const publicDeliveries: ReadonlyMap<string, string> = new Map([
  ['assets/doc_01arz3ndektsv4rrffq69g5fav', 'https://media.example.com/article-cover.webp'],
])

const contentAPI = {
  publicMediaCollections: ['assets'],
  publicMediaUrl: ({ model, id }: { model: string; id: string }) =>
    publicDeliveries.get(model + '/' + id),
}
```

Pass `contentAPI` to `createRuntime`. `publicMediaCollections` limits delivery to the named upload collections while their document query visibility remains independently configured. If the list is omitted, upload collections already declared public are eligible for the callback. Return `undefined` for private assets. The synchronous resolver receives logical identities and should use in-memory configuration. Return stable absolute HTTP(S) addresses without credentials, query strings, or fragments. Temporary authorized and signed URLs belong to a separate access flow. The provider or serving application must enforce the configured access policy. Keep private assets in private storage. A provider with anonymously readable objects cannot supply private delivery for those objects. CDN or object-store policies must be configured and verified at deployment.

A deployment-owned delivery route can call server-side `runtime.content.resolvePublicMedia({ model, id }, signal)` to check the same catalog and URL policy. This is separate from editorial authorization and uses the public perspective. Upload models currently have no independent locale or publication lifecycle. Publication controls whether an article projects a reference. Direct delivery follows the asset policy and may continue after an article is unpublished while the asset remains allowlisted and ready.

The loopback Playground can serve explicit test assets through Local Storage. Run `DASHBOARD_PUBLIC_MEDIA_IDS=<asset-document-id> bun run dashboard` with the ID of an existing development asset, or a comma-separated list. This enables the public `articles.illustration` projection and embedded Rich Text delivery for allowlisted assets. Use the actual API port, `4173` by default, when fetching from another local frontend. The public file route is `/api/content/v1/media/assets/:id`. It supports GET, HEAD, and single byte ranges for playback. The example server refuses production mode and binds to loopback. Use server-side Content API fetches for cross-origin frontend integration. Public media requests can load from another local frontend origin.

For an eligible asset, a selection such as `illustration: { url: true, mimeType: true, width: true, height: true, size: true, alt: true, framing: true }` can produce:

```json
{
  "illustration": {
    "url": "http://127.0.0.1:4173/api/content/v1/media/assets/doc_01arz3ndektsv4rrffq69g5fav",
    "mimeType": "image/webp",
    "width": 1200,
    "height": 800,
    "size": 135200,
    "alt": "Silver ring on a linen surface",
    "framing": null
  }
}
```

`size` is the recorded byte count. Other selectable fields include duration, crop, focal point, and the existing poster projection. Pass an image projection to `<Image data={article.illustration} />` or a video projection including `poster` to `<Video data={article.video} />` from `@klnap/cms/ui/react`.

## Public React rendering

Import public components from `@klnap/cms/ui` or its equivalent `@klnap/cms/ui/react` entry point. The components use native React markup and can run in a Next.js Server Component without a client directive. The rendering entry points require React. Dashboard reorder controls and the Medusa token catalog are available from `@klnap/dashboard`.

```tsx
// app/articles/[slug]/page.tsx
import { createClient } from '@klnap/cms-sdk'
import { RichText, TableOfContents } from '@klnap/cms/ui'
import type { ContentSchema } from '@/cms.generated'

const content = createClient<ContentSchema>({ url: process.env.CMS_URL!, locale: 'pl' })

export default async function ArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const article = await content.findOne({
    collection: 'articles',
    where: { slug: { equals: slug } },
    select: { title: true, richContent: { toc: true } },
  })
  if (!article) return null

  return <article>
    <h1>{article.title}</h1>
    <TableOfContents data={article.richContent?.toc} idPrefix="article" aria-label="Article contents" />
    <RichText data={article.richContent} idPrefix="article" className="article-prose"
      renderers={{ nodes: {
        callout: ({ node, children }) => (
          <aside className={node.attrs?.variant === 'warning' ? 'callout-warning' : 'callout'}>{children}</aside>
        ),
      } }}
    />
  </article>
}
```

`RichText` renders authorized serialized content through `data`. Supply `className`, `id`, `lang`, `dir`, or `aria-label` to configure the optional wrapper. `renderers.nodes` and `renderers.marks` map public type names to ordinary React callbacks receiving the serialized node or mark and rendered children. The CMS extension's `publicContent` declaration determines which custom attributes are sent. Headings and links use the built-in anchor and link policy. Supply `resolveLink` to map logical CMS references to website routes and `taskLabels` to localize task states.

`TableOfContents` uses the selected `toc` array directly. Set the same optional `idPrefix` on both components. The default list and article markup can be styled with application CSS using the supplied class names. The dedicated `@klnap/cms/rich-text/react` entry point continues to support Tiptap-based rendering extensions for its existing consumers.

```tsx
import { Audio, Image, Video } from '@klnap/cms/ui'
import type { PublicMediaData } from '@klnap/cms/ui'

export function ArticleMedia({ cover, interview, audio }: {
  cover: PublicMediaData | null
  interview: PublicMediaData | null
  audio: PublicMediaData | null
}) {
  return <>
    <Image data={cover} className="article-cover" frameClassName="article-cover-frame" loading="lazy" />
    <Video data={interview} className="article-video" playsInline preload="metadata" />
    <Audio data={audio} aria-label="Audio interview" preload="metadata" />
  </>
}
```

Select `url` for every media component, plus any dimensions, alternative text, framing, or poster fields needed by the page. A missing or invalid delivery URL produces no element. Image framing uses recorded dimensions and the shared crop and focal-point geometry. Video framing applies to the native player, which uses the selected poster URL. Use `Image` with `data={interview?.poster}` to display independent poster framing as a separate image. Audio and Video default to native controls and accept native media props, including children for captions or transcripts.

## Transactional Outbox and Cache Invalidation

Enable the PostgreSQL outbox explicitly after provisioning the app-owned `0017_content_outbox` and `0018_content_outbox_diagnostics` migrations. The Local API compares the default public projection before and after a mutation inside the write transaction. Snapshot queries have a five-second overall deadline and apply a PostgreSQL statement timeout bounded by the remaining time; a timeout aborts the mutation rather than committing without its required event. Publish, Publish all, Unpublish, and public changes to non-versioned models use the same public planner and serializer as Content API. For localized models, a shared change can enqueue one event for each affected locale. An unchanged projection produces no event. The normal asset creation and removal operations participate when the upload model itself is public.

Each event is a CloudEvent with an immutable `id`, a stable installation `source`, a type of `tbd.cms.content.changed.v1`, and a subject of `model/id`. For example, an article slug update can have the following event data.

```json
{
  "model": "articles",
  "id": "doc_01example00000000000000000",
  "locale": "pl",
  "change": "updated",
  "before": { "slug": "old-slug" },
  "after": { "slug": "new-slug" }
}
```

The previous or next identity is null when that projection is absent. Slugs appear only when present in the public projection. Receivers should also invalidate by logical identity. The projection comparison observes direct changes to that resource. Consumers whose responses expand resources or embed media should tag those dependencies separately. Publicly delivered upload collections also emit identity events for upload, removal and reconciliation changes to derived media metadata, including collections that are not queryable as public document models. Provider or delivery configuration changes still have no event producer in this milestone.

Configure the signed HTTP Dispatcher from `@klnap/cache-invalidation` 0.4.3 with the same target names passed to the outbox. The package is supplied by the consuming application. Use zero Dispatcher retries so the durable processor owns the retry budget. Keep the Dispatcher deadline below the six-minute lease.

```ts
import { createRuntime } from '@klnap/cms'
import { postgres } from '@klnap/database-postgres'
import { http } from '@klnap/cache-invalidation/dispatchers/http'
import { cmsConfig } from './cms-config'

const source = 'https://cms.example.com/'
const dispatcher = http({
  retries: 0,
  deadlineMs: 15_000,
  targets: {
    website: {
      url: process.env.CACHE_INVALIDATION_URL!,
      secret: process.env.CACHE_INVALIDATION_SECRET!,
    },
  },
})

const runtime = await createRuntime({
  ...cmsConfig,
  database: postgres({
    url: process.env.DATABASE_URL!,
    outbox: { source, targets: ['website'], dispatcher, dispatchTimeoutMs: 30_000 },
  }),
})

try {
  const outbox = runtime.database?.outbox
  if (!outbox) throw new Error('Content outbox is unavailable')
  console.log(await outbox.process({ limit: 16 }))
} finally {
  await runtime.close()
}
```

Run the processor from a trusted scheduled job, a long-running worker, or a serverless invocation. Choose a batch size and Dispatcher deadline that fit the invocation budget. The processor waits at most 30 seconds per target by default; `dispatchTimeoutMs` can be set from 1 ms through five minutes, leaving time inside the six-minute lease to record an outcome. The Dispatcher receives an `AbortSignal`, but must also enforce its own transport deadline because an injected implementation may ignore cancellation. If the processor deadline expires, the outcome is recorded as ambiguous and retried; caller cancellation leaves the claim leased for normal recovery. Each claim commits before dispatch. PostgreSQL uses `FOR UPDATE SKIP LOCKED` to coordinate workers and a lease token to fence completion updates. Each event-target pair has its own delivery state. Accepted and filtered-out targets are complete, permanent rejection remains inspectable, and retryable or ambiguous attempts retry with bounded exponential jitter, honoring bounded `Retry-After` metadata when the configured Dispatcher exposes it, for at most eight claims. Otherwise the processor uses the delivery outcome and HTTP error classification. A worker crash can leave an ambiguous acceptance and retries reuse the original CloudEvent identity. The delivery row retains a bounded dispatcher error code and HTTP status, but never stores the remote response body or headers. `prune()` removes up to 1,000 fully completed events per call: successful or skipped deliveries after 30 days, and terminal rejected or exhausted deliveries after 90 days. Any pending delivery keeps its event. Delivery order is not guaranteed; consumers should make effects idempotent by CloudEvent `(source, id)` and reject stale resource effects when their own contract requires ordering. The CMS provides no processing HTTP endpoint or scheduler.

The delivery guarantee is durable, bounded retry with possible duplicate acceptance. HTTP acceptance acknowledges transport receipt, not completion of downstream cache work. A receiver must handle repeat events and should invalidate both old and new identity dependencies.

The following Next.js receiver uses the library's typed rule integration and Valibot as the application's Standard Schema validator. Here the application treats null locales as shared. Attach the same generated tag helpers to list and detail cache entries. Keep the signing secret server-side.

```ts
import * as v from 'valibot'
import { createCacheInvalidationHandler, defineCache } from '@klnap/cache-invalidation/consumers/next'

const eventType = 'tbd.cms.content.changed.v1'
const identity = v.object({ slug: v.optional(v.string()) })
const cache = defineCache({
  schemas: {
    [eventType]: v.object({
      model: v.string(),
      id: v.string(),
      locale: v.nullable(v.string()),
      change: v.picklist(['created', 'updated', 'removed']),
      before: v.nullable(identity),
      after: v.nullable(identity),
    }),
  },
  tags: {
    listing: 'cms:[model]:[locale]',
    document: 'cms:[model]:[locale]:id:[id]',
    slug: 'cms:[model]:[locale]:slug:[slug]',
  },
  rules: ({ tags, on }) => ({
    [eventType]: on(eventType, ({ data }) => {
      const locale = data.locale ?? 'shared'
      const { model, id } = data
      const slugs = [...new Set([data.before?.slug, data.after?.slug])]
      return { tags: [
        tags.listing({ model, locale }),
        tags.document({ model, locale, id }),
        ...slugs.flatMap(slug => slug === undefined ? [] : [tags.slug({ model, locale, slug })]),
      ] }
    }),
  }),
})

export const POST = createCacheInvalidationHandler({
  config: cache.config,
  secret: process.env.CACHE_INVALIDATION_SECRET!,
  allowedSources: ['https://cms.example.com/'],
})
```

## Query Playground

The writable loopback Playground includes **Developer → Query Playground** in the Dashboard user menu by default. Apply the app-owned preset migration as part of normal setup. The server requires its trusted local actor and a provisioned PostgreSQL library. The modal URL adds `?queryPlayground=true` to the current Dashboard route. Copying that URL shares only the workspace entry point. Query source, variables and result state stay out of URLs.

Author one object using JSON or declarative object literals with comments, trailing commas and single or double quotes. Variables are defined in a second object. An unquoted `$name` resolves a JSON value structurally. A quoted dollar-prefixed string is ordinary text. Calls, computed keys, spreads, template strings, duplicate keys and unsafe object keys are rejected.

```js
{
  locale: $locale,
  queries: {
    settings: { singleton: 'settings' },
    articles: {
      collection: 'articles',
      select: { title: true, slug: true, category: { name: true } },
      pagination: { mode: 'page', limit: $limit },
    },
  },
}
```

Variables may be written as `{ locale: 'pl', limit: 20 }`. Autocomplete uses the current compiled public schema. Local diagnostics help with syntax, variables, selections and supported options. The server validates the final request. Examples open in a new working copy. **Run query** or **Mod+Enter** sends one POST to `/api/content/v1/query`. **Mod+S** saves the active working copy with its preset version. Loading and saving source never trigger execution. The public request omits credentials, including the Dashboard's actor context. Draft reads remain closed until the Content API has a verified Preview authorization mechanism. Never place tokens, credentials or sensitive query values in saved queries or variables.

Saved queries, groups and favorites belong to the trusted actor and are stored in PostgreSQL. Save as and Duplicate create independent presets. Deleting a group moves its presets to Ungrouped. An outdated saved version cannot overwrite a newer preset. Use **Load saved version** to discard local changes, or **Save as** to preserve them. The workspace also keeps working copies of presets that were deleted elsewhere.

The browser recovers working source, the active preset, cursor and selection, editor/sidebar scroll and layout through debounced IndexedDB writes within the tab's recovery scope. Drag a panel boundary to resize it, or focus it and use the arrow keys, Home or End. Saved Queries and Variables can collapse, and Query, Variables and Response each remember their own Word wrap setting. On narrow screens the workspace stacks the panels. The Dashboard session retains a bounded set of completed responses, exploration state and lightweight editor history. A full reload clears results and editor history. Reopening or refreshing never sends another content query. The footer identifies results from earlier source, or from before a later failed or cancelled run. Failed recovery keeps the current source in session memory and warns before leaving the browser page with unrecovered edits. Request duration measures browser fetch through the decoded body read, before JSON parsing. The reported byte count is the decoded body size.

Dashboard shortcut hints use individual native keycaps with localized descriptions. Medusa CommandBar renders its own single-key keycap internally and does not expose a custom shortcut renderer.

The Query Playground library permits 100 presets, 30 groups and 1.5 MB of serialized saved data per actor. Names accept up to 100 characters. Query source is capped at 64 KiB, variables at 16 KiB, and the final request at 64 KiB. Recovery permits eight working drafts per slot. The inspector retains up to four completed responses, up to 2 MiB each and 6 MiB combined. See [architecture and acceptance scenarios](docs/architecture/foundation.md#query-playground) for the operating boundaries.

## Dashboard package API

```tsx
import { Dashboard } from '@klnap/dashboard'
import { Button, Container } from '@klnap/cms/ui'
import '@klnap/dashboard/styles.css'
```

`@klnap/dashboard` exports the React `Dashboard` and does not load the CMS core or database adapter. Import native components from `@medusajs/ui` and icons from `@medusajs/icons`. `@klnap/dashboard` exports the shared reorder behavior and installed preset token catalogue. `@klnap/dashboard/styles.css` is generated from Tailwind CSS 4, the official Medusa preset, and the UI SDK interaction layer during `bun run build`; Dashboard consumers do not need to configure Tailwind. The CSS bundle includes licensed self-hosted Inter and Roboto Mono font assets from the corresponding Medusa Dashboard release, with no external font CDN dependency. React 19, React DOM, TanStack Router/Query, Medusa UI, and its icons are optional peer dependencies for applications importing these entrypoints. UI SDK is used only for the accessible array/block reorder interaction and is not required by CMS core or the database adapter.

Dashboard interaction and visual policy: Medusa UI owns visual components and overlays; Medusa Icons are the default icon set; Medusa preset semantic tokens are the source for Dashboard colors and elevation. UI SDK supplies headless behavior only when the existing Medusa/Tiptap control does not provide the needed interaction. Full UI and icon inventories are exposed by the opt-in `Dashboard` UI Playground (`uiPlayground` prop); the playground loads the complete icon set lazily. Collection Saved Views are local browser preferences scoped by origin and model and preserve search, filters, and sorting; they are not user-synced or Perspectives. The public UI exports are browser-only and do not include server or database implementations.

The playground connects React Dashboard to Hono using a safe projection of the Compiled Schema and `runtime.api`. Hono is only the transport and exposes explicit operations; it never proxies arbitrary Local API calls. The explicitly local Playground enables create, update/autosave, locale creation/deletion, publish, unpublish, discard, delete, and revision restore by default; `DASHBOARD_LOCAL_MUTATIONS=0` makes it read-only. The server independently enforces loopback binding/Host, the dedicated loopback database, same-origin checks, request validation, version checks, and size limits. The shell, routes, collection columns, and dynamic fields derive from the CMS schema. Collection data uses Medusa DataTable and TanStack Query.

The same server provides `/api/admin/management/v1` for local programmatic discovery and explicit management operations. The Playground CLI is invoked with `bun run --filter @klnap/cms-playground tbd -- ...`; it targets only `http://127.0.0.1:<port>`, emits structured JSON, and reuses these server operations. It does not create a second runtime or use direct database access. This surface is still unauthenticated local development infrastructure and is not a production Management API. Authentication, IAM, CLI credentials, and MCP are not implemented.

Implemented screens include schema-driven collections, create forms, a shared Collection/Singleton Document Editor, draft autosave with optimistic concurrency, explicit save/publish, locale creation and switching, publication perspective switching, revision history/restore, lifecycle actions, and deletion confirmations. Supported fields are those emitted by the current Field Engine projection; unsupported renderers are surfaced rather than silently omitted. This is a local development Dashboard, not an authenticated or safe external deployment. Its runtime and visual behavior still require verification against an available local PostgreSQL instance and browser. See [architecture status](docs/architecture/foundation.md).

### Dashboard interface language

English is included and works without configuration. Its canonical catalog is `packages/dashboard/src/i18n/translations/en.ts`. Each built-in language has one file with the same nested categories. Configure interface copy through `dashboard.i18n.translations`. Interface language is independent of document localization.

```ts
import type { Config } from '@klnap/cms'
import type { DashboardTranslations } from '@klnap/dashboard/i18n'

const english = {
  common: { actions: { save: 'Save changes' } },
} satisfies DashboardTranslations

const config = {
  models: [{
    id: 'articles',
    localization: 'none',
    label: { en: 'Articles', pl: 'Artykuły' },
    fields: [{
      name: 'title',
      type: 'text',
      label: { en: 'Title', pl: 'Tytuł' },
      description: { en: 'Public article title.', pl: 'Publiczny tytuł artykułu.' },
    }],
  }],
  dashboard: {
    i18n: {
      defaultLanguage: 'pl',
      languages: { pl: { label: 'Polski' } },
      translations: {
        en: english,
        pl: {
          navigation: { dashboard: 'Panel główny', trash: 'Kosz' },
          common: { actions: { save: 'Zapisz', cancel: 'Anuluj' } },
        },
      },
    },
  },
} satisfies Config
```

Consumer overrides take precedence over the built-in catalog for the same language. Overrides merge by key, so sibling messages stay available. i18next follows the BCP 47 fallback chain, then uses effective English, including English overrides. A default such as `pl-PL` can use `pl` if only that parent is registered. An extra language can be inferred from its catalog. The Dashboard stores the selected interface language in browser storage by API installation. An embedded Dashboard sets language and direction on its own region. Set `documentLanguage` for a dedicated Dashboard page that owns the document language, direction, and translated title.

To add a built-in language, create one file such as `translations/pl.ts`, declare its translations against `DashboardTranslations`, and add it to `builtInDashboardTranslations` in `i18n/config.ts`.

```ts
// packages/dashboard/src/i18n/translations/pl.ts
import type { DashboardTranslations } from '../types.js'

export const pl = {
  comments: { threads: {
    reply_one: '{{count, number}} odpowiedź',
    reply_few: '{{count, number}} odpowiedzi',
    reply_many: '{{count, number}} odpowiedzi',
    reply_other: '{{count, number}} odpowiedzi',
  } },
} as const satisfies DashboardTranslations
```

Call `t('comments.threads.reply', { count })` with a numeric count so i18next can choose the language’s plural form. Keep named interpolation parameters such as `{{name}}` intact. The configuration shape is unchanged by catalog consolidation. Update overrides for renamed paths, for example `actions.save` → `common.actions.save`, `collection.savedViews` → `collections.views`, and `queryPlayground.run` → `developer.queryPlayground.execution.run`.

Modules contribute language dictionaries through `Module.dashboardTranslations`. For example, module `example` can set `{ en: { callout: { title: 'Callout' } } }`. It is read as `modules.example.callout.title`. A consumer can override it with `translations.en.modules.example.callout.title`. The catalog, message-key and interpolation types are exported from `@klnap/dashboard/i18n`. See [Dashboard internationalization](docs/architecture/foundation.md#dashboard-internationalization) for the public key contract and verification scope.


### Translatable validation feedback

Use the existing module hooks to validate incoming values. Attach a registered `modules.<id>.<key>` and safe scalar interpolation parameters to an `OperationError`. Give the error a structured validation path to show it beside the relevant field. The transport's diagnostic message remains available to other API consumers. The Dashboard resolves the registered message in its current language.

```ts
import { OperationError, type Module } from '@klnap/cms'

export const editorialRules: Module = {
  id: 'editorial',
  dashboardTranslations: {
    en: { titleTooShort: 'Use at least {{minimum, number}} characters.' },
  },
  hooks: [{
    model: 'articles',
    beforeUpdate({ data }) {
      if (typeof data.title === 'string' && data.title.trim().length < 10) {
        throw new OperationError('INVALID_OPERATION', 'The article title is too short.', {
          validation: { path: 'document.title', reason: 'minLength', limit: 10 },
          presentation: { key: 'modules.editorial.titleTooShort', params: { minimum: 10 } },
        })
      }
    },
  }],
}
```

For intentionally literal consumer validation copy, explicitly provide `validation.literalMessage` alongside the validation path and reason. A registered translated presentation takes precedence. Pass public values only. Keep credentials, private content, and internal diagnostics out of interpolation parameters and literal feedback. A missing resource or invalid message uses the translated validation reason or operation fallback. Consumer overrides use the existing module translation precedence.

### Dashboard productivity

Open Search from the Sidebar or with Mod+K. The User Menu and Mod+/ open Shortcuts. Favorites and recently viewed documents stay in the current browser profile. Supply trusted browser actions through the `Dashboard extensions` prop, using the registered module ID and `dashboardTranslations` for labels.

### Configure PostgreSQL Global Search

Search defaults to an eligible display field and slug. Opt in longer or nested content where it helps editors. Use `search: false` to disable a model. Each configured path must resolve to a supported text field. A module can still contribute paths through `Module.searchableFields`. Use `false` in a field map to suppress a contribution.

```ts
// Add these options to the corresponding existing model definitions.
const articleSearch = {
  fields: {
    title: 'high', slug: 'high', excerpt: 'medium', richContent: 'low',
    'seo.metaTitle': 'medium', 'links.label': 'low', 'layout.hero.title': 'medium',
  },
} as const

const productSearch = {
  titleField: 'name',
  fields: { name: 'high', sku: 'high', description: 'medium', 'variants.label': 'low' },
} as const

const pageSearch = { fields: { title: 'high', path: 'high', body: 'low' } } as const
const settingsSearch = { fields: ['siteName'] } as const
const mediaSearch = { fields: ['name', 'alt'], filename: true } as const
```

Search uses the model's existing localization rules. A localized article title is searched in each actual translation, while a shared product SKU is stored once per perspective. A Rich Text path includes visible ProseMirror text. Media filename indexing can be disabled with `filename: false`. Use `trackChanges: false` on fields that should be omitted from history and search. Keep private data out of explicitly searchable fields.

#### Provision search

The deployment needs PostgreSQL 18 or newer, UTF8, and `pg_trgm` plus `unaccent`. An authorized database role installs the extensions and projection. Ordinary startup and requests do not create database objects.

For the dedicated local Playground, apply the existing app migrations and the new extension migration, then prepare and backfill the projection:

```sh
bun run db:migrate
bun run search:index prepare
bun run search:index backfill 100
```

Run another backfill batch until the report contains `"ready": true`. Each batch persists progress. The server distinguishes an incomplete index from a search with no matches. Enable search with `DASHBOARD_LOCAL_SEARCH=1` in the trusted loopback Playground. Do not expose this editorial endpoint publicly.

Consumers can pass their compiled schema and provisioning URL to `preparePostgresSearch` and `backfillPostgresSearch` from `@klnap/database-postgres`. Use the same content schema on the runtime and provisioning search paths. Rerun preparation and backfill after searchable fields change. Use `search:index prepare --rebuild` after changing rules files or repairing data affected by administrative operations that bypass row triggers. See [PostgreSQL Global Search](docs/architecture/foundation.md#postgresql-global-search) for privileges, ranking, supported paths and deferred acceptance.
