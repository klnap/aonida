# Business operations

Use a module service for a calculation, an adapter or a small internal helper. Use a registered `Operation` when an actor asks the application to make a decision and commit its effects. Registration alone keeps the operation private. Server modules are trusted code. The policy governs managed document writes and does not sandbox arbitrary code with database credentials.

## Use Cases

- A warehouse employee can ship a pending order. They can read its number and state but cannot mark the order shipped through an editor, import or another operation. The shipment records who made the decision.
- Two employees reserve the last unit. One update succeeds. The other employee receives a conflict and checks availability again before promising delivery.
- A supervisor approves a request from a browser. If the connection drops, the same authorized session can recover a committed result using the original intent key.
- Report generation is expensive. A shared counter admits a bounded number of attempts across replicas, including attempts that fail during rendering.

## Example Usage — reserving stock

This module sells one unit at a time. The model owner grants the operation access to the state field. The operation reads the authorized working copy, checks the business condition and passes the caller's observed version to the write.

```ts
import { Model, Module, Operation, OperationError } from 'aonida'
import { text } from 'aonida/fields'
import { z } from 'zod'

const unit = Model({
  name: 'unit', localization: 'none',
  schema: {
    sku: text({ required: true }),
    state: text({
      required: false,
      defaultValue: 'available', validate: z.enum(['available', 'reserved']),
      access: { write: { operations: ['inventory.reserve'] } },
    }),
  },
})

export const reserve = Operation.mutation({
  name: 'inventory.reserve',
  input: z.strictObject({ id: z.string().min(1), expectedVersion: z.number().int().positive() }),
  output: z.object({ id: z.string() }),
  access: { permission: 'inventory:reserve', humanOnly: true },
  management: true,
  idempotent: true,
  rateLimit: { limit: 30, window: 60 },
  async authorizeReplay({ documents, result }) {
    const current = await documents.findById({ model: 'unit', id: result.id })
    return current?.state === 'reserved'
  },
  async run({ ctx, input }) {
    const resource = { model: 'unit', id: input.id }
    const current = await ctx.documents.findById(resource)
    if (current?.state !== 'available') throw new OperationError('BUSINESS_CONFLICT', 'Unavailable.')
    await ctx.documents.update({ ...resource, expectedVersion: input.expectedVersion, data: { state: 'reserved' } })
    await ctx.history.append({ resource, action: 'reserved' })
    return { id: input.id }
  },
})

export const inventory = Module({
  name: 'inventory', models: [unit], api: { reserve },
  permissions: { 'reserve': 'Reserve stock' },
})
```

Export the module from the server entry of your package. Register it explicitly in the host's `Config({ modules: [inventory], encryption: { key: process.env.AONIDA_ENCRYPTION_KEY! } })`. Supply a persistent, independent, random 32-byte key encoded as canonical base64. See [key rotation](encryption.md) and [reviewed migrations](migrations.md). Apply current native migrations, including `native:operations`, before admitting traffic. Startup never applies DDL. Keep migration ownership and the server import separate from the UI entry. Disable a module with its `{ enabled: false }` configuration and omit its Dashboard import to exclude its browser code.

Assign the employee `inventory:reserve`, `documents:read`, `model.unit:read`, `field.unit.sku:read` and `field.unit.state:read`. These grants permit reading and reserving. Registration never assigns a role. Authenticate with `app.run(({ auth }) => auth.authenticate(request))` and pass the successful result's actor to `app.api.execute(reserve, input, { actor, idempotencyKey })`. The handler receives parsed Zod input. Keep input parsing synchronous and free of effects. Output validation runs before commit.

## Example Usage — approving a request

Declare `access: { write: { operations: ['requests.approve', 'requests.reject'] } }` on the request's root status field. Register both operations with the model's module. Use a distinct grant and state check for each decision. Keep other editable notes in a separate write.

- The host binds authority to one registered handler's `ctx.documents.update` or `create` call and the submitted root fields. Passing a name in JSON, metadata, a hook, or an activity label grants nothing. Nested operations use their own identity. A retained context expires.
- A human role can substitute this named grant for ordinary write grants only when every submitted field qualifies and is readable, including nested values and target grants. Creation through this rule requires every model field to authorize the operation. Mixed writes require the usual write grants too. Model and record rules, localization, immutable fields, leases and lifecycle actions still apply. Machine credentials retain their normal write and scope checks. The ordinary role restrictions on singleton and hierarchy operations still apply.
- Use a static default for the approved initial state. Creation and duplication may store the default, or an empty value where no default exists. Omit the field during ordinary creation. A changed initial value needs the named operation. Dynamic defaults, sibling-derived defaults and generated, computed or identifier fields cannot declare this rule.
- Protect an entire root group, array or blocks field. Individual nested paths cannot declare the rule. Replacement, reordering, removal, nulling and hook changes are checked against the persisted working value. Equal values are harmless. Other validation can still reject the request. The control applies even to Super Admin.
- Discard and revision restoration fail if they would rewrite protected state. Publication can expose an already authorized draft under the existing publication policy. Review publication, trash and deletion grants separately. Deleting a document is a lifecycle decision. For archival requirements, restrict deletion and permanent purge.

