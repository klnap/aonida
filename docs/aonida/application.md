# Application and operations

Create an App Instance for each isolated application lifecycle. A process may host several independent instances. Each returned `App` owns its resources and must be closed during orderly shutdown.

Use [application modules](models-modules-providers.md#application-modules) for optional business APIs. Keep the App at the composition boundary. Module callbacks receive an owner-specific view that restricts peer resolution and operation execution.

## Deployment paths and providers

Start with `Config({ models: [Article] })`. Offline inspection needs no running services. At runtime, supply `database.url` or set `DATABASE_URL`. Apply reviewed migrations separately. Changing a route or moving a declaration does not migrate stored records.

```ts
import { Config } from 'aonida'
import Article from './models/article.js'

export default Config({
  models: [Article],
  dashboard: { path: '/studio' },
  api: { path: '/backend' },
})
```

The two paths default independently to `/dashboard` and `/api`. Use absolute paths with letters, digits, underscores and hyphens in each segment. A single trailing slash is removed. Avoid overlapping prefixes, the reserved `/health` routes and Dashboard paths under `/api`. Rebuild browser assets after a change. Point the SDK's `url` at the API base, for example `https://cms.example.org/backend`, and update reverse proxy rules and authentication callback URLs. Keep `authentication.baseURL` at the origin. For the Management CLI and local MCP, set `AONIDA_API_PATH=/backend` separately from the loopback origin in `AONIDA_URL`. Dashboard language settings stay in `dashboard.i18n`.

Use [model defaults](model-defaults.md) for inherited behavior. Configure adapters independently under `providers`. Cache stays off unless configured. A cache adapter owns its connection settings and namespace and does not start a queue. Keep the existing `authentication` and `media` keys.

## Runtime facades

Import server services directly from `aonida`. Uppercase declarations such as `Config`, `Model`, `Module`, `Operation`, `Event`, `Job` and `Workflow` describe the application. Lowercase field helpers come from `aonida/fields`. Use `import { media as mediaField } from 'aonida/fields'` alongside the runtime `media`.

### Use Cases

- A custom route needs several permission-checked reads. Authenticate once at the request boundary and let business functions call `api` directly.
- A module stores a public summary. Use `cache` inside its API to keep the module namespace, even when another module calls it.
- A worker receives a durable event. Use `jobs` to schedule follow-up work with a stable idempotency key and the worker's existing authority.

### Example Usage — serve an editorial request

The built-in host bootstraps the application. For an embedded server, create it once and close it on shutdown. Importing services before startup is safe. Wait for startup to succeed before invoking them.

```ts
import { api, createApp, logger } from 'aonida'
import config from './app.config.js'

const app = await createApp(config)

async function articleTitles() {
  const page = await api.find({ model: 'article', select: { title: true } })
  logger({ level: 'info', component: 'editorial', event: 'articles.listed' })
  return page.results
}

export function listArticles(request: Request) {
  return app.withRequest(request, articleTitles)
}

export function shutdown() {
  return app.close()
}
```

For explicit dependencies, pass a function to `app.withRequest(request, ({ auth }) => auth.user)`. The callback receives the original request and scoped native services after authentication. Use `app.services.auth.current()` for the current actor. The callback may also take no arguments. A nested call can reuse the same request outside a transaction. It cannot replace the active request. A background `app.run` callback receives the same native services without a request.

Framework requests and operations already establish execution scopes. Resolution uses the current execution view. Use `app.run(() => ...)` for a background task or `app.withRequest(request, ...)` for a request. Unscoped calls, expired continuations and closing scopes fail with `INVALID_OPERATION`. Resolution can throw synchronously. A captured method such as `const { get } = cache` resolves on each invocation. Await all work, including iteration, before leaving its scope.

| Import | Existing server contract |
| --- | --- |
| `api`, `auth`, `tags`, `media` | Local documents, search, Operations, authentication, tag grants and managed uploads |
| `cache`, `rateLimit`, `storage` | Scoped JSON cache, request budgets and named raw object stores |
| `events`, `jobs`, `workflows` | Event delivery, queue and schedule calls, durable workflow control |
| `notifications`, `email`, `logger`, `locale` | Notices, delivery, synchronous structured logging and project localization |
| `modules`, `importExport` | Declared peer APIs and optional content transfer |

Each call uses the corresponding App service. Existing Actor requirements, current grants, locale, correlation, cancellation and transaction rules still apply. An explicit scope supplies no identity on its own. Pass a verified actor outside a request when required. An authenticated call cannot switch actors. Keep worker processing, draining, readiness and shutdown on the explicit host. Use the independent `@aonida/sdk` client in browsers. Keep one server package instance per Node.js or Bun runtime. Separate workers and serverless isolates bootstrap independently.

### Example Usage — optional content transfer

Show a CSV preview only when the host registered `importExportModule`. Calling an unavailable service throws `MODULE_NOT_FOUND`. Inspection does not authorize an import.

```ts
import { importExport } from 'aonida'

export function preview(bytes: Uint8Array) {
  if (!importExport.available) return undefined
  return importExport.inspect({ filename: 'articles.csv', bytes })
}
```

Call registered services directly on `app.services`, for example `app.services.inventory.available()`. Use `modules.has`, `modules.get` and `modules.optional` for third-party capabilities. A module must declare each direct peer as required or optional. Undeclared access throws `MODULE_DEPENDENCY_NOT_DECLARED` even for presence checks. A peer method executes as its owner and restores the caller's view on return. Use the typed module context for package-specific dependency contracts.

### Transactions and background work

A bound module operation reads the actor from the current execution on every call, even when you capture a method before entering `app.withRequest`. Its call options carry only the locale and idempotency key. A payload or options object cannot select a different actor.

Calling `app.run` starts background work without the caller's request or actor. Protected operations still require an authorized execution. Starting background work inside a transaction fails with `INVALID_OPERATION`. Enqueue durable work in the transaction or wait for it to commit before starting a separate execution.

Use [an Operation](business-operations.md) for atomic changes. Nested Local API calls participate in the current transaction. Keep transaction-only capabilities such as `ctx.documents` and `ctx.history` on the context. Durable event emission and transactional job enqueue keep their existing commit rules. Ordinary in-process listeners cannot run inside a transaction. The [application cache](caching.md) bypasses shared storage during protected execution. Do not cache personalized reads under a shared key. Email, external requests and raw storage have their own effects. Jobs and durable listeners start fresh executions without the original request's privileges. Keep workflow replay deterministic and place effects in steps.

### Example Usage — register one project's inferred types

A package import has no type connection to a separate bootstrap call. Without registration, facades use the public App contracts, including generic cache methods and typed Operation objects. For a single schema, include this declaration in the application's TypeScript project, next to the config.

```ts
// runtime.d.ts
import type config from './app.config.js'

declare module 'aonida' {
  interface RegisteredApplication {
    config: typeof config
  }
}
```

This reuses the configured App's models, projections, pagination, named operations, jobs, workflows, modules and storage names. It has no runtime effect. Keep declarations in the consuming project. For recursive inference see the generated binding example below. Independent configurations in one program should use their own inferred App instances.

### Example Usage — isolated integration tests

With two live applications, use explicit calls or enter the intended request. Unscoped facade calls fail even with a single live host. Close every test host in cleanup and close the previous host before a development reload.

```ts
import { api, createApp } from 'aonida'

const first = await createApp(firstConfig)
try {
  const second = await createApp(secondConfig)
  try {
    await first.withRequest(firstRequest, () => api.find({ model: 'article' }))
    await second.api.find({ model: 'product' }, { actor: secondActor })
  } finally { await second.close() }
} finally { await first.close() }
```

### Application-specific imports

The server binding target is `#aonida/facades`. A package's ESM export names are fixed at link time. Two applications sharing the same installed `aonida` package can have different modules. Each application therefore owns its generated file and its package.json `imports` mapping. Keep that mapping with the file when deploying unbundled output. Bundled server functions can resolve the mapping during build.

The starter includes this package.json mapping. Existing ESM projects can add it alongside their other imports:

```json
{
  "imports": {
    "#aonida/facades": "./.aonida/facades.js"
  }
}
```

`aonida dev` and `aonida build` emit JavaScript and matching declarations in `.aonida` from the validated application registry. The watcher recompiles after edits. Unchanged files retain their timestamps. The production server build resolves the generated module at build time. Start development or build before running a standalone type checker in a clean checkout.

Use named imports in local application code. For a cold start the CLI follows local relative and package-internal imports from app.config.ts and temporarily links the requested facade names before configuration loads. Discovery is limited to 4,096 files and 32 MiB. Keep configuration imports static. Standalone packages must use their portable module dependencies. Never call a facade at module evaluation time.

Object APIs export their declared methods. Factory APIs resolve methods lazily because running factories requires a live host. Empty declarative APIs and disabled modules contribute no exports. Built-in service names such as `auth` and `api`, `rbac`, `modules`, and reserved JavaScript identifiers are unavailable for custom facade names. Authentication includes actor and user getters. Roles and grants remain server-managed.

#### Use Cases

A warehouse app can expose inventory checks alongside loans while a separate lending app omits inventory. A request handler can capture an approval method before the server starts. Calling it still checks the current application's registry and the calling module's declared dependencies.

#### Example Usage

In a host with generated bindings and the loans module enabled:

```ts
import { auth, loans } from '#aonida/facades'

const approve = loans.approve

export async function approveLoan(id: string, expectedVersion: number) {
  if (!auth.user) throw new Error('Sign in first')
  return approve({ id, expectedVersion })
}
```

A return type can depend on its own configuration when an operation calls a generated facade. For example, TypeScript may need the type of `Config(...).modules` to resolve `loans.reject` while still inferring a module that calls it. To break this cycle, export the configured provider instance from `app.config.ts` under its registered name. Keep the same instance in the modules array.

```ts
import { Config } from 'aonida'
import { Loans } from './modules/loans.js'
import { feature } from './modules/feature.js'

export const loans = Loans()
export default Config({ modules: [loans, feature] })
```

Regenerate with `bun run build` or `bun dev`. The generator can now type `loans` directly from that export. The consuming module still declares its dependency on loans. The same name on a different instance does not qualify. Other modules use the inferred default configuration as before.

If a cycle remains, name the output schema once and annotate only the recursive handler. With `const output = z.string().transform(value => value.length)`, use `output` in the declaration and `async run({ input }): Promise<z.input<typeof output>> { return loans.reject(input) }`. The handler returns a string and server callers receive a number. For Management exposure, both public wire schemas must be representable as JSON Schema. Keep server-only transformations private when their output cannot be represented.

The operation enforces permission independently of the identity check. A missing or disabled module fails on invocation. Browser code must use its own browser-safe entrypoint.

## Read and create documents

Use [app.withRequest](external-modules.md#authenticated-integrations-and-native-tags) for custom HTTP handlers making several Local API calls. Authentication and correlation span the callback. Each ordinary call retains its own transaction.

Use the Actor returned by authentication at the request boundary. Inside an operation, omit the second argument to share its Actor and transaction. The document service checks grants and field access. It assigns new IDs using the registered model prefix.

```ts
import { api, auth } from 'aonida'

const identity = await auth.authenticate(request)
if (identity.status !== 'ok') throw new Error('Authentication required')
const options = { actor: identity.actor }
const results = await api.find({ model: 'article', where: {}, select: { title: true }, sort: ['-updatedAt'], limit: 10 }, options)
const draft = await api.create({ model: 'article', data: { title: 'First post' } }, options)
```

A nonempty `select` returns the requested top-level fields after authorization. Omit it or use `{}` to keep the full authorized result. Retain the inferred config type when passing it to `createApp` for model-specific fields, filters and results.

Compose reusable local filters with a typed helper. The plain filter object remains the value passed to `find` or `count`.

```ts
import { api, where } from 'aonida'

const article = where('article')
const current = article.and(
  { title: { contains: 'Published' } },
  article.or({ title: { contains: 'Aonida' } }, { title: { containsInsensitive: 'framework' } }),
  article.not({ title: { eq: 'Archived' } }),
)
const page = await api.find({ model: 'article', where: current })
```

`where` uses the config merged into `RegisteredApplication`. In a module or isolated test without that app-level registration, use `whereFor<typeof config>()`. Both forms infer valid model fields and scalar operators. A model with a field named `not` keeps that field's condition type, so the helper does not expose unary negation for that model.

### Filter through references

Use a nested condition for a single target, or exactly one of `some`, `none` and `every` for a collection. Reference filters allow three hops independently of expansion depth. Use a single locale. Polymorphic references and status filters inside a reference are unsupported.

```ts
const where = {
  and: [
    { facetValues: { some: { facet: { code: { eq: 'material' } }, code: { eq: 'gold' } } } },
    { facetValues: { some: { code: { eq: 'ring' } } } },
  ],
}
const matches = await ctx.documents.find({ model: 'exhibit', where })
```

The two `some` conditions may match different documents. To require the same variant, use `variants: { some: { and: [{ color: { eq: 'gold' } }, { size: { eq: 'M' } }] } }`. Trusted calls can still compare the stored ID of a single reference. Restricted readers must filter through the visible target instead, for example `{ author: { id: { eq: authorId } } }`.

Each hop uses the selected perspective and the target's read policy. A denied field or model fails the query, even under `not`. Missing and invisible targets do not participate. On an empty visible collection, `some` is false and `none` and `every` are true. A visible child with an unknown comparison fails `every`. For a nonempty collection satisfying a rule, combine `some` and `every` with that rule in separate `and` clauses.

## Aggregate document reads

Use `ctx.documents.aggregate` inside a query operation to share the actor and read snapshot across measures. Outside an operation, pass `{ actor }` to `app.api.aggregate` or use the request-scoped `api.aggregate`.

```ts
const scope = { model: 'exhibit', where: { weight: { gte: 10 } } } as const
const total = await ctx.documents.aggregate({ ...scope, aggregate: 'sum', field: 'amount' })
const groups = await ctx.documents.aggregate({ ...scope, aggregate: 'count', dimension: 'material' })
```

Measures use all matching roots before pagination. They share the document list permission, model access rule, locale, stage, tags, search and release selection. The caller must be able to query each filter, dimension and measure field. Choose one locale for a localized model. Omit projections, sort, pagination and relationship expansion.

- `count` takes no field. `countDistinct` counts distinct non-null scalar values. Both return zero for an empty selection.
- `sum`, `avg`, `min` and `max` ignore nulls and return null without a value. Ordinary numbers use JavaScript numbers within the safe range. Decimal and big integer measures return PostgreSQL numeric text, including PostgreSQL's division scale and rounding for averages. Keep exact results as strings when serializing them.
- Use stored top-level scalar fields. For currency or physical quantities, use one fixed currency or unit per numeric field. Composite money, measurement, encrypted, sensitive and computed fields are unavailable.
- A dimension returns up to 100 `{ key, value }` buckets sorted by key with null first. Exact numeric keys are strings. A larger result fails without returning a partial list.

### Reference facets in a module query

Keep the fixed list scope separate from validated, named selections. Validate each submitted option against the independently authorized option set before composing predicates. Alternatives inside one group use `or`; selected groups use `and`. For each facet count, keep the same fixed scope and every other selected group, omitting only that facet's selection. A fixed constraint on the same field remains part of every count.

```ts
const fixed = { type: { eq: 'ring' } }
const materialOptionScope = { and: [
  { group: { eq: input.group } }, { enabled: { eq: true } },
] }
// Reject incomplete option reads so a missing bucket cannot imply zero.
const allowed = await ctx.documents.find({ model: 'material', where: materialOptionScope,
  pagination: { mode: 'page', limit: 100, total: true } })
if (allowed.pagination?.nav.has.next) throw new Error('Narrow the material option scope')
if (input.materialIds.some(id => !allowed.results.some(option => option.id === id)))
  throw new Error('Unknown or unauthorized material')

const materialSelection = input.materialIds.length
  ? { material: { id: { in: input.materialIds } } } : undefined
const styleSelection = input.styles.length
  ? { style: { in: input.styles } } : undefined
const where = { and: [fixed, ...(materialSelection ? [materialSelection] : []),
  ...(styleSelection ? [styleSelection] : [])] }
const page = await ctx.documents.find({ model: 'exhibit', where, pagination: { limit: 20 } })
const total = await ctx.documents.count({ model: 'exhibit', where })

const materialCounts = await ctx.documents.aggregate({
  model: 'exhibit', aggregate: 'count', dimension: 'material',
  where: { and: [fixed, ...(styleSelection ? [styleSelection] : [])] },
})
const counts = new Map(materialCounts.map(({ key, value }) => [key, value]))
const materials = allowed.results.map(({ id, code, name }) => ({
  id, code, name, count: counts.get(id) ?? 0,
}))
```

Use the authorized option query to validate material IDs within the requested group. Bound submitted selections before the query operation runs. Apply the same rule to scalar facets by querying their permitted values independently. Return zero only for those verified options, including selected visible options with zero matches. Never create a label or zero for an unknown, hidden, or suppressed option. Keep the operation authorized for the root model, dimension field, option model, and displayed fields. The aggregate and option query share the operation's read snapshot. Reference bucket keys are target IDs; resolve them through the bounded option read rather than exposing unrelated buckets. No per-option lookup is needed.

## Concurrent edits and recovery

A write protects the whole source document while it reads, changes and indexes it. A competing edit can receive `REFERENCE_BUSY` even for another field or locale. A reference assignment also protects its target against deletion or unpublication. Independent edits may share a target. With Media enabled, ordinary non-upload updates and autosaves share the index lock. Asset lifecycle changes, deletion and index rebuilds still require exclusive access and can wait.

- On `REFERENCE_BUSY`, keep the unsaved input. After the other transaction finishes, reload the authorized working copy, version, locale and relevant targets. Review changes before explicitly submitting a new operation.
- On `CONCURRENCY_CONFLICT`, the expected version or other precondition is stale. Merge against current state and obtain a fresh version before publishing or saving.
- On `RELATIONSHIP_CONFLICT`, inspect retained usages and publication dependencies. Waiting alone cannot resolve a committed reference.

Treat a lost response or connection as an uncertain outcome. Reconcile persisted state and effects before any replay. Never loop automatically on writes. Use the same App and transaction-bound services for atomic work. Calls into another App use its own database and commit independently, even when both Apps connect to the same database.

## Custom operations

```ts
import { api, createApp, Operation } from 'aonida'
import { z } from 'zod'
import config from './app.config.js'

const findArticle = Operation.query({
  name: 'articles.find',
  input: z.object({ id: z.string().min(1) }),
  access: { permission: 'documents:read' },
  run: ({ input, ctx }) => ctx.documents.findById({ model: 'article', id: input.id }),
})

// Create the App once at startup and close it during shutdown.
const app = await createApp(config)

export async function readArticle(request: Request, id: string) {
  return app.withRequest(request, () => api.execute(findArticle, { id }))
}
```

Every Operation declares a Zod input schema and an access rule. For a registered name, pass the original declaration or its name. A different object with that name is rejected. Standalone declarations can use unregistered names. An optional output schema validates the result before commit. With a concrete module registry, a literal registered name infers its input and result just like the Operation object. A dynamic string returns `Promise<unknown>`. `api.execute()` requires an actor, parses input, resolves current authority, enters the transaction, checks access, and supplies `{ input, app, ctx }`. Nested calls use the active actor and transaction; they cannot switch identity. `ctx.documents` is transaction-bound and checks document permissions. Context services become invalid when execution ends. An output mismatch rejects the operation before commit and does not include the returned value in the error.

The app exposes domain capabilities directly: `api`, `auth`, `rateLimit`, `notifications`, `email`, `media`, `storage`, `locale`, `events`, `jobs`, `workflows`, and `logger`. Optional providers remain optional; the local storage adapter is selected by default where storage is needed. The public `App` contains no raw service container, authentication administrator methods, or transport host internals.

Events run in process by default. Define an event with `Event()`, register listeners from a module's per-App `subscriptions`, and dispose listeners when the app closes.

```ts
import { events, logger, Event, Module } from 'aonida'
import { z } from 'zod'

const articleOpened = Event({ name: 'articles.opened', schema: z.object({ id: z.string().min(1) }) })

export const auditModule = Module({
  name: 'articleAudit',
  events: [articleOpened],
  subscriptions: [() => events.on(articleOpened, () => {
    logger({ level: 'info', component: 'article-audit', event: 'article.opened' })
  })],
})
```

Operational logging is silent by default. Configure `logger: jsonLogger()` from `aonida` for JSON lines on standard error or supply your own logger. Use stable labels for `component` and `event`. The app filters operational entries before they reach a custom logger or JSON output. Free text, payloads, actor IDs and arbitrary extra fields are omitted. A logger failure cannot replace the operation result.

For asynchronous export, set `telemetry(entry, signal)` on the app configuration. Each app queues up to 128 events including the active export. A full queue drops the newest event. Shutdown allows 250 ms to drain and then aborts the signal. Pass it to outbound I/O. Failed exports are counted and never retried. The service diagnostics expose delivery counts, job outcomes and cumulative attempt durations at 10, 100 and 1,000 ms without per-user labels. Request trace summaries are collected only outside production when the local development supervisor explicitly provides AONIDA_DEV_SUPERVISOR. Each app keeps at most 128 allowlisted spans in memory and clears them at shutdown. Query timing is not attached to request traces, so database work and repeated-read analysis report unavailable evidence.

With telemetry enabled, group `content-cache` events by their cache read `requestId`. Each phase reports its own elapsed milliseconds. A warm read checks the version and reports a lookup hit. A miss can also report origin loading, revalidation and a fill. A follower waits for a shared result. A bypass reads the origin directly. These events omit keys, queries and response data.

Match the same read ID on `content` events. Admission reports queue time and the remaining budget in milliseconds. Transaction entry includes pool wait and transaction startup. Driver dispatch sums statement round trips, including network and driver work. Database-only execution time is unavailable. The transaction event includes commit or failure handling. The release event marks return of the Content admission slot. HTTP cancellation may precede that release.

For mounted Content HTTP routes, join `content-http` arrival and response events to reads by `correlationId`. Each read has its own `requestId`. An early denial can have no admission event. A cache hit skips origin projection and can still serialize a response. Conditional requests can serialize before returning `notModified`. Response time ends when the handler returns, before network delivery. Treat missing measurements as unavailable unless the observed path explicitly skips the phase. Durations overlap, so compare each phase independently.

A `transaction` event with code `AFTER_COMMIT_FAILED` identifies a failed follow-up after a successful write. Reconcile the committed result before retrying. The event omits the exception and its cause.

For a direct job enqueue, match the scoped `correlationId` on the `jobs` event `enqueued` to its `executionId`. Find `attempt.finished` events with that execution ID and compare `attempt`, `outcome`, `retryClass` and `durationMs`. An enqueue can return an existing execution when its idempotency key matches.

When a provider explicitly reports a timeout, a handler can throw a `JobError` with code `PROVIDER_TIMEOUT`. Use `DATABASE_TIMEOUT` for a database deadline. The runner reports its own deadline as `JOB_TIMEOUT`. Other custom codes collapse to `JOB_FAILED` in telemetry. Set `retryable` only when repeating the effect is safe.

Document hooks emit `enqueued` only after the surrounding transaction commits. A rollback or reuse of an existing idempotency key produces no new hook admission event.

In-process delivery awaits each handler and rejects emission inside a transaction. For deferred delivery, configure `delivery.outbox`, declare a durable event, and register a stable handler ID in a module shared by the App and worker.

```ts
const indexed = Event({
  name: 'catalog.indexed',
  durable: true,
  schema: z.object({ id: z.string() }),
})

export const catalog = Module({
  name: 'catalog',
  events: [indexed],
  subscriptions: [() => events.on(indexed, async ({ payload, eventId, signal }) => {
    await recordIndexUpdate(payload.id, { eventId, signal })
  }, { id: 'catalog.audit' })],
})
```

Await `events.emit(indexed, { id })` inside the operation. Rollback removes the pending delivery. Outside an operation, emission opens a transaction. Use stable JSON payloads up to 256 KiB. Delivery revalidates the stored payload and supplies an event ID for deduplication. No user authority travels with the event. Run `aonida outbox:worker` with the same registrations. Internal handler targets stay separate from external webhooks. Missing handlers follow the Outbox retry and exhaustion policy.

## Workflows

Use [native Workflows](workflows.md) for conditional business processes, transactional Operation checkpoints, explicit compensation and durable waiting. Register definitions in a module's `workflows` array. The server-side entry point is `workflows`.

## Jobs

Register `Job({ name: 'catalog.syncProducts', input: syncProductsSchema, run: async ({ input, app, ctx }) => { /* deferred work */ } })` in a module's `jobs`. The execution ID and idempotency key stay stable across retries. Each attempt receives its own attempt number, cancellation signal and progress reporter on `ctx`. It does not inherit the enqueueing transaction. Use `authorize` to recheck work initiated by a user.

When `createApp` receives modules with literal job declarations, TypeScript checks job names and inputs for `enqueue`, `schedule`, `batch`, `chain` and `createSchedule`. Keep the inferred config type to retain those checks. A widened `App` or dynamic registry uses runtime validation. Execution results come from durable records and remain JSON values. A void handler completes with a null result. Check status before reading the result. A failed Job can carry partial output. The manual retry flag reflects the current registration, failed state and attempt budget. A handler that ran but returned a value rejected by its registered result schema cannot be retried, because its effects may already have occurred. Check for external side effects even when retry is available.

Set an optional integer `priority` from 0 to 10 on enqueue or schedule. The default is 0. Workers consider only due work. Each point moves the ordering time one minute earlier, so a new arrival cannot overtake eligible work more than ten minutes older. Equal priorities preserve scheduled time and execution ID order. Transactional enqueue uses the same bounds.

Use `jobs` for durable Jobs and scheduling. `jobs.batch()` and `jobs.chain()` atomically persist up to 100 executions and return a durable group identity; `getBatch()` and `getChain()` read aggregate state. Batch members may run concurrently. Chain steps wait for predecessor success. Retrying a failed step restores only successors blocked by that failure. Explicit cancellations and earlier attempts remain intact. Historical cancellations without a recorded cause stay cancelled. These APIs use the configured PostgreSQL-backed Jobs store and return `QUEUE_NOT_CONFIGURED` when it is absent. `app.processJobs()` is the bounded worker entrypoint. Its processing limit is distinct from business-job grouping. BullMQ currently provides scheduled wakeups; PostgreSQL remains the authoritative job and schedule store.

| Transition | Actor | Durable change |
| --- | --- | --- |
| Schedule | Scheduler | Advance the schedule and enqueue the nominal occurrence once per schedule and fire time. |
| Enqueue | Caller | Store a queued execution with its input, eligibility time and priority. |
| Claim | Worker | Lock eligible rows, mark them running and open an attempt with a lease. |
| Renew | Current worker | Extend the owned lease without starting another attempt. |
| Complete | Current worker | Commit the result and successful attempt, allowing the next chain member to run. |
| Fail | Current worker or lease recovery | Record the attempt outcome. Queue a retry with a new due time or mark terminal failure and block later chain members. |
| Retry | Authorized operator | Requeue the same failed execution once, retaining history. A new attempt starts on claim. |
| Cancel | Authorized operator | Cancel queued work or signal the running attempt. Explicitly cancelled successors remain ineligible. |

The HTTP Admin API and public Content API remain transport adapters with separate contracts. The Dashboard uses the Admin API, and consumer SDKs use the Content API. The Local API executes in process. See [business operations](business-operations.md) for opt-in Management routes, rate limits and replay.

The built-in server and CLI worker share application startup, readiness, and shutdown. An admitted request carries its verified Actor and authorization decision within one execution scope. The Content API retains its public projections and credential grants. The job runner opens a fresh scope for each claimed attempt and checks that any recorded user is still active. Shutdown stops admitting work and settles in-flight handlers before closing database and authentication resources.

Await asynchronous email, notification and locale calls before returning from a handler. App shutdown drains accepted calls and rejects new ones with `INVALID_OPERATION`. Provider code must settle its own requests. An interrupted send can have an unknown outcome, so check provider evidence before resending.

### Changing a queued input

Use a stable dotted job name for one owning module and operation. Put an explicit version in the input when its shape changes. For example, if the original `{ amount }` always meant cents, a strict legacy schema can convert it to `{ version: 2, cents: amount }`. Accept the current shape unchanged. Reject extra keys on the legacy branch so a payload with an unknown version cannot silently become a legacy one. Never infer units or authorization from missing fields.

The input parser runs at enqueue and again on claim. Keep conversions deterministic, free of effects and safe to parse again. Deploy readers that understand both formats before enabling new writers. Drain older workers before storing values they cannot read, including values created by schedules. During rollback retain a compatible reader until queued, delayed and retryable executions using the new shape are reconciled.

Workers claim only job names registered by their current modules. If an upgrade removes a handler, its queued and delayed executions remain durable and visible in the Jobs list without consuming attempts. A recurring schedule for that name stays at its due occurrence. Restore a compatible handler under the same owner and name, then inspect the existing execution and attempt history before using an authorized retry. Do not enqueue replacement work.

A rejected input fails before the handler runs. After restoring compatible code, check the attempt history and use authorized retry on the existing execution if available. A failed result schema check happens after the handler ran and prevents manual retry. Reconcile committed effects directly before considering a new execution.

### Operating an App

Use `/health/live` for process liveness and `/health/ready` for routing. Readiness checks database connectivity, authentication schema and known migration history. It can pass before initial setup or when a required model migration was never generated. Check initialization separately and run a representative query. Concurrent calls share work only while a check is in progress. A new check reads current state. Budget up to five application and three authentication connections per default App, including workers. Add capacity for migrations, administration and separate provider pools.

The built-in HTTP host polls the Outbox. Keep outbound delivery isolated before starting even one restored server. A standalone App can use explicit processing. Regular event listeners execute in process. Durable subscriptions need stable handler IDs and idempotent delivery.

For Jobs, recurring schedules or [Workflows](workflows.md), supervise `bun run aonida jobs:worker` from the full project. Use `bun run aonida jobs:process` for one bounded batch. Jobs workers also advance due schedules. After downtime they coalesce missed ticks. Multiple workers share PostgreSQL claims. Observe completed results alongside the CLI worker heartbeat in Doctor. A heartbeat can remain visible until its 30-second lease expires. A custom runner needs separate supervision.

The batch limit passed to `jobs:worker` caps each transport wakeup and each reconciliation poll. A transport may request a smaller batch. A shutdown signal interrupts the idle wait and reaches both processing paths. Jobs whose module is disabled remain queued without an attempt while other modules continue to run. Restore the original handler and check the existing job ID after reactivation. A request host can close after commit before a separate worker starts.

The optional `createBullMQRunner` from `aonida/jobs/bullmq` wakes the same runner through Redis or a separately migrated BullMQ PostgreSQL backend. Pass `app.jobs`, coordinate queue names within an installation, isolate installations and close the runner before closing the App. Starting Redis alone does nothing. Keep workflow versions, permissions and handlers compatible until outstanding work settles.

After a Redis reconnect the runner upserts its recurring wakeup under the original queue-scoped ID, even when Redis starts empty. Use the same polling interval across peers. Verify a due job by ID in PostgreSQL. If registration fails or keys disappear without a reconnect, check Redis permissions, persistence and eviction policy, then restart one runner on that queue. Never enqueue replacements for work already in PostgreSQL.

### Archive and reactivate an asset

Apply the reviewed `Native0003_media` migration. Use the Local API with a signed-in editor who has Media write permission and read and update access to the asset.

```ts
await media.setArchived({ model: 'asset', id: assetId, archived: true }, { actor })
await media.setArchived({ model: 'asset', id: assetId, archived: false }, { actor })
```

Archiving removes the asset from the catalog and visual picker and rejects new attachments. Existing uses, unchanged fields and authorized direct reads keep working. Reactivation makes the same asset selectable again. Neither operation deletes bytes or changes the document history.

Use `media.usage({ model: 'asset', id: assetId, page: 1, limit: 10 }, { actor })` for authorized occurrences. Counts apply before pagination. A poster can also count as a working, published or historical occurrence. The optional `pinned` count identifies historical occurrences selected by your active releases, counting each occurrence once. Other editors' release choices are private. A missing pin count, an incomplete index or zero visible rows cannot establish that removal is safe.

Strong occurrences form the usage totals. A live legacy relationship declared weak retains its existing target ID and does not by itself block authorized Media removal. Operators should expect the old link to resolve to a missing asset after removal. The normal deletion checks still apply to the current asset, permissions, storage ownership, index coverage and every other protected use.

New revision occurrences record the source version at capture. An older revision without version evidence leaves `sourceVersion` absent even after rebuilding the index. Use the saved version for historical byte reads. Never assume that the current bytes represent an earlier revision.

### Replace an asset source

Use the source version from the editor's last inspection. The actor needs read and update access to the asset and Media write permission. Apply the reviewed `Native0002_media` migration before using replacement.

```ts
const asset = { model: 'asset', id: assetId }
const original = await media.inspect(asset, { actor })
if (!original) throw new Error('Inspect the current source before replacing it.')
const next = await media.replace({
  ...asset, file, expectedSourceVersion: original.sourceVersion,
}, { actor })
```

Replacement accepts a file of the same media kind. It stages the bytes on the current provider, then checks the locked source again. A conflict leaves the winning version active. Refresh the asset before deciding whether to submit another edit. After a lost acknowledgement inspect the asset and reconcile the outcome before retrying.

The asset ID stays fixed, so captions, framing and order on referring documents stay intact. Reads without a version follow the active source. To retrieve an earlier original with both Media read and write permissions, pass the saved version to `media.get({ ...asset, sourceVersion: original.sourceVersion }, { actor })`. Keep that version alongside a snapshot that needs the original bytes. Retained originals occupy storage until asset retirement. Old renditions stop serving at commit. Maintenance retries physical cleanup of pending renditions and expired staging reservations.

### Inspect media storage

As a verified Super Admin, start with a read-only inventory. The optional byte comparison streams original objects and can incur provider read charges. Omit it for a metadata-only pass.

```ts
const report = await media.reconcile({ dryRun: true, compareBytes: true }, { actor })
```

The dry-run report lists every retained source with its model, asset, recorded provider ID, exact object key and source version. It verifies that retained source metadata still matches the recorded version and marks missing, unavailable or changed versions. It separately lists every derivative with its own provider and object key, including provider and key for ready, pending and staged entries. Retained sources are marked `verified`, `missing`, `version-mismatch` or `storage-unavailable`. Derivatives are marked `ready`, `missing`, `pending`, `staged` or `storage-unavailable`. Current/default storage is never substituted for a recorded provider. The report groups byte-identical active originals by their separate model, asset and storage identities. It never merges assets or changes references. Live staging is excluded from orphan findings. Expired reservations are cleanup candidates, and an untracked provider key is an orphan candidate. A ready original or rendition whose document is gone is also reported as an orphan after the grace period if its bytes still exist and no live owner or reservation shares its storage key. Missing listing support produces `listing-unavailable`. Treat incomplete scans and concurrent changes as reasons to recheck. The report never authorizes deletion. The ordinary maintenance call without `dryRun` can modify the index, journal and storage.

A provider change affects new writes only. To move one ready original, a verified Super Admin can first inventory current mappings and then submit each `ready` row with its expected source version:

```ts
const plan = await media.planStorageMigration({ destination: 'storage-next' }, { actor })
for (const item of plan) {
  if (item.status !== 'ready' || !item.sourceVersion) continue
  await media.migrateStorage({
    model: item.model, id: item.id, destination: 'storage-next',
    sourceStorage: item.sourceStorage, sourceKey: item.sourceKey,
    expectedSourceVersion: item.sourceVersion,
  }, { actor })
}
```

The inventory is read-only and flags objects without a persisted provider mapping for manual reconciliation. Each copy streams through a bounded verifier to a deterministic destination key, compares complete SHA-256 digests and checks the source again before a locked mapping update. Repeating an acknowledged or interrupted item is safe. A provider that assigns a different key, cannot verify reads or cannot attest the same public-delivery policy is rejected. Use providers that change the object version metadata on replacement. A provider that silently changes bytes while retaining the same key, size and creation time cannot reliably signal a concurrent replacement. This operation moves active originals only. The dry-run inventory includes retained historical originals and renditions so operators can plan their separate handling. This operation does not move them. It never removes source objects. Review each result and keep both providers available until all intended mappings have moved.

Permanent-deletion impact review is read-only and requires `media:delete` plus the upload model's delete grant. It checks actor-visible references, complete reference-index coverage, active release pins, the asset document version, the exact source version reported by its recorded provider, retained historical source versions and shared storage ownership. Restricted references and private storage evidence affect the opaque review token but are not returned as locations, counts or identities. Missing providers, stale or missing bytes, unknown historical versions and incomplete indexes produce an `incomplete` status. Visible active uses and visible active release pins are `blocked`; verified historical-only and unused cases are distinct statuses.

```ts
const review = await app.media.previewRetirement({ model: 'asset', id }, { actor })
const check = await app.media.revalidateRetirement({
  model: review.model,
  id: review.id,
  scope: review.scope,
  expectedVersion: review.expectedVersion,
  ...(review.expectedSourceVersion ? { expectedSourceVersion: review.expectedSourceVersion } : {}),
  impactToken: review.impactToken,
}, { actor })
if (!check.unchanged) throw new Error('Review the current impact again.')
```

Revalidation reads the current actor, permissions, scope, asset version, source version, reference-index fingerprint, active release pins and storage evidence. It does not update the database or queue, write or remove storage objects, or call reconciliation. The token detects a changed review; it is not deletion authority. Configure the same `contentAPI.cursorSecret` on all App instances to revalidate across them. Without a configured secret, review tokens are scoped to one App instance. The review stays incomplete if it exceeds the evidence budget of 1,000 indexed occurrences or release entries, or 50 retained source versions. The separate permanent-deletion execution path must recompute these checks inside its write boundary.

After showing the current warning, ask the operator to acknowledge its consequences. Only then call `app.media.confirmRetirement` with the same review fields, `confirm: true` and the current actor. A changed review requires a fresh decision. A successful response acknowledges the warning only. It never schedules deletion or grants permission to bypass the existing delete guard.

Ordinary deletion still rejects historical references. Any future permanent removal of a referenced source, including a background retry or an administrative cleanup, must repeat authorization, lock the exact asset and source, check the expected version, recompute impact and verify exclusive storage ownership before committing. A newly added reference invalidates the plan even when the asset version stays unchanged. Stop on unknown evidence or a changed plan. Preserve historical references and report that their previews, restores and inverse releases may lose access to the source.

Removal paths have different guards and effects.

- `media.delete` and `media.deleteMany` reach the native model delete transaction. The database guard checks current strong references and active release pins before the asset is marked pending; post-commit cleanup removes its original, retained sources and renditions only when ownership checks allow it. The authenticated Management `DELETE /media/{model}/{id}` and Dashboard bulk delete route use these paths.
- Normal `media.reconcile()` is maintenance and can change the reference index and media journal, update metadata, and remove expired staged objects, orphaned originals and renditions after the grace period. Its `dryRun` mode only inspects. Impact planning never invokes either mode.
- Upload cancellation, failed upload completion and upload rollback clean only their uncommitted staged object or multipart reservation. These paths do not retire a ready asset or its historical sources.

For multiple writers, mount the same object namespace and use identical provider IDs. A local directory on each independent host will split the data. Keep temporary processing space separate. For background import/export also configure durable private storage. When replacing an asset, upload a new object and update the reference with the reviewed document version. Published and historical references can retain the original. If deletion reports an unavailable Media index, review storage and run `await media.reconcile({}, { actor })` as a verified Super Admin during maintenance. Inspect reported issues before deleting anything. Reconciliation can clean staged objects.

For authenticated HTTP invocations, create one `createRequestHost(config)` from `aonida` per isolate. Await `host.withRequest(request, app => ...)` for each invocation. Concurrent cold requests share startup and the next invocation retries a failed startup. Await writes and durable enqueue operations inside the callback. The host starts no queue consumer. Call `await host.close()` at shutdown. Set `database.maxConnections` to a positive integer to limit the application pool (default 5). For example, `Config({ database: { url, maxConnections: 3 } })` allows four warm isolates to use at most 12 application pool connections in total. Standard authentication shares this pool. Budget separately for workers and migration tools.

In a serverless deployment, invoke `app.processJobs({ limit, signal })` from an authenticated scheduled trigger. Invoke `app.processOutbox({ limit, signal })` when delivery is configured. Await each batch before returning. Close an invocation-owned App in `finally`. A platform that reuses a process can reuse its App while it remains open.

The Jobs limit bounds claims per batch. Lease duration is 5–300 seconds, with a 30-second default. Set job timeouts within the platform execution window and pass the handler signal to downstream work. Preserve the execution idempotency key across external side effects. An interruption may leave an effect committed before PostgreSQL records completion. Check the platform scheduler separately from persistent worker heartbeats.

Configure provider-neutral email under `providers.email`. Authentication-specific branding, translations, locale resolution, and template overrides belong under `authentication.email`. Password recovery stays disabled when the adapter does not deliver, and email OTP remains opt-in.

Account mail resolves each translation key from the requested locale, its language and then English. Keep action URLs and codes in their dedicated components. Auth supplies the issued expiry, recipient and purpose. A passwordless account receives the set-password presentation when requesting recovery. Accounts with a password receive the recovery presentation. Both use the same one-time verification boundary.

The service renders once and retries once only when the transport explicitly reports a pre-submission failure. It reuses the rendered content and delivery key. Unknown outcomes never trigger a second submission. Account messages bypass notification preferences, inbox storage and durable jobs. Use a delivering adapter for authentication flows.

Context-bound work belongs in Operations, Jobs, hooks, or Events according to its transaction and delivery guarantees. Do not retain an `AppContext` after the current operation or use in-process Events when durable delivery is required.

### Recovery checks

Set `delivery.outbox.source` to a stable absolute HTTP(S) URL without credentials, query or fragment. Use `targets: []` for internal handlers only. External targets require a dispatcher. Run `bun run aonida config:validate --json` before startup. A successful configuration check cannot establish provider reachability.

After interruption, inspect readiness and `bun run aonida doctor --json` before resuming traffic. Reconcile uncertain mutations against the stored document and version. A worker can lose its lease after an external side effect but before acknowledgement. Reuse the job idempotency key or durable event ID when reconciling delivery. Allow lease recovery before considering manual retries.

Operators own backups and restore testing. Quiesce writes and workers or use coordinated snapshots of PostgreSQL and all referenced storage. Retain the matching application configuration, migration history and provider paths. Restore into an isolated environment with external dispatch disabled. Verify migration status, representative records, permissions, Media metadata and object bytes. Review pending jobs, sessions, grants and external delivery history before admitting traffic. A database restore can revive revoked authority or already delivered work.

## Current actor and user

### Example Usage

Show the person who submitted a request without passing session objects into business code. Read the properties inside the handler so a later request cannot reuse the previous identity.

```ts
import { auth } from 'aonida'

export function submittedBy() {
  const actor = auth.actor
  if (!actor) return 'Anonymous'
  return auth.user?.name ?? actor.id
}
```

The host verifies credentials before entering the request. An explicit host can use `app.withRequest(request, submittedBy)`. Outside verified execution both properties can be undefined. A human profile contains ID, name, email and optional `firstName` and `lastName` from the account record. Reading the profile performs no database lookup. A subsequent protected call still validates current access.

Machine credentials act as themselves. Delegated credentials keep their restricted authority. MCP is a transport. A worker can report its job ID and initiating user ID without acquiring that user's session. System execution has no human profile. Never use a display name, an initiating ID or a client claim as proof of authorization.

## Host identity providers

### Example Usage

An integration can verify an external proof for a user already linked to a local session. The host chooses the verifier and the account mapping explicitly.

```ts
import { Config } from 'aonida'
import { verifyProof, linkedSession } from './identity.js'
import type { IdentityProvider } from 'aonida'

export default Config({
  authentication: {
    identityProviders: {
      partner: { verify: verifyProof, session: linkedSession } satisfies IdentityProvider,
    },
  },
})
```

Call `await auth.authenticate(request, 'partner')` with a dedicated proof request. The verifier returns a stable subject or undefined. The host maps that subject to a Request carrying an existing signed local session or undefined. Bind this mapping to the verified subject and issuer. Credentials must remain server-side. The adapter rejects mixed cookie or API-key input and administrator sessions. A valid result can supply an actor to an explicit local operation. It does not sign in the browser or install an automatic fallback for other endpoints. Full external login, enrollment and enterprise SSO are outside this contract.

## Automatic model actions

### Example Usage

An editor corrects a title and later removes an obsolete document. Use the same API when the model moves from application configuration into a package.

```ts
import { api } from 'aonida'

// Inside an authorized request for a non-localized collection
const draft = await api.create({ model: 'article', data: { title: 'First draft' } })
const edited = await api.update({
  model: 'article', id: draft.id, expectedVersion: draft.version,
  data: { title: 'New title' },
})
await api.delete({ model: 'article', id: edited.id, expectedVersion: edited.version })
```

Use find, findOne, findById, count, search and paginate for reads. Singleton models use get and update without a document ID. Supply the correct locale and shared or localized scope for translated writes. Use the applicable createLocale, deleteLocale, getTranslations, getTranslationCounts, getLocalization, getSingletonIdentity and getLifecycleMetadata methods.

Publication models support publish, publishAll where applicable, unpublish and discardDraft. Use findRevisions, findRevision and restoreRevision for revision-enabled models, and restoreTrash for supported trashed documents. All calls use existing document authorization and lifecycle rules. A protected field requires its registered mutation. Bulk actions remain on their existing Management surfaces. The public Content API and browser SDK remain read-only.
