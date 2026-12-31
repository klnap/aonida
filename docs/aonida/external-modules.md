# Independent business modules

## Use Cases

- A content team moves an existing catalog into its own package and keeps the original database history.
- A supplier ships inventory and orders together. Stores install either module or connect both through a third module.
- A warehouse operator uses a dispatch screen without general permission to edit orders.
- A campaign manager tags English articles through an authenticated integration.

## Start with the application

### Example Usage

An author directory and articles can start in one file. Omitted localization means document mode. Eligible fields follow the locale and the featured flag is shared.

```ts
import { Config, Model } from 'aonida'
import { boolean, reference, text } from 'aonida/fields'

export const author = Model({ name: 'author', schema: { name: text({ required: false }) } })
export const article = Model({
  name: 'article',
  schema: {
    title: text({ required: false }),
    description: text({ required: false }),
    featured: boolean({ required: false, localized: false }),
    author: reference('author', { required: false }),
  },
})
export default Config({ models: [author, article] })
```

### Example Usage — extract an existing model

Move the two named declarations unchanged into `models.ts`. Keep `author` at application level for now. Move `editorial` into a package later and change the import at the composition boundary.

```ts
import { Config, Module } from 'aonida'
import { article, author } from './models.js'

export const editorial = Module({ name: 'editorial', models: [article] })
export default Config({ models: [author], modules: [editorial] })
```

Keep the model name, ID prefix, table, field paths, relationships, localization, lifecycle, permissions, encryption namespace and keys stable. Never double-register the model. The same application history still maintains the table. On a disposable restored copy run `aonida models:inspect article --database --json` and `aonida migration:create check_move`. Expect no new file. Check live and draft values, ordered links and old revisions. Review search projection changes separately. Disable dependants together. Register `editorial({ enabled: false })` to keep storage visible to the planner while removing runtime access. Re-enable the same declaration to recover access. Removing code cannot describe retained fields to the planner.

A transfer to a different migration owner requires [reviewed adoption and replay evidence](progressive-modularization.md). An import change alone never grants ownership.

## One package with separate entry points

### Example Usage — inventory, orders and their integration

Put these exports in `src/index.ts` of an ESM package. A warehouse limit belongs to inventory. Only the integration needs to know whether an order exists and fits the limit. This check is advisory. For a reservation, recheck the stock and document version inside an [authorized Operation](business-operations.md).

```ts
import { api, Config, Model, Module, type ModulePeers } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

export const inventory = Module({
  name: 'inventory',
  options: z.strictObject({ limit: z.number().int().positive().default(5) }),
  services: { limit: ({ options }) => options.limit },
  api: ({ services }) => ({
    fits: (units: number) => Number.isSafeInteger(units) && units > 0 && units <= services.limit,
  }),
})
export const orders = Module({
  name: 'orders',
  models: [Model({ name: 'order', schema: { number: text({ required: false }) } })],
  api: () => ({
    exists: async (id: string) => !!await api.findById({ model: 'order', id }),
  }),
})

type Peers = ModulePeers<typeof inventory | typeof orders> & {
  notifications: { send(id: string): Promise<void> }
}

export const inventoryOrders = Module<Peers>()({
  name: 'inventoryOrders',
  modules: { required: ['inventory', 'orders'], optional: ['notifications'] },
  api: ({ modules }) => ({
    eligible: async (id: string, units: number) =>
      modules.get('inventory').fits(units) && await modules.get('orders').exists(id),
    hasNotifications: () => !!modules.optional('notifications'),
    notify: (id: string) => modules.optional('notifications', service => service.send(id)),
  }),
})

export const warehouse = Config({ modules: [inventory({ limit: 100 }), orders, inventoryOrders] })
export const stockOnly = Config({ modules: [inventory, orders({ enabled: false })] })
```

Compose the host with named imports from your package. Calling `app.services.inventoryOrders.eligible(id, 3)` within an authenticated scope uses the ordinary order read policy. Keep the `services` object private. Declare the APIs of direct peers in the type parameter and their names in `modules`. Startup rejects missing or disabled required peers, duplicates and dependency cycles. Optional calls skip an absent or disabled peer. Errors from an available callback propagate. Use an outbox subscriber or a job for external delivery after commit.

Only register the modules the host needs. Top-level imports execute JavaScript, so keep registration, service creation, subscriptions and scheduled work in framework declarations. A disabled declaration contributes no active handlers, permissions or UI. Close the App once during shutdown. Installed server code runs with process privileges. Review its source and migrations.

### Example Usage — portable contracts