## Example Usage — shipping an order and recording history

The Orders reference uses `orders.shipOrder` for the state change, a read-scoped timeline document, a business activity entry, a durable event and a job. Register the Event, stable subscription ID, Outbox delivery configuration and Job with the host. Within the handler, use `events` and `jobs` imported from `aonida` after updating the order and creating its activity.

```ts
await ctx.history.append({ resource: { model: 'order', id: current.id }, action: 'shipped' })
const payload = { orderId: current.id, activityId: activity.id }
await events.emit(orderShipped, payload)
await jobs.enqueue(prepareDispatch.name, payload)
```

The action is the only caller-supplied metadata. Use a fixed lowercase identifier beginning with a letter, followed by letters, digits or underscores, at most 32 characters. The full stored label is limited to 160 characters. For this example it is `business.orders.orders.ship_order.shipped`. The host records the registered owner and operation, trusted actor, visible document, observed version, timestamp and correlation ID through transactional activity storage. Use the existing restricted activity reader or a separate authorized projection for employees. Editorial revisions capture document states. Security audits and operational logs have separate purposes and retention. Keep secrets out of action labels, results, jobs and events. Ordinary document revisions and activity redaction still follow the model's encryption and sensitive-field rules.

Declare peers in `modules.required`. Call the peer's public facade through the scoped `modules.get('inventory')` dependency. That facade can invoke its own registered operation on the same App, inheriting the actor and PostgreSQL transaction. Await all mandatory effects. Throw on failure. A failed operation or invalid result rolls back document changes, history, Outbox registrations, jobs and the receipt. Another App or an independent external service commits separately. Use durable consumers or jobs for post-commit processing. Delivery is at least once. Pass a stable downstream idempotency key and reconcile uncertain external outcomes. Ordinary event listeners run in process.

## Example Usage — recovering a lost response

For an idempotent operation, generate a random key once per user intent. Keep the same input, version, credential and key during an explicit retry. The server requires `authorizeReplay` to recheck all result-specific access. It also checks current actor authority and compares the stored grant fingerprint before returning a result. A new login or another key represents a separate credential. Reconcile first if the session changed, the retention window elapsed or authorization was lost.

The receipt key is scoped by encryption namespace, owner, operation, actor and credential. The request fingerprint covers sorted validated JSON, operation revision and locale. Change `revision` when changing the contract. Receipt payloads are encrypted. Preserve the namespace, index material and previous decryption keys across replicas and restarts. Use distinct namespaces and secrets for independent installations. Receipts expire after 24 hours, with bounded cleanup on subsequent successful writes. Expiry allows a fresh execution. Never use receipts as a permanent uniqueness constraint.

Use JSON values that round-trip without loss. Validated input for receipts is limited to 1 MiB and results to 64 KiB. Replay validates the stored result again, so use a stable result schema. The application stores digests and the validated result. Select only safe result fields. No complete input is journaled by this mechanism.

## Management and Dashboard

For both queries and mutations, use the registered module name and method name as the route identity. For example, the `inventory` module above exposes `reserve` at `POST /api/admin/management/v1/operations/inventory.reserve`. Capturing the server method or adding a service does not create another endpoint.

Set `management: true` and provide an explicit, closed, JSON-representable output schema. Keep descriptions and literals public. The authenticated Management OpenAPI document includes the active exposed operations. Disabled and private operations have no transport contract. The read-only Content API and automatic MCP discovery do not gain commands.

Both kinds use POST. For example, an inventory availability check sets `x-operation-kind: query` and `x-mutates: false` in OpenAPI. A reservation sets `x-operation-kind: mutation` and `x-mutates: true`. The operation schema describes wire input before transforms and the validated result after transforms. A quantity sent as a string can return as a number. The operation's permission checks remain on the server.

For a paginated query, use the standard `pagination` input and return `results` and `pagination`. Generation recognizes a fixed response mode with the matching page or cursor navigation structure and marks the operation with `x-pagination`. Mixed modes and opaque shapes do not receive a pagination hint. Client field hints cover simple top-level strings, numbers and booleans. Use explicit presentation for ambiguous inputs. The server validates every request, including refinements that cannot be represented in a client contract.

```http
POST /api/admin/management/v1/operations/orders.shipOrder
Origin: https://cms.example.org
Content-Type: application/json
Idempotency-Key: <one-random-uuid-per-intent>

{"contractVersion":1,"input":{"id":"order_example","expectedVersion":4}}
```

