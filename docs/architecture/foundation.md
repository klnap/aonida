# Application architecture

This is the implementation map for the integrated aonida distribution. Consumer setup and supported contracts are documented under [docs/aonida](../aonida/index.md). Feature details remain in their focused guides; this file records shared ownership and integration boundaries.

See the [Stage 06 execution review](unified-execution.md) for transaction paths, recovery evidence and workflow prerequisites. The [Stage 07 workflow design](workflows.md) covers experimental contracts and PostgreSQL proofs. The [Stage 08 implementation](native-workflows.md) ships through the framework and reuses PostgreSQL Jobs and the Outbox.

## Composition and ownership

Models own document data. Modules register behavior, Operations run business logic, Events describe outcomes and Jobs defer work. Providers supply infrastructure. Core enforces shared guarantees. Each App resolves its own registrations, initializes required dependencies first, allows optional edges only after startup, and disposes resources in reverse order. Public names map to stable persistence identities independently of presentation and file paths.

- createApp(config) composes one instance per application lifecycle. It owns PostgreSQL, MikroORM metadata, Kysely operations, authentication, configured providers, module event listeners, readiness, and orderly shutdown. startApp() is the HTTP host adapter over the same private application host; it is not another application factory.
- AppConfig is defined in app.config.ts and contains database, models, modules, and providers, with explicit authentication, Dashboard, media, and delivery policy only where those integrations need it.
- packages/aonida/src/application/ owns composition and lifecycle. packages/modules/ owns native domain models, operations, validation, business rules, and PostgreSQL query integrations. packages/providers/ owns replaceable technical adapters. The application composition boundary resolves dependencies once and validates deterministic module order and unique contributions.
- `Config()` accepts explicit imports. `Model.collection()` and `Model.singleton()` share the keyed field normalizer with `Module()` block and extension declarations. Factories in `aonida/fields` retain the storage discriminators, including `checkbox` for `boolean()`. Root and module models enter one model registry. The compiled logical schema drives persistence metadata, validation, API projections, Dashboard metadata, and TypeGen. PostgreSQL is the supported database; MikroORM owns metadata and the connection lifecycle, while Kysely-backed SQL remains the runtime query path.
- Declared migration owners have independent histories in public. Model-owned storage overrides module ownership. Native Redirects can opt in. Required native services use the owner histories below. The application retains the immutable history of their original creation.
- Model relationships are logical references expressed with `reference(to, { many })`. Target IDs and source-owned many-reference storage are ordinary indexed values, not PostgreSQL dependencies on target tables. Content checks all live references inside the transaction, including links carrying legacy weak metadata. Locale rows, revision rows, and relation source rows may retain only the exact foreign-key edges required by their owning model's storage lifecycle. Schema generation never drops a model's tables just because it is absent from the current configuration.
- The Content module maintains a scalar `content_reference_index` as a transactional reverse-reference projection. It has no foreign keys into model or module tables. The same schema-aware extractor feeds this projection and integrity checks; source writes, publication changes, Trash, restoration, and permanent purge update it in their owning transaction. Model-level transaction advisory locks coordinate reindexing with document mutations. New and changed documents are indexed immediately; an existing model is not trusted to use the index until its schema fingerprint has been explicitly reindexed. Before that, integrity checks keep using the authoritative bounded scan. Unregistered source owners in the index make destructive impact analysis unavailable and block deletion without disclosing their document contents.
- The migration diff emits reviewed, data-preserving drops for foreign keys on model-owned tables except lifecycle-internal edges, and creates the reverse-reference projection. The Playground and starter include an additive migration removing legacy model and notification-recipient reference constraints after the projection tables exist. It does not drop content tables or rewrite stored IDs. Reverse only an explicitly reversible latest registered migration. Retirement retains storage. Drain old application writers before applying the constraint-removal migration: older binaries do not participate in the new lock/index protocol.
- Operations receive { app, ctx, input } through app.api.execute(). The authentication boundary resolves the trusted Actor. A worker context or event payload alone grants no Operation authority. Nested work shares the admitted Actor and transaction. Durable effects use transaction-bound records or the Outbox as appropriate.

## Capabilities and providers

The public application exposes app.api, app.auth, app.notifications, app.email, app.media, app.storage, app.locale, app.events, app.jobs, and app.logger. Each capability belongs to its native module or the application foundation; technical providers are replaceable and optional where unrelated application work can proceed without them.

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

## Application composition and module lifetimes

Each App owns one strict Awilix PROXY root in `application/service-container.ts`. Only the composition layer registers services. The root receives the existing database and schema by value. Lazy ordering, hierarchy, tags and media factories reuse domain functions. Publication and release scheduling resolve the registered Jobs singleton through a deferred accessor, replacing the forward mutable Jobs variable. Media cleanup resolves its service on demand. Jobs are resolved at startup to validate handlers. Keep explicit factories for content transactions, authentication, project initialization and workflow coordination.

Private factories use distinct symbol keys per owner and service. The owner sees a frozen set of named getters. No cradle or DI contract crosses the application boundary. Awilix provides singleton, scoped and transient lifetimes. Ordinary requests allocate no DI scope. The existing per-App execution scope carries identity, correlation and transaction participation. Never inject request state into application singletons. Dependency declarations control visibility, while operation access and the current actor control authorization.

The host coordinates cancellation, draining and reverse owner cleanup, including partial setup. The container owns cache disposal. The host closes the existing database and configured providers under their respective ownership contracts. Never register the same cleanup in both places. See [module activation](../aonida/models-modules-providers.md#disable-remove-and-reactivate) before changing ownership.

## Stage 16 modular framework roadmap

Wave 1 covers module composition and extraction (16.1), trusted execution (16.2), authentication (16.3) and RBAC enforcement (16.4). Core owns compilation, lifecycle and transaction coordination. Infrastructure supplies persistence and transports. Domain features use the [public module contract](../aonida/external-modules.md). Only the host can select trusted identity and enforcement implementations. Missing mandatory security capabilities must prevent startup.

Subsequent stages are planned in this order.

- 16.5 — Services, Operations & Automatic CRUD
- 16.6 — Facades & Developer API
- 16.7 — HTTP API & Transport
- 16.8 — Dashboard Extensibility
- 16.9 — Native Modules Migration
- 16.10 — Core Cleanup & Simplification
- 16.11 — External Module Qualification

Redirects stays disabled in the playground. Preserve its tables and implementation. Moving remaining domain features to modules belongs to 16.9.
