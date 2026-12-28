# Dashboard extensions

See the [Dashboard extension examples](dashboard-examples.md) for the opt-in Playground examples and their public API boundaries.

The built-in Dashboard is part of the installed framework. Configure a browser entry and optional stylesheet in `app.config.ts`:

```ts
export default Config({
  database: { url: process.env.DATABASE_URL! },
  models: [articles],
  dashboard: {
    entry: './src/dashboard/index.tsx',
    styles: './src/dashboard/global.css',
  },
})
```

The entry exports a `DashboardConfig` from `aonida/dashboard`. Register pages and extensions through this typed contract. Match each browser extension ID to its server module name. Browser code must not import server app implementation, credentials, database code, or server-only module implementations.

Import `aonida/dashboard.css` in the application stylesheet before application overrides. Keep custom CSS and browser environment values in the Dashboard application boundary.

## Branding and private metadata

Without configuration, the Dashboard uses its own wordmark and localized route titles. Set only `branding.name` to change both the default text logo and the name appended to page titles. Supply a React element or component as `branding.logo` for custom graphics.

Set `branding.theme` to customize interactive accents and the initial mode without changing the stylesheet import. For example, use `branding: { name: 'Atlas', theme: { mode: 'system', accent: '#1642a5', storageKey: 'atlas' } }`. Supply a six-digit hex color. The Dashboard adjusts its contrast for the active surface. A saved preference takes precedence over the configured mode. System mode tracks the browser preference.

Give installations sharing an origin distinct storage keys if they share an API URL. Each Dashboard owns its theme and portal container. Package pages can read `useDashboardTheme()` from `aonida/dashboard` and use `useDashboardPortalContainer()` for custom overlays. Render status labels alongside color and preserve visible keyboard focus.

### Use Cases

- A museum can label browser tabs with the object name and inventory number already loaded in the editor. An inaccessible or missing value falls back to the existing document title or generic page label.
- A multilingual editorial team can translate its landing title, keep a single brand suffix and adapt browser chrome to the selected light or dark theme.

### Example Usage

In the browser entry, configure any subset of these options. Use a same-origin URL for the favicon. The static Dashboard HTML and mounted Dashboard both set noindex and nofollow. These are indexing directives. Authentication and server authorization remain mandatory.

```tsx
import { Dashboard } from 'aonida/dashboard'

export default Dashboard({
  branding: { name: 'Atlas' },
  metadata: {
    title: { default: { en: 'Dashboard', pl: 'Panel' }, template: '{title} | {name}' },
    description: 'Museum collection management',
    favicon: '/favicon.svg',
    themeColor: { light: '#ffffff', dark: '#18181b' },
  },
})
```

Set `metadata.title.override` to replace the entire generated title. The Dashboard resolves labels using the active interface language. The document language and direction follow the interface. Page-level metadata takes precedence over route titles. Avoid confidential values in browser-provided labels and resolvers.

In the server model declaration, use declarative strings or language maps. Only detail metadata supports top-level field substitutions. Server functions, encrypted fields and sensitive fields are unsupported. Restricted projections omit model presentation metadata. The title reads existing authorized data without fetching the record again.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const exhibit = Model({
  name: 'exhibit',
  schema: { name: text({ required: false }), inventoryNumber: text({ required: false }) },
  dashboard: {
    views: {
      list: { metadata: { title: 'Museum collection' } },
      create: { metadata: { title: 'Register new exhibit' } },
      detail: { metadata: { title: '{data.name} ({data.inventoryNumber})' } },
    },
  },
})
```

## Shell and Sidebar

Use `Dashboard({ shell: MyShell })` in the browser entry. Without a replacement the workspace renders `<Shell />`. The workspace owns authentication, cache isolation, routing, keyboard shortcuts and unsaved change protection. Render a single `Shell.Outlet` for the active page. Use `Shell.SkipLink` with a single `Shell.Main` in a custom shell. The legacy `Shell.Root` already includes the skip link. Both preserve mobile focus, scroll restoration and route progress.

```tsx
import { Shell, Sidebar, Breadcrumbs } from 'aonida/dashboard'