Send the signed-in session or a permitted secret API key, never both. Respect the configured host, origin, mutation switch and 1 MiB body limit. Use a key of 16–128 ASCII letters, digits, dots, underscores, colons or hyphens only for idempotent operations. A successful response contains `contractVersion: 1` and `result`. Keep `X-Request-Id` for correlation.

Import only the operation type from the package's server entry in a Dashboard component. The typed client sends wire input, including pre-transform strings, and returns validated output. Dynamic calls return an unknown result.

```tsx
import { useDashboardClient } from 'aonida/dashboard'
import type { shipOrder } from './operations/ship-order.operation.js'

export function useShipOrder() {
  const client = useDashboardClient()
  return (id: string, expectedVersion: number, key: string, signal: AbortSignal) =>
    client.execute<typeof shipOrder>('orders.shipOrder', { id, expectedVersion }, { idempotencyKey: key, signal })
}
```

Gate the button using `useBootstrap()` permissions. Guard duplicate clicks synchronously and show a pending state. Cancel on unmount. Aborting a request cannot undo a commit. Retain the original key on ambiguous failure. Review unsaved changes against the new version before saving.

A successful mutation from a Dashboard session may include `changes` alongside `result`. For example, shipping two lines can change both orders and inventory. The client calls the optional `onChanges({ models, overflow })` observer once, while `execute()` still resolves to the operation result. The observer should mark matching queries stale in the initiating session without replacing an open form. Keep it synchronous and avoid throwing after a confirmed write.

The server projects committed model names through Dashboard visibility. It omits record IDs, values and rolled-back writes. Up to 64 distinct model names are tracked across nested writes. With `overflow: true`, invalidate all model queries in the initiating session because the list is incomplete. This is a response hint for managed writes only. A replay without fresh writes does not reconstruct past changes. Reconcile uncertain outcomes separately.

| HTTP | Stable error codes and response |
| --- | --- |
| 400 | `VALIDATION_FAILED`, `INVALID_OPERATION`. Correct the input, envelope or key. A rejected operation input may include `error.validationIssues` for declared top-level fields. The Dashboard client exposes these on the request error. Display a form-level fallback for nested or unknown paths. The transport omits schema messages and submitted values. |
| 401 / 403 | `UNAUTHENTICATED`, `AMBIGUOUS_CREDENTIALS`, `RECORD_ACCESS_DENIED`, `FORBIDDEN` or a transport policy denial. Recheck current access. |
| 404 | `OPERATION_NOT_FOUND`. Check the installed module and resource. |
| 409 | `REFERENCE_BUSY` means lock contention. `CONCURRENCY_CONFLICT` means a stale precondition. Reload before deciding. `BUSINESS_CONFLICT` and `UNIQUE_CONFLICT` require a new decision. |
| 409 | `IDEMPOTENCY_CONFLICT` means this key identifies different validated input. For `OPERATION_IN_PROGRESS` respect `Retry-After` and reuse the original intent. |
| 413 / 415 | Reduce the request size or send JSON. |
| 429 | `RATE_LIMITED`. Respect `Retry-After` in seconds when provided. |
| 503 | `LIMIT_UNAVAILABLE` or required infrastructure unavailable. Check readiness. |
| 500 | `OPERATION_FAILED`. Reconcile the outcome. Invalid output fails before commit and appears locally as `INVALID_OPERATION_OUTPUT`. |

## Example Usage — limiting expensive reports

Use a trusted actor ID and a fixed action prefix before opening the business transaction.

```ts
const budget = await app.rateLimit.consume({ key: 'export:' + actor.id, limit: 10, window: 60 })
if (!budget.allowed) return { retryAfter: budget.retryAfter }
```

A fixed window starts with its first admitted request. Results contain `allowed`, `limit`, `remaining`, `retryAfter` in seconds and ISO `resetAt`. Use a consistent policy per key, with a limit of 1–1,000,000 and a window of 1–86,400 seconds. Keys are bounded to 512 characters and hashed for storage. Never use raw secrets. The facade uses application or module scope. Declarative limits add registered owner, operation and actor identity. Replicas share PostgreSQL counters within the same database and namespace. Old counters are reclaimed in bounded batches. Authentication and API key budgets remain separate.

Consumption inside a transaction fails. Apply the limit to the outer operation to avoid acquiring another connection while holding the first. Failed business attempts and replay each consume a slot. No limit means no counter query. Limiter failures deny execution. No Redis, additional pool or worker is required.

## Queries and mutations on a module

### Example Usage

A lending office wants an authenticated count of visible loans. Publish the calculation once. Let the existing document service enforce record visibility.