A shipping package needs a stock check even when its host has no delivery calendar. Import provider declarations as types so the package can compile independently of any host, including one that omits the optional integration. Use the actual peer packages as development dependencies.

```ts
import { Module, type ModulePeers } from 'aonida'
import type { inventory } from '@warehouse/inventory'
import type { calendar } from '@warehouse/calendar'

type Peers = ModulePeers<typeof inventory | typeof calendar>

export const shipping = Module<Peers>()({
  name: 'shipping',
  modules: { required: ['inventory'], optional: ['calendar'] },
  api: ({ modules }) => ({
    available: (sku: string) => modules.get('inventory').availability({ sku }),
    nextDelivery: () => modules.optional('calendar', peer => peer.nextDelivery()),
  }),
})
```

`ModulePeers` derives keys from registered names and keeps the public input and output types of methods and operations. It also accepts configured modules. The type does not load a provider, expose its options, grant access or verify package versions. The host chooses compatible provider versions and registers them explicitly. A renamed provider cannot satisfy a required identity. Missing optional providers return `undefined`. Keep application-local `#aonida/facades` imports out of independently built packages. Use separate browser exports with type-only references to server contracts.

### Example Usage — package layout

Compile `src` to `dist` with declarations and relative ESM imports ending in `.js`. Expose compiled migrations in the files list. Keep the UI entry independent of the server entry. For a package that provides both, use an export map like this one.

```json
{
  "name": "@acme/business",
  "type": "module",
  "files": ["dist", "migrations"],
  "exports": {
    ".": "./dist/index.js",
    "./ui": "./dist/dashboard/index.js"
  }
}
```

Declare compatible peers for `aonida` and the React, TanStack and Zod packages you import directly. Use one matching React and Query runtime in the host. Include matching Node and React types for authoring. Install the packed dependencies outside the workspace, compile with `strict: true`, `declaration: true`, `skipLibCheck: false` and NodeNext, then check a second consumer with Bundler resolution. Pack with `bun pm pack`. Inspect the emitted declarations for private paths. Test Node and Bun with each module alone, together and disabled. A successful workspace build can hide missing dependencies.

## Pause and restore an optional package

Disable the module when the package stays installed. To remove the package, first remove its registration, runtime imports and generated browser entries. Check every required peer before restarting. A missing required peer blocks startup. An optional peer can be absent, but its absence must never grant access to an operation it governed.

Neither action authorizes a data purge. Keep the original module ID, package version, migration artifacts and a restorable backup. Compare the generated migration plan with the installed tables, storage owners and row inventory on an isolated copy. Stop if the plan drops retained storage or ownership cannot be established.