function ArticleShell() {
  return (
    <Shell>
      <Shell.SkipLink />
      <Shell.Sidebar>
        <Sidebar.Header><Sidebar.Brand /></Sidebar.Header>
        <Sidebar.Content><Sidebar.Navigation /></Sidebar.Content>
        <Sidebar.Footer />
      </Shell.Sidebar>
      <Shell.Header>
        <Breadcrumbs />
        <Shell.Search />
        <Shell.Actions />
        <Shell.Account />
      </Shell.Header>
      <Shell.Main><Shell.Content><Shell.Outlet /></Shell.Content></Shell.Main>
    </Shell>
  )
}
```

The header uses the workspace search and utilities. `Shell.Account` renders the registered sidebar footer contributions in the header. Place those contributions only once.

### Use Cases

- A museum can group its authorized Loan and Exhibit models in a custom sidebar. Unknown and unavailable models render nothing. Model links reuse the current workspace destination, icon, localized label and routing rules. A hidden link does not change server access.
- A focused review screen can omit the Sidebar and retain the page outlet. Include `Shell.Header` without children to reuse automatic breadcrumbs and utilities. When supplying children, place `Shell.Header.Actions` and the desired slots explicitly.
- Auth contributes `auth.account` to `sidebar.footer`. Collaboration contributes `collaboration.team` to `shell.header.end`. A host can replace or disable each independently. A custom menu can use `useShellControls()` for theme, languages and shortcut commands. Keep a way to sign out when replacing the account menu.

### Example Usage

```tsx
import { Dashboard, Shell, Sidebar, Slot } from 'aonida/dashboard'

function MuseumShell() {
  return (
    <Shell.Root>
      <Sidebar>
        <Sidebar.Header>
          <Sidebar.Brand />
          <Slot name="sidebar.header" />
        </Sidebar.Header>
        <Sidebar.Content>
          <Sidebar.Group label="Operations">
            <Sidebar.Item model="loan" />
            <Sidebar.Item model="exhibit" />
          </Sidebar.Group>
          <Sidebar.Separator />
          <Slot name="sidebar.content" />
        </Sidebar.Content>
        <Sidebar.Footer><Slot name="sidebar.footer" /></Sidebar.Footer>
      </Sidebar>
      <Shell.Main>
        <Shell.Header />
        <Shell.Content><Shell.Outlet /></Shell.Content>
      </Shell.Main>
    </Shell.Root>
  )
}

export default Dashboard({ shell: MuseumShell })
```

Use `<Sidebar.Navigation />` for the current section's navigation tree. Use `<Sidebar />` without children for the complete default sidebar, including the section rail, search, layout preferences and settings navigation. The default shell waits 200 ms before displaying a thin progress indicator for page transitions. Background refreshes do not activate it.

## Slots

### Use Cases

A conservation module can add a history panel to the Inventory module's own audit slot. A host can replace one panel, disable a contribution or change its placement without forking either module. UI permission checks only limit presentation. Authorize every data request on the server.

### Example Usage

In the Inventory browser declaration, set `ownsSlots: ['module.inventory.audit']` and render `<Slot name="module.inventory.audit" context={{ model: 'exhibit' }} />` in the view. Declare Inventory as a direct module dependency of Conservation on the server.

```tsx
import { Dashboard } from 'aonida/dashboard'
import { Inventory } from './inventory'
import { History } from './history'

const conservation = Dashboard({
  id: 'conservation',
  slots: {
    'module.inventory.audit': {
      id: 'history', model: 'exhibit', component: History,
      permission: 'conservation:read', order: 20,
    },
  },
})

export default Dashboard({
  modules: [Inventory, conservation],
  extensions: { 'conservation.history': { order: 10 } },
})
```

The generated host binds module IDs and direct dependencies. Use `slots` directly on the host for application contributions under the `app` namespace. A component alone takes the slot name as its contribution ID. Give each array entry a distinct local ID. Override a qualified ID with `false` or replace its `component`. A replacement retains the original model and permission filters.

Order defaults to 100. Lower numbers come first, with qualified IDs breaking ties. Use increments of ten to leave room. Within one slot, `before` and `after` take priority. Prefix an optional reference with `?`, as in `after: '?conservation.history'`. Missing mandatory targets and cycles fail during registration. Use React.lazy for expensive components. Set `optional: true` only for nonessential widgets that can disappear after a rendering failure. Dashboard request and authentication failures propagate.

## Contributions and replacements

Use `routes` to add pages, `actions` to add commands and `widgets` to render components in existing zones. Route and action IDs are local to the extension. For example, an extension named `orders` can register the action `inspect` with label key `modules.orders.inspect`. The ID must match `^[a-z][a-zA-Z0-9-]{0,62}$`. A dotted action ID can pass TypeScript and still fail Dashboard registration.

Use `modelViews.orderActivity.CollectionRoute` to replace the collection view for just that model. Use `views.CollectionRoute` for a default replacement across models. Register only one replacement per view and scope. Keep permissions and access rules on the server even when a command has an availability condition.

For new module messages, keep the English catalog in `dashboard/i18n/en.ts` and locale overlays beside it. CLI discovery generates `.aonida/i18n-dashboard.ts` with typed descriptors. Import the relevant descriptor and `useTranslation` from `aonida/i18n`:

```tsx
import { catalogs } from '../.aonida/i18n-dashboard.js'
import { useTranslation } from 'aonida/i18n'