```ts
import { Module, Operation, api } from 'aonida'
import { z } from 'zod'
import { loan } from './models/loan.js'

const statistics = Operation.query({
  management: true,
  input: z.object({}),
  output: z.number(),
  access: { permission: 'loans:statistics' },
  run: () => api.count({ model: 'loan' }),
})

export const loans = Module({
  name: 'loans',
  models: [loan],
  permissions: { statistics: 'View loan statistics' },
  api: { statistics },
})
```

Register `loans` in Config. Inside a verified request use `await app.services.loans.statistics({})` with the configured host, or `await api.execute('loans.statistics', {})` for dynamic dispatch. The first form infers the input and result from the module. A caller in another module must declare the dependency and use the provider's API. A role needs both the statistics grant and the relevant model and field access. Neither registration nor management exposure grants access.

Use `Operation.mutation` for writes, as in the reservation example. A descriptor without a name receives its identity from the API key. Use the bound method or compiled name to execute it. A supplied name must agree with the module and key. Keep explicit names for standalone operations and separately registered private workflow steps. Never register the same method twice. A plain function in the API remains an ordinary server helper with no privileged operation authority. Accessors are rejected without evaluation. The old callable Operation constructor has been removed.

A top-level query uses the existing read snapshot. Nested queries share the current transaction and see its pending writes. Managed document writes, mutation calls, history appends, event emission, job submission and other managed business writes are rejected from queries. The server does not automatically cache or deduplicate operation calls. The framework cannot sandbox arbitrary JavaScript, direct network calls or independently opened connections. Keep query code side-effect free. Infrastructure work such as verifying sessions or charging a configured rate limit may still update technical state.

Mutations share the existing transaction, cancellation signal and correlation identity. Access is checked for each operation. Nested calls cannot change the actor or borrow another operation's write authority. Use `ctx.documents` for a controlled transition. A rate-limited operation must enter outside a transaction. Idempotent mutations require their existing replay authorization and receipts. Other mutations are never retried automatically.

The internal transaction collector can capture up to 64 distinct changed model names and an overflow flag. It follows existing tracked document changes, successful savepoints and transaction commit. It carries no document identifiers, payloads or credentials. The Dashboard receives a filtered hint on successful Management mutations. There is no broadcast.

## Generated Dashboard facades

Development and production builds generate browser bindings from the active Management operations. The starter includes the application import map. Existing applications should add `"#aonida/dashboard/facades": "./.aonida/dashboard-facades.js"` alongside the server facade import mapping in `package.json`. Use the Dashboard import inside the application's browser code. An independently installed package has its own import scope and can receive a typed facade through its browser entry.

### Use Cases

- A lending desk shows the same statistics on two panels. Both use the current session's query cache and share an in-flight request.
- A stock manager reserves inventory. After commit, matching document, list and media queries become stale. A failed operation does not trigger a retry or invalidate model data.
- A module adds a permission-aware control. Auth observes the Dashboard session snapshot without requesting permissions for each button. The server checks privileges again on execution.

### Example Usage

With the loans module above, mount the count only for authorized sessions.

```tsx
import { auth, loans } from '#aonida/dashboard/facades'

function Count() {
  const count = loans.useStatistics({})
  if (count.isError) return <span>Count unavailable</span>
  return <span>{count.isPending ? 'Loading…' : count.data}</span>
}

export function LoanSummary() {
  return auth.useCan('loans:statistics') ? <Count /> : null
}
```

`auth.useUser()` returns the current bootstrap account with name and email. `auth.useActor()` exposes the workspace identity and permission snapshot. `api.useFind({ model: 'loan' })` and `api.useFindById({ model: 'loan', id })` share the existing Dashboard client. `media.useCatalog({ page: 1 })` uses the session's visible upload models.

For the idempotent inventory example, retain one key per intent across uncertain responses. Ordinary mutations need no key.

```tsx
import { inventory } from '#aonida/dashboard/facades'

export function Reserve({ id, expectedVersion, intent }: { id: string; expectedVersion: number; intent: string }) {
  const reserve = inventory.useReserve(intent)
  return <button disabled={reserve.isPending} onClick={() => reserve.mutate({ id, expectedVersion })}>
    Reserve
  </button>
}
```

Generated hooks return native TanStack Query results. For prefetching, pass the current Dashboard client to `loans.statistics.queryOptions(client, {})`. Compatible paginated queries also expose `infiniteQueryOptions(client, input)`, retaining up to five pages. Use `inventory.reserve.mutationOptions(client, queryClient, intent)` for a native mutation. Obtain the current clients inside the Dashboard providers. Avoid sharing them across sessions. Generated queries pass cancellation signals to the transport. Mutation cancellation cannot reverse a committed write.

To add application-specific hooks, use `composeDashboardFacade` from `aonida/dashboard`. For example, `composeDashboardFacade(loans, { useCanReview: () => auth.useCan('loans:statistics') })` returns a new facade without changing the registered bindings. Hooks must have unique `useName` keys. Auth and Media use the same contribution helper.
