# Native module boundaries

Stage 16.9.A · Inventory at `fe41533f`. Start with the row for the feature and reserve shared files separately. Paths are relative to `packages/modules` for owners and `packages/aonida/src` for integration. One owner may cover several features.

## Ownership and dependencies

The last column reports outgoing production runtime imports across native folders outside Dashboard, including UI and SQL helpers. These are source dependencies, including legacy private calls. The configured dependency graph starts with `rbac → auth` in `auth/security.ts`, independent `inboxNotifications` since 16.9.B and explicit application registrations. Reciprocal folder imports do not imply a file cycle or authorize reciprocal module calls. Never copy them wholesale into required dependencies.

| Migration owner and exclusive paths | Domain responsibility | Integration to move or coordinate | Runtime peers |
| --- | --- | --- | --- |
| Auth · auth/ | authentication, sessions, users, teams, invitations, machine keys, RBAC, account preferences | application/security.ts selects factories. Move policy branches from application/instance.ts and api/admin-api.ts. Team Activity reads auth/postgres/access-control.ts but renders in dashboard/app/team-activity.tsx | content |
| Framework · execution/model-operations.ts | Generic CRUD, transactions, lifecycle operations and revisions | Keep model semantics in the compiler. Coordinate access, localization and outbox integration at the operation boundary | auth, content, jobs, localization, media, redirects |
| Content · content/ | Publication projections, document audit and activity, integrity, health, dependencies, native tags | Separate api/content-http.ts transport from publication and delivery policy. Coordinate application/tags.ts, dashboard/models and admin document routes | auth, jobs, localization, media, ordering, redirects, taxonomy |
| Content specialists · content/publication/, content/search.ts, content/postgres/search*.ts | scheduling, releases, editorial calendar, search ranking and projection | Reserve these paths before parallel Content edits. Move reserved job wiring, database/postgres/search-provisioning.ts decisions and CLI domain commands with the feature | included above |
| Media · media/ | uploads, catalog, usage, rendering, processing | api/public-media.ts and api/media-range.ts share delivery. Coordinate storage providers, reference pairs and editor controls | auth, content |
| Localization · localization/ | locale policies, project settings, translation, glossary | Coordinate locale validation in models/schema.ts, api/management.ts and dashboard/models/components/glossary.ts | comments, content, media |
| Collaboration · comments/ | discussion, editor presence and coordination | Move admin presence and coordination handlers together with document access checks. Keep presence separate from Auth session activity | auth, localization |
| Notifications · notifications/ | inbox, templates, mail delivery | Since 16.9.B, application/native-modules.ts selects inboxNotifications through Module.notifications. Keep delivery and templates with their owner. | auth, comments, jobs, localization |
| Jobs · jobs/ | job claiming, retries, worker state | Keep generic dispatch and transaction scope. Move feature-specific job definitions to the features using them | content |
| Workflows · workflows/ | durable plans, journal and authority | Coordinate app service construction and database/postgres/native-owners.ts. Preserve replay and authorization on resume | auth, jobs |
| Transfer · content-transfer/ | import/export and artifacts | Own transfer operations and jobs, coordinate admin handlers and generated clients | auth, content, jobs |
| Ordering · ordering/ | ordered collections | Coordinate built-in operations and shared hierarchy UI | content, localization |
| Taxonomy · taxonomy/ | hierarchy, distinct from native tags | Coordinate hierarchy operations, relation queries and Dashboard organizer | content, localization |
| Redirects · redirects/ | dormant redirect lookup | Keep disabled. Existing Content references do not enable it | content |

## Shared boundaries and migration order

1. **Composition and authority first.** Reserve application/app-services.ts, config.ts, instance.ts and the package barrels for one integration writer. Composition may select providers and declarations. Keep generic construction, per-App lifecycle, scoped execution, direct dependency checks and automatic facades in Framework. Move domain factory calls and built-in permission logic to their owners. Use Module.api, setup, permissions, jobs, subscriptions and workflows. Static references need required dependencies under models/module-ownership.ts. Dynamic calls pass through application/module-lifecycle.ts. Optional access cannot grant transitive authority.
2. **Data and effects.** Coordinate database/index.ts, database/postgres/index.ts, native-owners.ts, registered-owners.ts, reference-pairs.ts and models/{registry,schema}.ts. Shared pools, owner history, schema compilation and transactions stay generic. Reuse models, fields, extensions and explicit migrations. Keep stable IDs, physical names, indexes, protected values, revisions and history on extraction. Single logical IDs and many references use pair storage where applicable. Content maintains its reverse index separately. Preserve internal integrity constraints without adding business-table foreign keys to independent targets. Disabling never requests deletion. Keep outbox, search projection and cache invalidation tied to the original transaction and commit boundary.
3. **Transport and presentation.** Serialize edits to api/admin-api.ts, application/management-source.ts, execution/internal.ts, dashboard/api, dashboard/extensions/model-contributions.ts and application/dashboard-build.ts. Use explicitly exposed Management operations for business calls. Keep wire generation generic and browser-safe. The builder still injects a fixed native list, while independent authors use dashboard.entry, navigation, pages, slots and widgets. Content also imports Media and Comments UI, Media uses the Content graph and Ordering shares Taxonomy controls. Migrate these contributions through existing public extension points before proposing new APIs. Keep generic forms, lists, routing and cache retirement in Framework.