const { t } = useTranslation(catalogs['module:orders:dashboard'])
```

Keys and interpolation arguments are inferred from English; missing locale entries fall back to English. A shared component can instead use `TranslationProvider` and call `useTranslation()` inside it. Register the route on the matching browser extension. The older `dashboardTranslations` module property remains supported for existing applications.

## Module record routes

### Example Usage

Use the shared router to open one saved order from a queue. In the Orders package, `dispatch.tsx` exports the queue by default and a named `OrderDetail` component accepting `{ documentId: string }`. The server module supplies the navigation label. Configure a route per contribution and gate it on the owning module.

```tsx
import { lazy } from 'react'
import { Link } from '@tanstack/react-router'
import { dashboardRoutes, type DashboardConfig } from 'aonida/dashboard'

export const config: DashboardConfig = {
  extensions: [{
    id: 'orders', module: 'orders',
    routes: [{
      id: 'dispatch', label: 'modules.orders.dispatch',
      available: ({ administrator, permissions, stage }) => stage === 'draft' &&
        (administrator === true || permissions?.includes('orders:ship') === true),
      component: lazy(() => import('./dispatch.js')),
      record: lazy(() => import('./dispatch.js').then(view => ({ default: view.OrderDetail }))),
    }],
  }],
}

export function OrderLink({ id }: { id: string }) {
  return <Link to={dashboardRoutes.extensionRecord}
    params={{ extension: 'orders', contribution: 'dispatch', recordId: id }}>Review order</Link>
}
```

The queue and detail share the availability check, including direct visits and browser history. The Dashboard validates the ID shape. Fetch the record through the authorized client and handle unavailable records without disclosing their existence. Gate the actual operation and all reads on the server. Include the required model and field grants in UI checks.

Use `dashboardExtensionPath('orders', 'dispatch', id)` for a URL. See [the operational form](external-modules.md#dashboard-and-content-boundaries). Place optional views behind dynamic imports in the browser entry. Disabling server registration hides gated contributions. It cannot remove statically imported code from an existing build. Never import handlers or secrets into either browser chunk.

## Navigation feedback

### Example Usage

Open **Orders** from a collection and choose a record. During a cold page read the previous
content becomes inert while the sidebar stays available. A thin progress bar appears after
200 ms. Selecting another destination supersedes the first transition. An uncached extension
can display its own page skeleton while its code loads. Reduced motion disables animation.

Cached routes can appear immediately. Keep pagination, filters, validation and mutations local
to the view. Prefetch, presence, session checks and background updates do not start route feedback.
Use the shared Dashboard router and lazy page components as in the Orders example. No extra
request, loader delay or extension configuration is needed.

## Bulk translation languages

### Example Usage

For an English catalog with twenty languages, open a product, choose **Translations** and open
**Languages**. Search by label or code. Keep English and Polish checked to compare the original
with the Polish translation. Use Space to toggle a focused checkbox. The last visible language
stays selected. **All languages** resets the filter and includes future additions.

The grid remembers this choice for the current browser, installation, account and model.
A saved subset only shows languages still available to the editor. If none remain, the grid
shows all available languages. Hiding a column preserves its draft, source-copy behavior
and errors. Use **Show hidden edits or errors** to review them before saving. Save includes
all changed languages, including hidden ones. Each language still uses the normal permission
and version checks. A failed save can leave earlier languages saved and later edits pending.

## Team activity

### Use Cases

- A newsroom checks which teammates have interacted recently before coordinating a handover.
- An editor returning to a shared document checks the document's collaboration controls for field ownership.

### Example Usage

Open **Team activity** in the header to find a colleague by name. A recent sign-in or interaction during the past five minutes appears under **Recently active**. The first minute is labelled separately. Older timestamps appear under **Last active** for up to an hour, subject to session expiration. A colleague without a qualifying session has no recent timestamp. Check the document presence and field controls before editing. A recent interaction proves neither current connectivity nor a lease.

The header uses the most recent workspace or drawer snapshot. Opening the drawer requests a fresh, private list of up to 100 active accounts including the viewer. The viewer is excluded from the display. Administrators can see the installation team. Other users see shared team members. Times age locally while visible. Revocation, logout and membership changes take effect on the next authenticated read. Another live device can still provide evidence. A disconnected device can leave stale evidence until expiry.

The Dashboard reuses throttled, trusted interactions in visible tabs and session timestamps. Passive checks do not renew activity. No activity history, session identifiers, device details or document locations are sent in the team list. The view needs only the configured PostgreSQL pool and works with request-scoped servers. It adds no worker, persistent connection, polling interval or activity writes.

## Revision comparison

### Use Cases

- A copy editor checks the text and formatting of a long article without reopening each saved draft.
- A multilingual team checks one translation and the shared fields before deciding whether to recover an earlier revision.

### Example Usage

Another team member has revised a campaign landing page. Open **History**, choose the language and select **Compare** on an earlier revision. Choose the saved draft, published content or another revision independently on either side. Use **Load older revisions** when needed. Swap the versions to reverse the comparison. Toggle **Only changed fields**, expand a group or jump to the next change. Text additions are underlined and removals are struck through. For formatting and structural edits inspect the Rich Text structure.

On a model with drafts and revisions, use the restore action under the chosen historical side. Check the locale and whether shared fields should be included before confirming. The editor saves a draft through its existing version and validation checks. It does not publish. If another editor saved first, reload and compare again. **Return to editor** exits the comparison.

Only saved versions are compared. Stable row identities support reorder detection. Without stable identities review the values and positions directly. Long text may use a whole-value comparison. Current access rules apply and sensitive, encrypted and untracked values are excluded from the comparison. A comparison cannot recover removed schema fields.

Current document read and revision rules apply together even when comparing two historical snapshots. Before computing changes, the server removes an unavailable relationship at the same path on both sides. For example, an editor comparing a product’s details can see revised shipping instructions when the supplier record has been deleted. Plain groups retain authorized siblings. Empty parent groups are pruned. A restricted item hides the entire array, block list, Rich Text field or media usage to protect identities, order and length. The comparison omits removed-schema paths. Stored history is unchanged.

Existing revision permissions still apply. Incomplete field grants and custom target policies can prevent opening history altogether. Comparisons check current working targets in batches of at most 100. Over 1,000 distinct IDs for one model suppress that model’s references.

## Content Calendar

### Use Cases

- A merchandising lead uses the month view to coordinate planned publications, withdrawal windows and scheduled releases.
- An editor opens the week or agenda, filters by language, status and **Scheduled by me**, then opens the document or inspects a failed schedule.

### Example Usage

For Christmas 2027, assign the campaign tag to articles, landing pages and products. In **Content Calendar**, select December 2027 and the campaign time zone. Use **Create schedule** to choose an article, its language and publication time. Check the target document and confirm. Use a publication window for a limited offer. Prepare the landing page and products together in Content Releases, review and schedule the release, then filter the calendar by the release or tag. Open an event to inspect its status or reschedule. If the version has changed, refresh and review before trying again.

Times are displayed in the selected zone. A schedule retains its own zone. Ambiguous local times use the earlier instant and nonexistent times are rejected. Only stored boundaries appear. Each range covers up to 1,000 schedules and 1,000 releases. Use a narrower view in dense periods. Keyboard users can select dates and activate the same controls with Enter. View, primary filters and display zone are saved for this account in this browser. Tag and release selections are temporary.

## Translation coverage and review

### Use Cases

- A translator checks whether each applicable field has its own saved value in a regional variant.
- A reviewer checks the current source alongside its last reviewed revision when that snapshot is available.

Configure `translationDrift: { sourceLocale: 'pl' }` and enable drafts and revisions for a localized model. In the draft collection, open **Filters → Translation**. Choose a language and state. No translated fields, partial and complete describe exact availability. Outdated means at least one source fingerprint has changed. Needs review includes both outdated and never-reviewed fields with a reviewable source. Fully reviewed requires a nonempty denominator with every field reviewed. Missing-language and publication filters remain separate. Use AND for all conditions or OR for any. Conditions are part of the URL and saved perspectives. Changing them resets pagination. Search, tags, sorting, counts and selection operate on the filtered set. Partial field readers and models with custom record read rules cannot use coverage filters.

The server evaluates the same coverage routine in batches of 250 within a read snapshot. Only matching IDs cross batches. PostgreSQL combines these with the other predicates before ordering and numbered or cursor pagination. This on-demand operation scans the active collection. Up to 12 target locales and 100,000 matched condition/document pairs are supported per query. Requests beyond these bounds fail explicitly.

For trusted Local API queries combine ordinary where conditions with `{ $translation: { eq: 'coverage:pending:en' } }`. Available states are `missing`, `partial`, `complete`, `outdated`, `pending` and `reviewed`.

An active, tracked, localized leaf counts once when required or when either the source or the target has meaningful content. Groups use active children. Ordered lists, blocks, localized relationships and Rich Text count as single fields. Shared, computed, generated, confidential and inactive fields do not count. An empty optional pair is excluded. Zero and false count. Blank text, null and empty lists do not, even when deliberate. An intentional clear remains stored and the advisory count never fills it from a fallback. Only exact saved values count. Without source evidence a translated field cannot be reviewed.

A translated field may be unreviewed, reviewed against its present source fingerprint, or outdated after a source change. Completeness is independent of freshness and imposes no new publication requirement. Reverting the source to the reviewed content restores freshness. Removing a translation and creating it again starts a new review history. A review acknowledges the source only. The existing document version and every submitted fingerprint are checked together. No draft is rewritten.

### Example Usage

A product team changes only a Polish product description. In the draft product list add **Translation → English · Needs review**, then add **German · Needs review** with OR. Save the perspective to find all products that need either translation. Select AND to require both. Use **Outdated** for changes after prior review. Open the product. A previously reviewed English title stays current. Inspect the description and its Polish source using the field review action. Save the corrected text before confirming. In **Translations**, expand the saved translation summary to confirm the listed pending fields together, up to 100 per action. Repeat for German. English reviews do not acknowledge the German description. If another editor changed the draft, refresh and check the new source before confirming.

## Content dependency graph

### Use Cases

- Check declared relationships, supported Rich Text links and media references in either direction.
- Inspect an image's current and historical usage before replacement.

### Example Usage

A museum editor opens an artist and chooses **More actions → Dependencies → Used by**. In **Graph**, select an exhibit, exhibition or article to inspect its fields and locales in the list. Choose **Expand references** to center the next neighborhood. Switch to **References** to inspect the media the artist record uses. **Collapse level** returns to the previous page. Use the publishing and deletion checks to confirm actual blockers.

An e-commerce editor opens an image in the Media Library. In its usage panel, select **Graph** and choose a product to isolate its references. Review working, published and historical uses in the list before removing the file.

Graph and list share an authorized page of 25 directed references (10 in media usage). Use the list for keyboard navigation and field links. Drag the graph background to pan or scroll with the keyboard. Multiple paths share a node. A circular arrow marks self-references. Expansion moves the focus up to four levels and skips visited records. Filters narrow the loaded page by title, model, field, kind and locale. Change direction or page to inspect another set. Incomplete analysis means an index, scan limit or unsupported field prevented exhaustive analysis. Ordinary text, external URLs and release membership do not create relationship edges.

## Content health

### Use Cases

- Check product drafts, translations and declared dependencies before scheduling a campaign.
- Recheck publication conflicts after reviewing or replacing a failed schedule.

### Example Usage

Open **Content health** and select Products in the working perspective. Choose **Required fields and validation** to find incomplete product information. Open a row to inspect the finding and jump to a supported field. Choose English and **Translations** to find missing or outdated descriptions. In **References and media**, follow a broken image or an unpublished category back to the product editor. Save corrections normally, return and choose **Recheck page**.

### Scope and freshness

Each explicit read uses one database snapshot. The table pages through authorized documents ten at a time. Search narrows the documents before pagination. Severity, category and summary counts describe findings on that page. Continue through later pages or use the collection translation filters for a catalog-wide translation queue. Results are advisory and can change after any edit.

- Native field checks cover required values and supported field formats. Save hooks and custom validation callbacks do not run in this overview. Use document quality and publication checks for additional model-specific diagnostics.
- The working perspective checks missing translations and uses existing coverage and review evidence where configured. Published checks use exact stored translations. Fallback text does not satisfy a missing translation.
- Supported references use lifecycle snapshots and media metadata. Checks cover missing targets and unpublished dependencies. Opaque references require manual review.
- Publication findings cover the latest failed, conflicting or version-stale schedule for the same action and locale selection. A draft with no published parent and no shared row update for 30 days gets an informational reminder.

The overview uses existing Dashboard access restrictions. Partial grants and dynamic source read policies are unsupported. Private fields and targets with custom read policies are excluded. Review coverage is conservative for protected schemas. Select one locale above 32 languages or narrow the document search if a page exceeds 2,000 references or 200 schedule findings. No findings are persisted and no background scan runs.

### Example Usage of inherited view state

An extension inside the collection table can reuse the current results and numbered pagination.

```tsx
import { useListView } from 'aonida/dashboard'

