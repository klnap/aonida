# Native Workflows

Use a workflow when a business process branches on earlier results, waits for an event, or requires explicit recovery. Use an Operation for one business action, a Job for independent background work, a Batch for independent Jobs and a Chain for a fixed sequence. Apps without declared workflows do not register a workflow worker or subscribe to events.

## Example Usage — import an article

The model in this example is an existing unlocalized, publishable `article` with a text title. Register the module in the same App as that model.

```ts
import { Module, Operation, Workflow } from 'aonida'
import { z } from 'zod'

const article = z.object({ title: z.string().min(1) })
const access = { permission: 'documents:write' } as const
const createDraft = Operation.mutation({
  name: 'articles.draft', workflow: 'transactional', input: article, access,
  output: z.object({ id: z.string() }),
  async run({ input, ctx }) {
    const row = await ctx.documents.create({ model: 'article', data: input })
    return { id: row.id }
  },
})
export const importArticle = Workflow({
  name: 'articles.import', version: 1, input: article, access,
  async run({ input, step }) {
    return step.run('draft', createDraft, input)
  },
})
export const articles = Module({
  name: 'articles', operations: [createDraft], workflows: [importArticle],
})
```

Run the standard reviewed `aonida migrate` before deploying workers. Use a current signed-in user Actor returned by `app.module.get('auth').authenticate`. The user must have the necessary model, field and action permissions.

```ts
import { workflows } from 'aonida'

const id = await workflows.start('articles.import', { title: 'News' }, {
  actor, idempotencyKey: sourceId,
})
const state = await workflows.wait(id, { actor, timeoutMs: 500 })
if (state.status === 'succeeded') console.log(state.output.id)
```

You can pass the registered declaration instead of its name. Literal module tuples preserve name, input and result inference. A start commits a run and its first Job. Reuse the same key after a lost response. It is scoped to the principal and workflow name. Changed normalized input or version conflicts. Omit the key to request a fresh run each time. Do not start a workflow from a transaction. Emit a durable event inside that transaction for an independent start.

## Writing replayable code

Every turn can execute `run` again. Use ordinary conditions and loops over immutable inputs and recorded results. Keep clocks, random numbers, provider calls, reads and writes out of workflow bodies. Put effects in Steps or Operations. Avoid untracked promises, ambient mutable state, arbitrary races, catching suspension and effectful `finally` blocks. The engine is for trusted application code and cannot sandbox JavaScript.

- Use stable unique labels in each scope. In a loop, include a unique immutable item ID. Labels are limited to 180 characters and cannot start with `$`. Keep sensitive data out of labels.
- `step.parallel('resources', [b => b.run('storage', store, input), b => b.run('seat', seat, input)])` returns results in tuple order. Always use the branch handle. Preserve branch order. Parallel effects can commit independently. Keep concurrent actions independent.
- `step.workflow('provision', provision, input)` joins a registered child in the same run and grant. Its own access rule applies. Cancellation and undo cover the joined work.
- Add an optional workflow `output` schema for runtime validation. Invalid workflow output cannot roll back earlier transactions. All snapshots must be bounded, lossless JSON. Encode dates and other special values explicitly. Use `null` for an intentionally empty result.
- Run a consistent build across producers and workers. A version, manifest or command mismatch stops progress. The manifest includes registered workflows, Operations, available schema descriptions and hooks. This conservative comparison can block runs after unrelated module changes. Bump `version` and explicit `revision` values when changing closures, opaque parsers, provider behavior or dependencies. Keep a compatible build available, drain before replacing definitions and restore a matching build before retrying a blocked run. There is one active version per name. There is no automatic history migration.

## Effects, retries and compensation

`workflow: 'transactional'` is a promise by the Operation author. Include only registered Operations whose effects, hooks and nested calls participate in the framework transaction. A successful local checkpoint includes validated output, prepared undo input and the domain mutation. Use the transaction-bound document API and Outbox. Direct network calls, independent transactions and after-commit callbacks cannot be made atomic by this flag.

For a reusable provider action use `Step({ name, mode, input, output, async run({ input, key, signal }) { … } })`. Pass the supplied key to a provider with a durable deduplication contract before choosing `mode: 'idempotent'`. Pass the signal to the transport. Use `mode: 'external'` when the provider cannot guarantee safe repeats. A deadline or interruption can leave an external effect committed despite an absent response.

A safe transient failure can throw `new WorkflowRetry()`. Local rollback and explicit idempotency permit up to three business attempts with delayed backoff. Job delivery and lease recovery have separate budgets. An interrupted invocation counts toward the three business attempts. Cancelling during an idempotent retry delay requires reconciliation because the provider may already have accepted the request. External ambiguity enters `reconcile`. Verify provider records against the specific entry in `pendingInvocations`. The `pending` list contains labels for inspection only. Only a current Super Admin can record the evidence reference, and the original execution grant must still be valid.

```ts
const state = await workflows.get(id, { actor })
if (state?.status === 'reconcile') {
  const occurrence = state.pendingInvocations.find(item => item.key === verifiedKey)
  if (occurrence && occurrence.invocation === verifiedInvocation) {
    await workflows.reconcile(id, {
      actor, ...occurrence, evidence: receiptReference,
      outcome: 'committed', output: verifiedResult,
    })
  }
}
```

Use `outcome: 'noEffect'` only with positive evidence that another invocation is safe. Both decisions require the inspected key and invocation number. After a lost response, repeat the same decision with the same actor, evidence and output. It returns the current snapshot without scheduling more work. A conflicting decision or a newer invocation of that key requires fresh inspection. Resolution is audited. Never use a secret or full provider response as evidence. There is no exactly-once guarantee for arbitrary external effects.