The [runtime import inventory](../../tooling/maintainers/native-imports.json) pins exact exceptional source and target pairs. Each native source owner above retires its private peer imports during its 16.9 migration. For shared files the target owner retires its edges with the corresponding migration, including model compiler helpers and the Dashboard Auth and Media facade bindings. Keep only reviewed composition and public contracts after migration. The Dashboard owner removes the fixed list and its temporary regression assertion when the last built-in entry migrates. Existing browser-only helpers may move to the public browser entry. Do not extend the inventory to silence new violations.

RBAC resolves the active user and current grants through `operationContext`. Publication schedules, releases, user jobs and linked notification emails rebuild that context at execution or delivery time. Content transfers use the same authorization snapshot for permission, record and field checks within each operation.

## Runtime migration snapshot

The [edge ledger](native-runtime-edges.csv) compares the 238 exceptions at `116bde64` with the migration on `58f2e7b2`. Resolve sources under `packages/` and targets under `packages/modules/`. The symbol columns describe emitted JavaScript, including lazy imports and re-exports. Five of the 24 retired pairs still carry erased types. The other 214 pairs remain assigned to native source owners or, for shared files, the target owner under the matrix above. The live guard uses the JSON inventory.

Pagination limits and page metadata now belong to the framework model layer. The cursor codec stays in server execution. Content and PostgreSQL use the same codec and token format. Model operations classify media replacement from the existing reference traversal, excluding weak references and poster paths.

Check configured peers independently. The native composition root selects Auth, RBAC and inbox notifications. RBAC explicitly requires Auth. A runtime import never grants access to a peer. The module ownership and PostgreSQL module runtime tests cover direct and captured calls, transaction visibility and rollback.

## Example Usage

A lending application can keep its article model at the root and register lending beside it. During extraction, move the unchanged article declaration once, preserve its storage identity and review the migration plan before applying anything.

```ts
import { Config, Module } from 'aonida'
import { article } from './models/article.js'
import { lending } from './modules/lending.js'

const editorial = Module({ name: 'editorial', models: [article] })
export default Config({ modules: [editorial, lending] })
```

If lending references article, declare editorial as a required dependency in lending. Run `bun run check:architecture` with staged workspace packages and the focused module ownership tests. Confirm that the move alone does not recreate storage against a disposable database before migrating persisted content.

### Content collection changes

The collection preview and execution path in `modules/content/collection-changes.ts` previously called `effectiveModelLocales` from `localization/localization.ts` at runtime. It now requests the effective policy from the current project's `getModelLocalePolicy` for localized models. Models without locale semantics use an empty locale list. The remaining `ProjectAPI` import is erased. The runtime inventory no longer grants this pair an exception.

### Content health

The Management API resolves effective model locales inside the same document read transaction as the health page. It skips the registry read for empty pages and unlocalized models. Content receives the locale codes alongside the selected language. This removes the runtime import of `effectiveModelLocales` from `localization/localization.ts` in `content/health.ts`.

### Public content changes

The application host binds Content’s projection and enqueue functions once per installation. Execution passes the active database transaction into both calls. The host resolves effective locales from that same transaction only when a public localized snapshot is needed. A missing locale registry still rejects publication. An outbox insert failure rolls back the content write.

This removes the runtime import of `snapshotPublicContent` and `enqueuePublicChanges` from `execution/model-operations.ts` to `content/public/outbox.ts`, and the import of `effectiveModelLocales` from the latter to `localization/localization.ts`. Both owners were already available at the application composition root.

### Automatic redirects on publication

Execution passes the model ID, before and after documents, locale and active transaction to the publication service. The host binds the installed Redirects configuration once per app. Redirects owns scope lookup, prefix selection, transition calculation and the batch write. A missing scope still aborts publication across all locales and scopes, including outbox writes. Models without path configuration require no redirect store.

This retires the runtime dependency from `execution/model-operations.ts` to `redirects/redirects.ts` for `modelPathEntries`, `configuredRedirectTransition` and `persistAutomaticRedirectBatch`. The composition root uses its existing Redirects dependency. The PostgreSQL publication test covers rollback and preservation of the prior public snapshot.

### Transactional hook jobs

The application host binds the installed modules’ job definitions to the current transaction’s enqueue store for both before and after hooks. The hook receives no job API when the store is absent. Worker-only registrations remain outside this binding. This retires the runtime import of `createJobTransactionAPI` from `execution/model-operations.ts` to `jobs/jobs-runtime.ts`. The document hook rollback test checks that rejecting deletion rolls back both jobs and that a successful retry executes each job once.
