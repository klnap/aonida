# Application architecture

This is the implementation map for the integrated aonida distribution. Consumer setup and supported contracts are documented under [docs/aonida](../aonida/index.md). Feature details remain in their focused guides; this file records shared ownership and integration boundaries.

## Composition and ownership

- createApp(config) composes one instance per application lifecycle. It owns PostgreSQL, MikroORM metadata, Kysely operations, Better Auth, configured providers, module event listeners, readiness, and orderly shutdown. startApp() is the HTTP host adapter over the same private application host; it is not another application factory.
- AppConfig is defined in app.config.ts and contains database, models, modules, and providers, with explicit authentication, Dashboard, media, and delivery policy only where those integrations need it.
- packages/aonida/src/application/ owns composition and lifecycle. packages/modules/ owns native domain models, operations, validation, business rules, and PostgreSQL query integrations. packages/providers/ owns replaceable technical adapters. The application composition boundary resolves dependencies once and validates deterministic module order and unique contributions.
- Root and module models enter one model registry. The compiled logical schema drives persistence metadata, validation, API projections, Dashboard metadata, and TypeGen. PostgreSQL is the supported database; MikroORM owns metadata and the connection lifecycle, while Kysely-backed SQL remains the runtime query path.
- Operations receive { app, ctx, input } through app.api.execute(). A trusted Actor comes from the authentication boundary or a trusted system worker; caller-provided identity and permission claims never establish authority. Nested work shares the admitted Actor and transaction. Durable effects use transaction-bound records or the Outbox as appropriate.

## Capabilities and providers

The public application exposes app.api, app.auth, app.notify, app.email, app.media, app.storage, app.locale, app.events, app.queue, and app.logger. Each capability belongs to its native module or the application foundation; technical providers are replaceable and optional where unrelated application work can proceed without them.

- Better Auth remains internal to the native authentication module. PostgreSQL sessions and IAM records are authoritative. Protected setup, session verification, API-key grants, delegated OAuth grants, and operation access checks remain server-owned.
- Email composes React Email messages and delegates delivery to the configured email adapter. The default development adapter does not deliver. Email send is synchronous; queued delivery must be explicitly requested by a feature.
- Storage providers are named by purpose. Local Storage is the development default; Sanity remains a provider-specific external asset store. Storage, upload transport, media metadata, and browser/server processing are separate boundaries.
- Translation is optional. Localized content operations work without a translation provider; external content requires explicit policy. Suggestions are returned for explicit acceptance.
- app.events runs typed in-process handlers and is not durable. Durable events are written to the PostgreSQL Outbox in the owning transaction. Delivery is at-least-once and consumers must be idempotent.
- Native Jobs state and execution currently remain PostgreSQL-owned. The optional @aonida/jobs-bullmq integration uses BullMQ 6.7.13 with Redis or its PostgreSQL backend for recurring worker wakeups; it calls app.processJobs() and does not own aonida execution records, retries, or transaction-bound job writes. The PostgreSQL backend is compatible with PostgreSQL 13+ (14+ recommended), while this adapter is not yet a BullMQ-owned queue migration. BullMQ schema migrations are explicit and library-owned. See [Jobs and scheduling](../jobs.md).
- No process-global app, provider registry, dependency injection container, workflow service, implicit scheduler, or synchronous job fallback is used. Missing optional capabilities fail explicitly at the operation that requires them.

## Interfaces and browser boundary

The public Content API, authenticated Admin API, and internal application operations have separate contracts. They reuse module operations and domain services; transport adapters do not own a parallel content implementation. The Dashboard calls the Admin API, and the standalone @aonida/sdk calls the public Content API.

The Dashboard is shipped by the single aonida package and can be replaced or extended using aonida/dashboard, aonida/ui, and aonida/icons. Its source is split from server application composition; the browser bundle does not import PostgreSQL, MikroORM, Kysely, Better Auth server setup, provider credentials, or Node-only application modules. Native views use the same owned components and extension contracts available to consumers.

The design system owns its component source following the shadcn source model. Base UI is the standard interaction foundation; React Aria Components is used for advanced tree interactions; native HTML is preferred when sufficient. Tailwind CSS v4 and Tailwind Variants provide styling. The pinned Medusa 2.23.2 preset and icon package provide tokens and iconography only; Medusa UI and its Dashboard are not production dependencies. /dashboard/ui-playground is the authoritative component catalog.

The aonida/testing subpath reuses application composition and replaces public provider boundaries with per-instance fakes. It is not re-exported from the normal entrypoint. Fakes do not establish PostgreSQL, provider, BullMQ, or end-to-end guarantees; use disposable PostgreSQL databases for integration tests.

## Durable compatibility

Some persisted identifiers retain historical cms or tbd.cms strings: IAM table names, migration names, job names, and Outbox event types. They are storage and delivery contracts with existing data or consumers, not current application API terminology. Renaming them requires an explicit data and consumer compatibility migration and is outside this consolidation.

The BullMQ integration remains a wakeup adapter, reusable app.queue.batch and app.queue.chain APIs are not implemented, and complete ordinary-user authorization coverage remains partial. Do not describe these as completed capabilities until implementation and focused acceptance evidence exist.
