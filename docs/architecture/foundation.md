# Application architecture

This is the implementation map for the integrated aonida distribution. Consumer setup and supported contracts are documented under [docs/aonida](../aonida/index.md). Feature details remain in their focused guides; this file records shared ownership and integration boundaries.

See the [Stage 06 execution review](unified-execution.md) for transaction paths, recovery evidence and workflow prerequisites. The [Stage 07 workflow design](workflows.md) covers experimental contracts and PostgreSQL proofs. The [Stage 08 implementation](native-workflows.md) ships through the framework and reuses PostgreSQL Jobs and the Outbox.

## Composition and ownership

Models own document data. Modules register behavior, Operations run business logic, Events describe outcomes and Jobs defer work. Providers supply infrastructure. Core enforces shared guarantees. Each App resolves its own registrations, initializes required dependencies first, allows optional edges only after startup, and disposes resources in reverse order. Public names map to stable persistence identities independently of presentation and file paths.

- createApp(config) composes one instance per application lifecycle. It owns PostgreSQL, MikroORM metadata, Kysely operations, authentication, configured providers, module event listeners, readiness, and orderly shutdown. startApp() is the HTTP host adapter over the same private application host; it is not another application factory.
- AppConfig is defined in app.config.ts and contains database, models, modules, and providers, with explicit authentication, Dashboard, media, and delivery policy only where those integrations need it.
- packages/aonida/src/application/ owns composition and lifecycle. packages/modules/ owns native domain models, operations, validation, business rules, and PostgreSQL query integrations. packages/providers/ owns replaceable technical adapters. The application composition boundary resolves dependencies once and validates deterministic module order and unique contributions.
- `Config()` accepts explicit imports. `Model()` and `Model({ singleton: true, … })` share the keyed field normalizer with `Module()` block and extension declarations. Factories in `aonida/fields` retain the storage discriminators, including `checkbox` for `boolean()`. Root and module models enter one model registry. The compiled logical schema drives persistence metadata, validation, API projections, Dashboard metadata, and TypeGen. PostgreSQL is the supported database; MikroORM owns metadata and the connection lifecycle, while Kysely-backed SQL remains the runtime query path.
- Declared migration owners have independent histories in public. Model-owned storage overrides module ownership. Native Redirects can opt in. Required native services use the owner histories below. The application retains the immutable history of their original creation.
- Model relationships are logical references expressed with `reference(to, { many })`. Target IDs and source-owned many-reference storage are ordinary indexed values, not PostgreSQL dependencies on target tables. Content checks all live references inside the transaction, including links carrying legacy weak metadata. Locale rows, revision rows, and relation source rows may retain only the exact foreign-key edges required by their owning model's storage lifecycle. Schema generation never drops a model's tables just because it is absent from the current configuration.
- The Content module maintains a scalar `content_reference_index` as a transactional reverse-reference projection. It has no foreign keys into model or module tables. The same schema-aware extractor feeds this projection and integrity checks; source writes, publication changes, Trash, restoration, and permanent purge update it in their owning transaction. Model-level transaction advisory locks coordinate reindexing with document mutations. New and changed documents are indexed immediately; an existing model is not trusted to use the index until its schema fingerprint has been explicitly reindexed. Before that, integrity checks keep using the authoritative bounded scan. Unregistered source owners in the index make destructive impact analysis unavailable and block deletion without disclosing their document contents.
- The migration diff emits reviewed, data-preserving drops for foreign keys on model-owned tables except lifecycle-internal edges, and creates the reverse-reference projection. The Playground and starter include an additive migration removing legacy model and notification-recipient reference constraints after the projection tables exist. It does not drop content tables or rewrite stored IDs. Reverse only an explicitly reversible latest registered migration. Retirement retains storage. Drain old application writers before applying the constraint-removal migration: older binaries do not participate in the new lock/index protocol.
- Operations receive { app, ctx, input } through app.api.execute(). The authentication boundary resolves the trusted Actor. A worker context or event payload alone grants no Operation authority. Nested work shares the admitted Actor and transaction. Durable effects use transaction-bound records or the Outbox as appropriate.