export function PreviousPage() {
  const { page, setPage, refreshing } = useListView()
  return <button type="button" disabled={refreshing || page <= 1}
    onClick={() => setPage(page - 1)}>Previous</button>
}
```

Inside the document workspace, `useDetailView()` returns the displayed document and its refresh callback. Inside the create or edit form, `useForm()` reads values, errors, dirty state and the existing submission path. Use `useField('title')` to subscribe to a model field. Check `readOnly` before editing. A locked field ignores writes. Conditional controls need the evaluated field scope. These hooks require their corresponding parent and never start another query.

## Independent Dashboard packages

### Example Usage

A lending desk can publish separate server and browser entries from one package. The application registers the server modules in its config. The browser entry accepts the application's generated bindings, so the package needs no access to the host's source tree.

```ts
import { Config } from 'aonida'
import { inventory, loans } from '@fixture/loans'

export default Config({
  modules: [inventory, loans],
  dashboard: { entry: './src/dashboard.tsx' },
})
```

In the application's browser entry, import only the browser export. The generated aliases belong to the application package.

```tsx
import { Dashboard } from 'aonida/dashboard'
import { auth, loans } from '#aonida/dashboard/facades'
import { loansDashboard } from '@fixture/loans/dashboard'

export default Dashboard({ modules: [loansDashboard({ auth, loans })] })
```

Inside the package's browser entry, use a stable module ID and a unique page ID. The following excerpt shows the summary contribution. The host supplies the generated query hook.

```tsx
import { Dashboard, Slot } from 'aonida/dashboard'