Keep workers and delivery paused during recovery. Restore the original owner and run `aonida migration:status --module inventory --json` for the inventory example. After a transactional failure, verify that the failed migration is still pending and its partial changes rolled back. Check other owners separately because an earlier owner may already have committed. Rehearse the corrected package and reviewed migration on the copy, then compare status, row IDs and storage ownership again. Follow [historical recovery](migrations.md#historical-recovery-and-mixed-versions) if recorded history differs from the package.

Before resuming, recheck current grants, active bindings and queued job IDs against the restored handlers. Do not assign pending work to a replacement package based on a matching job name alone. Confirm that completed work is not replayed.

## Schema extensions and upgrades

### Example Usage — a review flag

The catalog owner explicitly accepts fields from review. This is required when upgrading existing extension declarations. The field belongs to review and shares storage with the product. Field mode keeps the SKU shared. The translated label and review note vary by locale.

```ts
import { Config, Model, Module } from 'aonida'
import { boolean, text } from 'aonida/fields'

const product = Model({
  name: 'product', localization: 'field', allowExtensions: ['review'],
  schema: { sku: text({ required: false, unique: true }), name: text({ required: false, localized: true }) },
})
const catalog = Module({ name: 'catalog', models: [product] })
const review = Module({
  name: 'review', modules: { required: ['catalog'] },
  extensions: [product.extend({ schema: {
    reviewed: boolean().optional(), reviewerNotes: text({ localized: true, required: false }),
  } })],
})
export default Config({ modules: [catalog, review] })
```

A package adding fields to an application-owned model also needs consent. A host composing its own Config.extensions is trusted. A module-owned target additionally requires a direct required dependency. Existing paths cannot be replaced. The compiled schema checks new fields against ordinary access, localization, encryption and lifecycle rules. Check Dashboard layouts and permissions explicitly. Extension fields do not retroactively change the TypeScript definition of a separately exported base model.

The model's migration owner generates and reviews the combined schema. A distributed owner must ship the compatible upgrade. Keep new fields optional for old rows and revisions or supply a reviewed backfill. Rebuild search projections when indexed paths change. A disabled plain extension retains its columns. Keep extensions enabled with versioned or draft targets so snapshots preserve all fields. Disable both together or choose a separate related model for independent deployment, protected data or separate histories.

### Example Usage — two customers and one encrypted history

A supplier ships a stock table with exact serial matching. Use the same package at both sites and inject different secrets through each host. Generate the history in the author workspace. With `dist/index.js` as the server entry the following URL points at the package's migration directory.

```ts
import { Config, Model, Module } from 'aonida'
import { text } from 'aonida/fields'

export const inventory = Module({
  name: 'inventory', migrations: new URL('../migrations/owners/inventory/', import.meta.url),
  models: [Model({
    name: 'stock', localization: 'field',
    schema: {
      serial: text({ required: false, encrypted: true, unique: true }),
      caption: text({ required: false, encrypted: true, localized: true, unique: true }),
    },
  })],
})
export default Config({
  modules: [inventory],
  encryption: {
    activeKey: 'current', keys: { current: process.env.FIELD_KEY! },
    indexKey: process.env.INDEX_KEY!,
  },
})
```

1. Bootstrap an isolated development database using the starter history and `aonida migrate` before adding inventory. Configure independent random 32-byte base64 secrets as described in [encryption](encryption.md).
2. Register inventory and run `aonida migration:create stock --module inventory`. Review the forward migration. Compile the owner history from `migrations/owners/inventory/orm` to JavaScript in the same relative directory of the distribution. Ship one copy per migration and import `Migration` from `aonida/migrations`.
3. At each site register the installed module and run `aonida migrate` and `aonida migration:status --json`. Use the matching framework version. The registered runner resolves the generated logical exact identifiers against local index material. Keep the generated static mappings intact. Do not execute template SQL manually.
4. For an additive upgrade apply the old package first in the author fixture. Generate and ship a new migration. Verify clean replay, upgrade, unique conflicts and an empty second diff. Never edit a deployed migration.

During review, check that each quoted placeholder such as `"@exact:0"` refers to an entry in the migration's zero-based `exactIdentifiers` array. The registered runner rejects missing entries and malformed slot numbers. If a shipped file is damaged, recover the original artifact before retrying.

Existing physical lookup columns stay bound to the installation. Historical literal SQL and adoption baselines remain specific to their original binding. Preserve the index key during field key rotation and retain old decryption keys. A different lookup binding requires a separate offline rebuild with uniqueness verification. Automatic blind-index rotation is unsupported.

## Authenticated integrations and Native Tags

### Example Usage — serve a custom request

A custom endpoint needs two independent authorized reads. Pass the original Fetch request to `withRequest`. The host still owns its HTTP method, origin, CSRF, size limits and safe response handling.

```ts
import { api, type App } from 'aonida'

export function editorialPage(app: App, request: Request) {
  return app.withRequest(request, async () => ({
    articles: await api.find({ model: 'article', locale: 'en' }),
    authors: await api.find({ model: 'author', locale: 'en' }),
  }))
}
```

Authentication establishes a scoped actor and correlation ID. Reusing the same request inside that scope shares its identity. Other requests authenticate independently. Invalid or expired credentials fail before the callback. Await the work before returning. Current permissions still apply to every protected call. Independent server calls can pass `{ actor: identity.actor }` after `app.run(({ auth }) => auth.authenticate(request))` returns status `ok`.

Dashboard and Management handlers already establish their own execution boundaries. Local API calls in services, hooks and nested operations can inherit a current actor. Only a writable document transaction joins related writes. Use `app.api.execute` for an atomic business action. Jobs, workflows and durable event handlers run at separate boundaries. Carry stable references and use their supported authorization mechanisms. Never serialize a request actor into payloads.

### Example Usage — Christmas 2027

A manager creates a campaign once, tags a group of articles, then uses the existing document filter. Creating the hierarchy and assigning documents are independent steps.

```ts
import { tags, type App } from 'aonida'

export function startCampaign(app: App, request: Request, documentIds: string[]) {
  return app.withRequest(request, async () => {
    const root = await tags.create({ data: { name: 'Christmas 2027', color: '#dc2626' } })
    const child = await tags.create({
      data: { name: 'Products', color: '#16a34a', parentId: root.id },
    })
    await tags.assign({ model: 'article', documentIds, locale: 'en', ids: [child.id] })
    const catalog = await tags.find({ pagination: { mode: 'page', page: 1, limit: 50, total: true } })
    const articles = await app.api.find({
      model: 'article', locale: 'en',
      tags: { ids: [root.id], match: 'all', includeDescendants: true },
    })
    return { root, child, catalog, articles }
  })
}
```

Replace `app.api.tags({ action: 'list', pagination }, options)` with `tags.find({ pagination }, options)`. Both return a page. For assignments, replace `app.api.tags({ action: 'assign', ...input }, options)` with `tags.assign(input, options)`. Omit `options` inside an authenticated request to inherit its actor.

`findById({ id })`, `create`, `update({ id, data })` and `move({ id, parentId })` return the tag directly. Supply name and color together for metadata updates and include the description to retain it. Use a null parent to move to the root. `merge({ ids, targetId })`, `delete({ id, mode: 'promote' })` or `mode: 'branch'` and assignment operations return command results. The [Management wire format and limits](authorization-publication.md#commands-and-filters) are unchanged.

Use `assigned` with the resource scope to read `assignments[documentId]`. Pass those IDs as `expectedIds` to single-document `replace`. Reconcile a stale set before submitting again. Bulk `assign` and `remove` are idempotent. These four methods can join an authorized writable document transaction. Locks and grants still apply. Keep catalog changes and hierarchy maintenance outside it. Read-only and workflow transactions cannot enlist tag writes.

## Dashboard and Content boundaries

### Example Usage — dispatch an order

Expose the Dashboard config from `@acme/business/ui` and point the host's `dashboard.entry` at a file re-exporting its default. Use [record routes](dashboard.md#module-record-routes) and load the heavy view with `lazy`. Use the existing `aonida/ui` Drawer, fields, buttons and prompt. The schema imported by the browser must contain validation only. Import the server operation using `import type`.

For the Orders example, this function submits the saved ID and version with the key created when the user confirms. Keep that key and payload across a lost response. Discard the intent after confirmation or a definitive rejection. Review conflicts before submitting a changed payload.

```ts
import type { DashboardClient } from 'aonida/dashboard'
import type { shipOrder } from './operations/ship-order.operation.js'

export function confirmShipment(client: DashboardClient, id: string, version: number,
  idempotencyKey: string, signal: AbortSignal) {
  return client.execute<typeof shipOrder>('orders.shipOrder',
    { id, expectedVersion: version }, { idempotencyKey, signal })
}
```

Get the client from `useDashboardClient()`. Check `useBootstrap()` for session, grants and mutation availability. Keep pending state and form input local, prevent duplicate submissions, show field errors and confirm before leaving dirty forms. Pass cancellation signals and never assume abort undoes a committed operation. Refresh the affected query and call `useInvalidateDocument()` for the order and new activity. Leave unrelated editor drafts alone.

### Example Usage — generate public content types

After changing module registration run `aonida types:generate content.generated.ts` in the consuming app. Only eligible public models and fields in the active schema contribute. Keep private operational data, sensitive values and organizational tags on the server.

```ts
import { createClient } from '@aonida/sdk'
import type { ContentSchema } from './content.generated.js'

export const content = createClient<ContentSchema>({ url: 'https://cms.example.com' })
```

Keep SDK generation explicit and version the output with its consuming frontend. See [field capabilities](field-inventory.md#sensitive-fields) before publishing any projection.

## Example Usage — reserve one unit across two modules

A rental desk can keep fleet availability and order processing in separate modules of one versioned package. The fleet module owns each unit. The order module declares a required dependency on fleet and adds a pickup point with the owner's explicit consent. Its registered operation calls the fleet API inside the transaction. Store one versioned calendar per unit so overlapping requests contend on the same record.

```ts
import { fleet, rentals, reserve } from 'example-rentals'
import { Config } from 'aonida'

export const config = Config({
  modules: [fleet, rentals],
  encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! },
  delivery: { outbox: { source: 'https://rentals.example/', targets: [] } },
})
```

Use the operation from the same package in an authenticated handler after applying the reviewed application migrations.

```ts
const result = await app.api.execute(reserve, {
  unitId, orderId, expectedVersion, start: '2027-06-10', end: '2027-06-13',
}, { actor, idempotencyKey })
```

The maintainer repository includes the complete package source and a two-session regression under `examples/allocations`. Calendar read access includes other reservations on that unit. Keep calendar access scoped. Database contention may surface before the business overlap check. Refresh availability and reconcile the original request before retrying. Jobs and durable deliveries need a worker or scheduled batch, even when ordinary requests run without one.

## Public methods and permissions

### Example Usage

A lending team can publish a due-date calculation and declare a separate approval permission for administrators to assign through RBAC.

```ts
import { Config, Module } from 'aonida'

const inventory = Module({ name: 'inventory' })
const loans = Module({
  name: 'loans',
  modules: { required: ['inventory'], optional: ['notifications'] },
  permissions: { approve: { en: 'Approve loans', pl: 'Zatwierdzaj wypożyczenia' } },
  api: { overdue: (due: number, now: number) => due < now },
})
export default Config({ modules: [inventory, loans] })
```

Only functions on the API are public. Use the API factory when a method needs private application services. Keep helper functions local. Avoid callable properties and promise methods such as `then`. An approval operation must check `loans:approve` explicitly. Declaring a permission grants nothing. Preserve the action key when translating its label and never recycle a retired key for a different privilege.

Declare direct required dependencies for static references, including nested relationship targets and permissions. Optional integrations can use `modules.optional('notifications', peer => peer.send(message))` with a typed peer. An absent provider skips the callback. A failing provider propagates its error. Never make a mandatory access check optional.

To suspend lending, register `loans({ enabled: false })` and disable its mandatory dependents. Keep the declaration available to migration planning. When moving a model, remove its old registration in the same change, preserve model and field IDs, encryption settings and physical storage, and leave historical migrations with their original owner. Review the schema diff before applying anything. Moving a declaration alone should generate no DDL.

## Contribute inbox notifications

### Use Cases

A lending module can declare a renewal notice without registering its own delivery service. A host that disables the module also removes that notice from the active catalog. Existing comment and job notices keep their stored type names.

### Example Usage

Export the module from a package and register it in the application's modules array.

```ts
import { Module } from 'aonida'
import { Notification } from 'aonida/notifications'

export const loans = Module({
  name: 'loans',
  notifications: [Notification({
    name: 'loans.renewed',
    category: 'loans',
    channels: ['inApp'],
    messageKey: 'modules.loans.messages.renewed',
    validate: (value): value is Record<string, never> =>
      value !== null && typeof value === 'object' &&
      !Array.isArray(value) && Object.keys(value).length === 0,
  })],
})
```

Include the message key in the module's Dashboard translations. Keep payloads small and non-sensitive. A definition describes a notice and validates its data. It grants no permission to read the referenced document or send a notice on another user's behalf. Email requires a template and configured delivery.

The framework registers its built-in notices through the same module contract under `inboxNotifications`. Choose a distinct module name. Duplicate notification types fail validation before storage opens.

### Replace one notification presentation

Export the original notification alongside its module. An application can install a presentation module that imports that contract from the package.

```ts
import { Module } from 'aonida'
import { NotificationOverride } from 'aonida/notifications'
import { shipment } from '@fixture/loans'

export const brand = Module({
  name: 'brand',
  notificationOverrides: [NotificationOverride(shipment, {
    owner: 'inventory', channel: 'email', locale: 'pl',
    email: {
      owner: 'module:brand',
      present: ({ data }) => ({
        subject: 'Wysłano ' + data.number, preview: 'Wysłano', body: 'Przesyłka jest w drodze.',
      }),
    },
  })],
})
```

Registration requires the same validator and a matching owner, type and email channel. The registry resolves a canonical locale, then its language, a general override and finally the package default. Equal scopes conflict. Removing a presentation restores the package default. Inbox copy, recipients, consent and retries remain under the original definition. Queued work records its owner and fails closed if a namesake replaces that owner.

## Register an advisory content rule

### Use Cases

An editorial module can flag a draft without a summary. The editor sees a warning and can still save the record. A module can also consult a declared peer's synchronous policy when deciding whether to show a recommendation.

### Example Usage

```ts
import { Module } from 'aonida'

export const editorial = Module({
  name: 'editorial',
  qualityRules: [{
    id: 'summary',
    evaluate({ model, data, scope }) {
      if (model !== 'article' || scope !== 'shared' || data.summary) return []
      return [{
        field: 'summary',
        message: 'Consider adding a summary.',
        presentation: { key: 'modules.editorial.summary' },
      }]
    },
  }],
})
```

This example assumes a shared `summary` field on `article`. Register the message in the module's Dashboard translations. Checks run synchronously on a read-only copy of each inspected scope. Facade calls use the rule owner's declared dependencies even when the caller can access additional modules. Keep checks free of side effects. Put publication blockers in authoritative validation.