## Capabilities and providers

The public application exposes app.api, app.module.get('auth'), app.notifications, app.email, app.media, app.storage, app.locale, app.events, app.jobs, and app.logger. Each capability belongs to its native module or the application foundation; technical providers are replaceable and optional where unrelated application work can proceed without them.

- Only optional development Remote MCP OAuth uses Better Auth. PostgreSQL sessions and IAM records are authoritative. Protected setup, session verification, API-key grants, delegated OAuth grants, and operation access checks remain server-owned.
- Email composes React Email messages and delegates delivery to the configured email adapter. The default development adapter does not deliver. Email send is synchronous; queued delivery must be explicitly requested by a feature.
- Storage providers are named by purpose. Local Storage is the development default; Sanity remains a provider-specific external asset store. Storage, upload transport, media metadata, and browser/server processing are separate boundaries.
- Translation is optional. Localized content operations work without a translation provider; external content requires explicit policy. Suggestions are returned for explicit acceptance.
- app.events supports synchronous handlers and explicit durable declarations with stable subscriber IDs. Durable events are written to the PostgreSQL Outbox in the owning transaction. Delivery is at-least-once and consumers must be idempotent.
- Native Jobs state and execution currently remain PostgreSQL-owned. The optional `aonida/jobs/bullmq` entrypoint uses BullMQ 6.7.13 with Redis or its PostgreSQL backend for recurring worker wakeups; it calls `app.processJobs()` and does not own aonida execution records, retries, or transaction-bound job writes. The PostgreSQL backend is compatible with PostgreSQL 13+ (14+ recommended), while this adapter is not yet a BullMQ-owned queue migration. BullMQ schema migrations are explicit and library-owned. See [Jobs and scheduling](../jobs.md).
- No process-global app, provider registry, dependency injection container, workflow service, implicit scheduler, or synchronous job fallback is used. Missing optional capabilities fail explicitly at the operation that requires them.

## Interfaces and browser boundary

The public Content API, authenticated Admin API, and internal application operations have separate contracts. They reuse module operations and domain services; transport adapters do not own a parallel content implementation. The Dashboard calls the Admin API, and the standalone @aonida/sdk calls the public Content API.

The Dashboard is shipped by the single aonida package and can be replaced or extended using aonida/dashboard, aonida/ui, and aonida/icons. Its source is split from server application composition; the browser bundle does not import PostgreSQL, MikroORM, Kysely, Better Auth server setup, provider credentials, or Node-only application modules. Native views use the same owned components and extension contracts available to consumers.

The design system owns its component source following the shadcn source model. Base UI is the standard interaction foundation; React Aria Components is used for advanced tree interactions; native HTML is preferred when sufficient. Tailwind CSS v4 and Tailwind Variants provide styling. The pinned Medusa 2.23.2 preset and icon package provide tokens and iconography only; Medusa UI and its Dashboard are not production dependencies. /dashboard/ui-playground is the authoritative component catalog.

The aonida/testing subpath reuses application composition and replaces public provider boundaries with per-instance fakes. It is not re-exported from the normal entrypoint. Fakes do not establish PostgreSQL, provider, BullMQ, or end-to-end guarantees; use disposable PostgreSQL databases for integration tests.

## Reference benchmark evidence