export function loansDashboard({ auth, loans }: {
  auth: { useCan(permission: string): boolean }
  loans: { useStatistics(input: Record<string, never>): { data?: number } }
}) {
  function Count() {
    const result = loans.useStatistics({})
    return <span>Loan count: {result.data ?? '…'}</span>
  }
  function Summary() {
    return auth.useCan('loans:statistics') ? <Count /> : null
  }
  return Dashboard({
    id: 'loans',
    pages: [{
      id: 'lending', path: '/lending', label: 'Loan desk',
      available: ({ administrator, permissions }) =>
        administrator === true || permissions?.includes('loans:statistics') === true,
      component: () => <Slot name="module.loans.summary" />,
    }],
    ownsSlots: ['module.loans.summary'],
    slots: {
      'module.loans.summary': { id: 'summary', component: Summary, permission: 'loans:statistics' },
      'collection.toolbar': { id: 'counter', model: 'loan', component: Summary, permission: 'loans:statistics' },
    },
  })
}
```

The page appears in automatic navigation. In configured navigation reference it with `{ destination: { page: 'lending' } }`. Links to registered pages hidden from the current actor disappear without hiding authorized children. Unknown page IDs still fail configuration checks. Omit the browser entry and corresponding generated imports when disabling a module.

Use [composable views](views.md) and [forms](forms.md) inside these pages. A button can call a generated mutation hook after checking `auth.useCan`. The server validates the session, permission, inputs and document state again. Protect business fields with [named operations](business-operations.md). UI visibility never grants a permission.