When several requests need reconciliation, inspect the returned snapshot after each decision. A committed result must pass that Step's output schema. A recorded receipt stays in the journal while the other calls remain unresolved. The worker evaluates business logic following those receipts after the last decision. A rejection at that point can still fail the workflow or start compensation.

Attach a compensating Operation to a transactional call with `step.run('reserve', reserve, input, { compensate: release, prepare: reservation => ({ id: reservation.id, version: reservation.version }) })`. Keep `prepare` deterministic. Validate the resource ID and use `expectedVersion` in the release Operation. Successful actions unwind in reverse dependency order after branches settle. A failed undo stops cleanup. Resolve concurrent changes before an authorized retry. Successful releases retain their receipts. Irreversible effects can require manual intervention. An idempotency key protects against duplication and does not provide an undo action.

## Waits and starts

Configure the [Transactional Outbox](application.md) and register durable events. Declare `signals: [{ event: received, field: 'returnToken' }]` on the root workflow, including signals used by joined children. This subscribes before the first wait and allows early arrival.

```ts
const receipt = await step.waitForEvent('receipt', received, {
  field: 'returnToken', equals: input.token, timeoutMs: 86400000,
})
if (receipt.kind === 'timeout') return { accepted: false }
await step.sleep('cooldown', 1000)
return { accepted: true }
```

Use a fresh, unguessable scalar token per wait generation across the App. Bind it to tenant and business identity in the producing domain. Validate producer authority before emitting events. One event name, field and token identifies one consumer. The first stored arrival wins against redelivery. A due timeout wins only when processed before a matching arrival. Timers use delayed Jobs. Suspended workflows hold no worker or request.

For server-owned starts, explicitly configure `system: { access: { permissions, models, locales }, event, scheduleInput }`. Supply either trigger or both. The event payload must match the workflow input. For recurring starts use `app.jobs.createSchedule({ name: 'workflows.start.catalog.sync', input: {}, everyMs: 60000 })` for a workflow named `catalog.sync` with fixed `scheduleInput`. Each scheduled Job identifies a separate start. Only trusted server code may enqueue these Jobs. Event and Job payloads cannot select the authority. Treat the scoped profile as a service identity and grant only necessary permissions.

## Inspection and recovery

`get(id, { actor })` returns a snapshot or null for a missing or hidden run. `wait` observes for at most 30 seconds. A caller timeout returns the latest snapshot. Aborting observation leaves execution intact. `cancel` requests a stop and may initiate compensation or reconciliation. `retry` requires an eligible stopped run. A retry of failed compensation resumes unfinished undo. Inspect the returned state after each control call.

Read `outcome` for the failed action. A local rollback leaves earlier receipts intact. A failure before dispatch reports `notStarted`. An irreversible receipt reports `committed`. An unresolved provider invocation reports `unknown` and needs reconciliation. The `completed` count includes waits and timers. Use `committedEffects` for forward business receipts and `compensatedEffects` for successful releases. A failed release can report `rolledBack` while the original reservation remains committed. Inspect the resource version before retrying cleanup.

When several branches fail, resolve every uncertain provider invocation first. A committed decision records a receipt. A no-effect decision clears that invocation. Neither decision overrides a local rollback. Cancellation still stops forward work and can start cleanup.

A local access denial takes precedence over a terminal business failure, which takes precedence over an ordinary transient failure. Ties follow the order in which the engine admitted the actions. Access denial always stops automatic retry. A terminal local failure in the same group also prevents manual forward retry. For an eligible access failure, restore access within the original grant before requesting retry. During cleanup the reported failure belongs to the failed release.

The initiating user or a current Super Admin can manage runs. Normal callers must retain workflow access. Execution uses a 90-day, run-specific ceiling intersected with current active user permissions and roles. It survives session expiry. The worker never inherits administrator bypass, and human-only actions cannot run deferred. Disabling a user, removing access or changing the manifest can block completion and cleanup. An administrator retry does not substitute the administrator's authority for the original grant. Expired grants need operator review. No reusable authentication tokens are stored by the engine.

For transactional Operations and compensation, a revocation that takes effect before the final authorization check can roll back the mutation, Outbox entry and checkpoint together. If the check locks the applicable grants first, the revocation waits for that transaction to finish. A subsequent turn rechecks access. External providers do not share this commit boundary.

Serve Jobs with `aonida jobs:worker` or bounded `app.processJobs({ limit, signal })` invocations. Also process Outbox deliveries when using events. Supervise the worker and set platform budgets for application code. A worker heartbeat alone cannot prove progress. `aonida app:info --json` lists definitions, while Doctor and protected diagnostics report storage and intervention state. Logs contain run IDs and lifecycle events. Use the local TypeScript API for controls.

Limits include eight simultaneous actions, 16 path segments before the occurrence label, 256 commands including frame markers, 1,024 attempts and 64 KiB per snapshot. Admission reserves space for results inside a 2 MiB run journal. A delay must be an integer from 1 to 2,592,000,000 milliseconds (30 days). Provider deadlines default to 30 seconds and allow at most 60 seconds. Resume Jobs have a 120-second deadline. Transactional Operations receive the worker signal on `ctx.signal`. Trusted handlers must cooperate with cancellation.

PostgreSQL stores payloads, outputs and undo data as JSON. Keep credentials and unnecessary personal data out of them. Use encrypted storage, scoped database access and protected backups. Jobs maintenance removes successful, cancelled and compensated histories and closed or unmatched signals after 90 days in bounded batches. Deduplication ends with retention. Resolve failed and ambiguous runs explicitly. Each continuation reads and rewrites the bounded journal. Return small identifiers and versions from Operations. Keep large files and full provider responses outside the journal. No hosted deployment qualification is implied.