`packages/aonida/scripts/reference-benchmark.ts` compares FK, unchecked, source-owned index, shared transactional index, and the Content API against disposable loopback PostgreSQL. On PostgreSQL 18.7 with 500 source/target pairs and three references per source, raw incoming-lookup p50/p95/p99 were 0.187/0.432/0.513 ms (FK), 0.162/0.295/0.335 ms (unchecked), 0.216/0.260/0.275 ms (source index), and 0.222/0.288/0.369 ms (shared index). The integrated Content API after explicit reindex measured 5.309/6.254/8.109 ms for incoming draft integrity lookup, 13.107/14.217/16.792 ms for creates, 14.944/18.958/21.507 ms for reference updates, and 5.019/7.411/9.507 ms for reference filtering/sorting/pagination. The shared-index synthetic fixture occupied about 1.41 MB versus 0.70 MB for the FK fixture; it is not used as the model query index, which continues to filter and sort against scalar content columns before pagination. These are bounded local measurements, not production benchmarks. The FK case is a database-enforced baseline; unchecked references are only a speed lower bound and do not provide equivalent integrity. The shared transactional index was selected for its indexed incoming dependency lookup and lack of physical target-schema dependencies.

## Content query semantics

The public query planner rejects root sorting through relationships (single or many) because no cross-reference sort contract is defined. Nested related-record selections may sort on authorized scalar target fields; many-reference nested results have a bounded limit and use target ID as a deterministic tie breaker. Many-reference filters require explicit `some`, `none`, or `every` quantifiers. Relationship predicates compile as `EXISTS` or scalar subqueries, so they do not multiply root rows. Model visibility and authorized source projections are applied in PostgreSQL before filters, exact counts, stable ID-tiebroken ordering, and pagination. Missing or perspective-invisible targets do not resolve in projections. Query depth, expansion, nested limits, and response bytes are bounded.

## Durable compatibility

Some persisted identifiers retain historical cms or tbd.cms strings: IAM table names, migration names, job names, and Outbox event types. They are storage and delivery contracts with existing data or consumers, not current application API terminology. Renaming them requires an explicit data and consumer compatibility migration and is outside this consolidation.

The BullMQ integration remains a wakeup adapter; PostgreSQL owns job state, retries and schedules. Durable `app.jobs.batch()` and `app.jobs.chain()` APIs are implemented with PostgreSQL persistence and focused tests for aggregate status, chain failure, retry and lease recovery. Their Dashboard aggregate view and group-level cancellation are not implemented. Complete ordinary-user authorization coverage remains partial. Do not describe the BullMQ engine consolidation or broad Dashboard workflows as complete.

## Native PostgreSQL ownership

The application migrator replays the supplied SQL journal and MikroORM files in order. A historical prefix ending before `Migration20261212060000_managed_media` remains a historical database. A bare current install uses the distributed starter history after `FrameworkSchema0001`. The loader does not fill gaps in a supplied starter history. At the managed Media boundary the migrator applies the reviewed `Native0001_<id>` transitions, then later application migrations. The original migrations still use the following namespaces during replay. The forward transition moves their tables and histories into public within the same transaction. The first generation of registered manifests used hashed schemas. Conversion of active registered histories follows the application transaction. See [upgrade and locking requirements](../aonida/migrations.md).

| Native ID | Historical PostgreSQL schema | Responsibility |
| --- | --- | --- |
| auth | auth | Aonida accounts, sessions, OAuth, keys and preferences together with IAM users, administrators, invitations, teams, roles and grants |
| localization | aonida_localization | Locale registry, policies and project settings |
| content | aonida_content | Trash, activity and revision links, reverse reference index and state, Query Playground persistence |
| comments | aonida_comments | Threads, comments and editor presence |
| notifications | aonida_notifications | Inbox and preferences |
| publication | aonida_publication | Releases and publication schedules |
| jobs | aonida_jobs | Executions, attempts, groups, schedules and worker leases |
| transfer | aonida_transfer | Private import and export artifact metadata |
| outbox | aonida_outbox | Transactional events and delivery state |
| media | aonida_media | Managed media, media_reference, index state and renditions |
| ordering | aonida_ordering | Rankings, positions, scope versions and sources |
| workflows | aonida_workflows | Workflow definitions and execution |
| hierarchy | aonida_hierarchy | Hierarchy settings and nodes when required or previously installed |

