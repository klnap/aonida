# Dashboard extensions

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

## Contributions and replacements

Use `routes` to add pages, `actions` to add commands and `widgets` to render components in existing zones. Route and action IDs are local to the extension. For example, an extension named `orders` can register the action `inspect` with label key `modules.orders.inspect`. The ID must match `^[a-z][a-zA-Z0-9-]{0,62}$`. A dotted action ID can pass TypeScript and still fail Dashboard registration.

Use `modelViews.orderActivity.CollectionRoute` to replace the collection view for just that model. Use `views.CollectionRoute` for a default replacement across models. Register only one replacement per view and scope. Keep permissions and access rules on the server even when a command has an availability condition.

For a route with label `modules.catalog.guide`, declare `dashboardTranslations: { en: { guide: 'Venue guide' } }` on the server module named `catalog`. The module namespace is added automatically. Register the route on the matching browser extension. Without the translation, the navigation label can fall back to “This action is unavailable.” even when the route is accessible.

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

Current document read and revision rules apply together even when comparing two historical snapshots. If a referenced target is missing or inaccessible, the comparison omits the enclosing top-level fields referencing that target model on both sides before counting changes. Target IDs are checked in batches of 100 against current working content. References to more than 1,000 distinct records of one target model are omitted. These safeguards can hide other changes in the same group. They leave the stored revision intact.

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

Configure `translationDrift: { sourceLocale: 'pl' }` and enable drafts and revisions for a localized model. Select the target language in the draft collection. **Translation checks on this page** lists missing, complete, outdated or pending work within the loaded page. Page through the collection to check all results. Use the existing missing-language filter to find absent translations. Page checks leave saved perspectives, selection, totals and pagination unchanged. Aggregate review information is withheld for partial field readers and page summaries are omitted for custom record read policies.

An active, tracked, localized leaf counts once when required or when either the source or the target has meaningful content. Groups use active children. Ordered lists, blocks, localized relationships and Rich Text count as single fields. Shared, computed, generated, confidential and inactive fields do not count. An empty optional pair is excluded. Zero and false count. Blank text, null and empty lists do not, even when deliberate. An intentional clear remains stored and the advisory count never fills it from a fallback. Only exact saved values count. Without source evidence a translated field cannot be reviewed.

A translated field may be unreviewed, reviewed against its present source fingerprint, or outdated after a source change. Completeness is independent of freshness and imposes no new publication requirement. Reverting the source to the reviewed content restores freshness. Removing a translation and creating it again starts a new review history. A review acknowledges the source only. The existing document version and every submitted fingerprint are checked together. No draft is rewritten.

### Example Usage

A product team changes only a Polish product description. Select English in the draft product list and open **Outdated** in the page checks. Open the product. A previously reviewed English title stays current. Inspect the description and its Polish source using the field review action. Save the corrected text before confirming. In **Translations**, expand the saved translation summary to confirm the listed pending fields together, up to 100 per action. Repeat for German. English reviews do not acknowledge the German description. If another editor changed the draft, refresh and check the new source before confirming.

## Content dependency graph

### Use Cases

- Check declared relationships, supported Rich Text links and media references in either direction.
- Inspect an image's current and historical usage before replacement.

### Example Usage

A museum editor opens an artist and chooses **More actions → Dependencies → Used by**. In **Graph**, select an exhibit, exhibition or article to inspect its fields and locales in the list. Choose **Expand references** to center the next neighborhood. Switch to **References** to inspect the media the artist record uses. **Collapse level** returns to the previous page. Use the publishing and deletion checks to confirm actual blockers.

An e-commerce editor opens an image in the Media Library. In its usage panel, select **Graph** and choose a product to isolate its references. Review working, published and historical uses in the list before removing the file.

Graph and list share an authorized page of 25 directed references (10 in media usage). Use the list for keyboard navigation and field links. Drag the graph background to pan or scroll with the keyboard. Multiple paths share a node. A circular arrow marks self-references. Expansion moves the focus up to four levels and skips visited records. Filters narrow the loaded page by title, model, field, kind and locale. Change direction or page to inspect another set. Incomplete analysis means an index, scan limit or unsupported field prevented exhaustive analysis. Ordinary text, external URLs and release membership do not create relationship edges.