The application keeps its own history, unassigned models and default Redirects in public. Registered owners use the same namespace for records, revisions, pair tables and projection functions. The migrator records catalog identities in public.aonida_storage_owners. Normal operations use compiled table names. PostgreSQL extensions are shared infrastructure. Content search remains an explicitly provisioned, rebuildable projection in `public.aonida_search_entries`. Its logical Media cursor follows the managed table. Search triggers run on backing records.

The adapter supplies domain query contracts on the active EntityManager's Kysely context. For example, Jobs supplies the terminal execution predicate used by Transfer. Media supplies the SQL for its central usages. Standard authentication reuses the application pool. Development OAuth retains separate connections. No owner creates a separate application runtime pool.

The adoption manifest enumerates physical tables and required columns. PostgreSQL moves the tables in place with their indexes and constraints. Views follow relation identity. The Media transition updates text bodies of generated projection functions, including retained owners. Readiness compares owner histories and relations, checks for duplicate placement and rejects cross-schema foreign keys involving managed tables. This is a structural check, not a full drift comparison of every function or constraint.

## Module boundaries

Core modules and application modules follow the same convention. Directory names describe ownership. Registration is explicit and independent of file discovery.

| Location | Responsibility |
| --- | --- |
| `index.ts` | Public imports for consumers and application composition |
| `module.ts` | Default `Module()` declaration with named models and services |
| `models/` | Default `Model()` declarations with keyed schemas |
| `services/` | Business logic, both public and private, grouped as the author chooses |
| `contracts/` | Shared types and explicitly exported contracts |
| `dashboard/` | Browser registration, views and components |
| `tests/` | Module behavior and contract tests |
| `postgres/` | Optional persistence adapters, including Auth access control and layout preferences |

Create a directory when it has a responsibility. Keep migrations in their existing owner history. Keep helpers next to the services that use them. Several functions may share a file. Only entries in `Module({ services: ... })` become facade methods. Neither an export from a file nor its location registers a service.

Call a peer through `module.get()` with a declared direct dependency. Import shared types and policy functions through public contracts. Dependency Cruiser checks cross-module imports, including type-only references, in the framework and application module roots. Existing native dependencies are tracked separately in the [import inventory](native-module-boundaries.md).

### Choosing a service context

A pure function receives only its declared arguments. Use method syntax for inferred `this.options`, `this.module` and `this.app`. Arrow functions capture lexical `this`. In a separately compiled file use an explicit receiver contract when needed. Auth groups methods with `ThisType<AuthContext>` because it also needs host-owned authentication resources. Keep the receiver per App. Read the current actor, request and transaction at invocation time. Never cache them on a module.

The App execution scope uses AsyncLocalStorage. Imported facades resolve the active App and owner on each call. Module lifecycle binds methods to an immutable receiver and checks direct dependencies even for captured methods. A service inherits active execution but has no automatic authorization or transaction boundary. Use [Operations](../aonida/business-operations.md) when a call requires validated input, access policy, transactional execution or exposure through a Management contract.

## Application composition and module lifetimes

Each App owns one strict Awilix PROXY root in `application/service-container.ts`. Only the composition layer registers services. The root receives the existing database and schema by value. Lazy ordering, hierarchy, tags and media factories reuse domain functions. Publication and release scheduling resolve the registered Jobs singleton through a deferred accessor, replacing the forward mutable Jobs variable. Media cleanup resolves its service on demand. Jobs are resolved at startup to validate handlers. Keep explicit factories for content transactions, authentication, project initialization and workflow coordination.

The module lifecycle binds ordinary service methods to the owning App. The resolver enforces declared dependencies. Actor and transaction data are read from the active execution scope on each call.

The host coordinates cancellation, draining and reverse owner cleanup, including partial setup. The container owns cache disposal. The host closes the existing database and configured providers under their respective ownership contracts. Never register the same cleanup in both places. See [module activation](../aonida/models-modules-providers.md#disable-remove-and-reactivate) before changing ownership.

## Stage 16 modular framework roadmap

Wave 1 covers module composition and extraction (16.1), trusted execution (16.2), authentication (16.3) and RBAC enforcement (16.4). Core owns compilation, lifecycle and transaction coordination. Infrastructure supplies persistence and transports. Domain features use the [public module contract](../aonida/external-modules.md). Only the host can select trusted identity and enforcement implementations. Missing mandatory security capabilities must prevent startup.

### 16.5 — Operations, automatic CRUD and unified module API

The [operation contract](../aonida/business-operations.md) distinguishes queries and mutations. Module.services is the sole public server method surface. Private helpers remain ordinary code. A public descriptor compiles into the existing registry under module name plus method key. Explicitly named operations can also participate privately in workflows. No duplicate method, facade, controller, export or service registration is required. DI remains internal. Standard model actions go through the shared application API irrespective of declaration location.

Preserve model IDs, migration ownership and table identity during extraction. Use the existing relationship tables and integrity checks across owners. Avoid direct cross-owner foreign-key columns and separate Link declarations. Removing a relationship must not require rewriting unrelated records. Redirects stays disabled and excluded. Preserve its implementation and data.

Stages 16.6–16.8 implement application bindings, Management transport and composable Dashboard entrypoints. See the [qualification ledger](../feature-completion.md#stage-16-wave-2) for the tested scope. Stages 16.9–16.11 remain planned.

### 16.6 — Automatic Facades

Implemented server imports use the application-local [package mapping](../aonida/application.md#runtime-facades). Development and build generate bindings from the enabled module registry. A named export of the exact registered provider lets generation infer its API independently of the default configuration. See the [schema-derived fallback](../aonida/application.md#runtime-facades) for remaining recursive handlers.

```ts
import { api, module, cache, jobs, media, inventory, loans } from '#aonida/facades'

const auth = module.get('auth')
const actor = auth.current()
const user = auth.getUser()
const articles = await api.find({ model: 'article' })
await loans.approve({ id: loanId, expectedVersion: 4 })
```

Derive the facade from Module.name and Module.services for every owner. Omit empty facades. No flags, classes, duplicate registrations, service locator, manual resolve call or ordinary app prefix. Resolve at invocation under the current application, request, direct dependencies and transaction. Never introduce a mutable global application or user. External modules compile independently with portable typed dependencies.

Package-local imports map to generated JavaScript and adjacent declarations. An independent package cannot use the importing application's package map. Accept generated bindings at the application boundary and derive server peer types with ModulePeers. Treat serverless deployment and broader packaging matrices as unqualified.

### 16.7 — HTTP API and transport

Derive safe transport descriptions, OpenAPI and ordinary clients from explicitly exposed operations. Separate server methods, protected Management, public Content, custom endpoints and MCP capabilities. Public module membership never confers network access. Preserve authentication, RBAC, record and field authorization, origin and CSRF checks, rate and body limits, input and output validation, cancellation, correlation, stable errors and transaction integrity. Avoid handwritten controllers for ordinary operations. Never serialize server implementation details.

### 16.8 — Composable Dashboard

Generated and external views share public components, hooks, contracts and a rendering engine. No privileged internal renderer.

#### A. Dashboard facades

```tsx
import { api, auth, loans } from '#aonida/dashboard/facades'

const user = auth.useUser()
const actor = auth.useActor()
const canApprove = auth.useCan('loans:approve')
const articles = api.useFind({ model: 'article' })
const article = api.useFindById({ model: 'article', id })
const statistics = loans.useStatistics({})
const approve = loans.useApprove()
await approve.mutateAsync({ id: loanId, expectedVersion: 4 })
```

Expose only browser-authorized operations. Generate typed reactive hooks by explicit kind. Preserve native TanStack Query results and advanced queryOptions() and mutationOptions() access, plus infiniteQueryOptions() for compatible paginated operations. No redundant public useQuery, useMutation or useInfiniteQuery wrappers. Keep credentials, private services, database and server code out of browser bundles.

Auth owns the public RBAC domain and contributes its browser features through the same mechanisms as external modules. Keep trusted enforcement internal. No separate RBAC facade, Core useAuth hook, domain authentication in Dashboard Core, generic Action component or parallel action execution. Administrators manage roles and grants. Modules declare permissions only.

#### B. Headless view state

Use useDetailView() for the document and refresh, useForm() for values, dirty state and submission, useListView() for results, pagination, filters, selection and refresh, and useField('title') for value, setValue, error, required, readOnly and locked. Consume parent context without independent requests or duplicate form stores.

#### C. Data presentation

DataTable, DataList and DataGrid accept mutually exclusive model and compatible custom query sources. Use TanStack Query, Table where applicable and Virtual for large lists and grids. Default to server-side numbered pagination in administrative tables. Use cursor loading, bounded page retention and native infinite queries for large pickers, media grids, relationships, hierarchies, activity timelines and selection interfaces. Export independently reusable VirtualList and VirtualGrid through aonida/ui. Preserve scroll, accessibility, keyboard navigation and selection.

```tsx
<DataTable model="loan" columns={['reference', 'borrower', 'returnDate']} />
<DataList model="loan">{loan => <LoanCard loan={loan} />}</DataList>
<DataGrid model="exhibit">{item => <ExhibitCard exhibit={item} />}</DataGrid>
<DataTable query={loans.overdue} input={{ days: 30 }} columns={['reference', 'borrower', 'daysOverdue']} />
```

#### D. Compound components and Composer

Automatic ListView and DetailView use the same public contracts as external modules. Progress through configuration, local render overrides and fully composed children. Root providers own resource state without imposing layout. Registered extensions compose into the default region first. A local override receives renderDefault() to include that result or may replace the region entirely. Host registration overrides apply before ordering. Visibility never grants authority.

| Family | Members |
| --- | --- |
| Page | Header (Title, Description, Controls, Breadcrumbs), Toolbar, Main, Aside, Footer |
| ListView and DetailView | Root |
| Toolbar | Start, End |
| Tabs | Item |
| Pagination | Previous, Next, Pages, PageSize, Summary |
| Form | Header, Footer, Section, Group, Row, Collapsible, Field, Fields, Array, Submit, Reset, Errors |

Page.Title reads the current resource title. Page.Controls only arranges controls. Domain modules supply publication, history, presence and comments. Composer stays internal. Form.Section changes layout without changing data. Form.Group establishes a data path. Typed render callbacks bind field names to a model. Independent JSX children cannot inherit generic arguments from a parent.

##### Example Usage

A registrar can place the author beside the article editor and retain the existing save flow. A lending team can use a separate mutation form for extensions without granting unrestricted document editing.

```tsx
<DetailView.Root model="article" id={id}>
  <Form>
    <Page>
      <Page.Header><Page.Title /></Page.Header>
      <Page.Toolbar><Page.Controls><Form.Submit /></Page.Controls></Page.Toolbar>
      <Page.Main><Form.Field name="title" /></Page.Main>
      <Page.Aside><Form.Field name="author" /></Page.Aside>
    </Page>
  </Form>
</DetailView.Root>

<Form operation={loans.extend} defaultValues={{ id: loan.id, expectedVersion: loan.version }}>
  <Form.Field name="returnDate" />
  <Form.Field name="reason" />
  <Form.Submit>Extend loan</Form.Submit>
</Form>
```

Use the same renderer and field state for JSX and declarative configuration.

```ts
const dashboard = {
  composer: {
    main: [{ tabs: [
      { label: 'Content', fields: ['title', 'slug', 'content'] },
      { label: 'SEO', fields: ['seoTitle', 'seoDescription'] },
    ] }],
    aside: ['cover', 'author'],
  },
}
```

Support typed paths, permissions, conditional visibility, read-only fields, validation, unsaved changes, autosave, locks, collaboration, localization, responsive layout, keyboard access, accessible tabs, focus restoration, errors in inactive tabs, empty groups, lazy editors and value retention across unmounts. Operation forms reuse form infrastructure and safe client validation metadata. Server validation remains authoritative.

#### E. Extensions and invalidation

```tsx
import { Dashboard } from 'aonida/dashboard'
export default Dashboard({ pages: [{ path: '/loans', label: 'Loans', component: LoansPage }] })
```

Isolate browser entrypoints. Support navigation, pages, widgets, tabs, settings, collection and document extensions, custom fields, keyboard shortcuts, Command Palette and browser facade contributions. Selectively invalidate using committed change evidence. Share QueryClient, isolate identity, propagate cancellation and bound memory. Avoid global refetch, repeated unchanged reads, per-navigation discovery, per-button permission requests and blanket polling.

#### F. Shell, slots and branding

Use Medusa UI as the visual foundation behind replaceable aonida/ui and aonida/icons exports. Retain the existing ColorPicker. Shell and Sidebar offer defaults and compound parts. Routing, session isolation, shared queries and unsaved navigation protection survive layout replacement. Delay global progress until navigation blocks and respect reduced motion.

Auth contributes its account menu to sidebar.footer. Collaboration independently contributes team activity. Core owns locations. Modules own stable qualified identities and typed custom slots. Validate direct dependencies, duplicate IDs, mandatory references and cycles at registration. Apply host replacements, disables and position changes before compiling relative before/after constraints. Break ties among available nodes by ascending order (default 100, examples in tens) then stable ID. Ignore missing optional targets. Empty slots render nothing. Isolate optional widget failures without masking authorization or critical errors.

Branding name and logo are optional. Default localized titles use `{title} | {name}`. Resolve explicit page overrides before templates. Use only authorized display data for model view metadata and clear it on identity changes. Set language, direction, favicon, theme colors and private noindex/nofollow without extra requests. Public SEO remains deferred.

#### Example Usage

The installed lending fixture exports its module registrations separately from its Dashboard entry. The application registers inventory and loans in Config.modules and supplies the generated hooks in its browser entry.

```tsx
import { auth, loans } from '#aonida/dashboard/facades'
import { Dashboard } from 'aonida/dashboard'
import { loansDashboard } from '@fixture/loans/dashboard'

export default Dashboard({ modules: [loansDashboard({ auth, loans })] })
```

The example package lives in `tooling/maintainers/fixtures/loans`. Its identifier is local to qualification. See [form composition](../aonida/forms.md) and [data presentation](../aonida/data-presentation.md) for standalone and inherited sources.

### 16.9 — Native Modules Migration

See the [ownership matrix and migration boundaries](native-module-boundaries.md) before reserving files.

Move Auth with RBAC, Content, Localization, Media, Tags, Search, Revisions, Activity and Audit, Comments, Collaborative Editing, Scheduling, Releases, Workflows, Content Health and Content Dependencies onto public contracts. Generated Dashboard views use the same public facades and components. Add general extension points for missing capabilities. Never grant undocumented first-party privileges. Exclude Redirects.

### 16.10 — Core Cleanup and Simplification

Eliminate obsolete contracts, redundant wrappers and registration mechanisms, parallel execution paths, unnecessary compatibility layers and domain dependencies in Core, and competing component implementations. Consolidate documentation, exports and architecture enforcement.

### 16.11 — External Module Qualification

Install an independent npm business module using public mechanisms only. Verify models, automatic CRUD, dependencies, permissions, authentication, operations, generated server and Dashboard facades, Management API, compound components, custom pages, transactions, migration ownership, extraction, activation and deactivation on Node and Bun. Qualify Vite and installed browser artifacts. Use a minimal reference application. Atlas remains out of scope.
