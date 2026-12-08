# Jobs and scheduling

Jobs use a trusted handler registry and PostgreSQL execution records. They are separate from the Transactional Outbox, which continues to own delivery of committed events.

## Register a handler

```ts
import { defineJob } from '@aonida/cms'

export const rebuildIndex = defineJob({
  name: 'search.rebuild-index',
  maxAttempts: 4,
  input: {
    parse(value: unknown) {
      if (!value || typeof value !== 'object' || !('model' in value) || typeof value.model !== 'string') {
        throw new TypeError('model must be a string')
      }
      return { model: value.model }
    },
  },
  async run({ input, signal, idempotencyKey, reportProgress }) {
    await reportProgress({ phase: 'indexing', percent: 0 })
    // Call the existing trusted domain operation. Pass signal and idempotencyKey to downstream services when supported.
    return { indexed: input.model.length }
  },
})
```

Add the definition to a module's `jobs` array. The parser is the runtime validation boundary; handler code is trusted server code and must not come from Dashboard input. Job names are stable lowercase identifiers. Inputs are capped at 64 KiB, progress at 8 KiB, results at 32 KiB and failure messages at 1000 characters. Each definition supports at most ten attempts and defaults to three.

Use the default system actor for trusted system operations. If enqueueing on behalf of a user, provide the authenticated user identity and define `authorize`; the runtime calls it again immediately before execution. If current authority has been revoked, the execution fails terminally. The runtime cannot infer domain-specific permissions, so the handler's authorization callback must query the consumer's current authority source.

The public runtime API is `runtime.jobs.enqueue(name, input, options?)`, `schedule(name, input, runAt, options?)`, `get(id)`, `list(options?)`, `cancel(id)`, `retry(id)`, `createSchedule(input)`, `updateSchedule(id, input)`, `setScheduleActive(id, active)`, `cancelSchedule(id)`, `listSchedules()` and `processBatch(options?)`. `processBatch` is bounded to 100 claims per call and is suitable for a serverless endpoint that authenticates its trigger outside the CMS. The core does not register a public HTTP execution endpoint.

## Persistence and migrations

The PostgreSQL adapter stores executions, individual attempts, and recurring schedules using the same ORM-owned connection pool used by CMS persistence. After adding Jobs to an existing project, run `aonida migration:create jobs`, review the generated forward-only migration, then run `aonida migrate`. Runtime startup never applies migrations.

Completed, failed and cancelled execution history is pruned in bounded batches after 30 days when a runner processes work. Input and result payloads are only returned through the trusted runtime API; the administrative list view omits inputs. Do not put credentials or unnecessary personal data in payloads. Generic exception messages are redacted; `JobError` messages are retained, so only include safe operational text in them.

## Scheduling policy

One-time schedules persist an absolute timestamp. Recurring schedules currently use a fixed interval from the time the schedule is created or modified. Intervals advance on UTC instants; `timeZone` is validated and stored for display, but does not change interval arithmetic. This means daylight-saving transitions do not shift ticks. After downtime, the scheduler creates at most one due invocation per schedule and sets the next tick to the current observation time plus one interval; missed ticks are skipped. Duplicate scheduler processes are serialized with row locks and a unique schedule/tick key. `overlap: 'skip'` avoids queueing another invocation while one is queued or running; `allow` permits overlap.

A provider scheduler or persistent worker must call `runtime.jobs.processBatch()` periodically. Each call checks due schedules, prunes bounded history and claims a bounded batch. Schedule invocation precision depends on the external trigger cadence and database availability; the system does not promise exact-time execution. Do not use an in-memory timer as the only trigger in serverless deployments.

## Execution guarantees

PostgreSQL atomically leases queued executions using `FOR UPDATE SKIP LOCKED`. A lease is renewed while a handler is running. Expired leases are recovered as another attempt, and updates from a stale lease owner are rejected. Handlers receive an `AbortSignal`; cancellation is cooperative and cannot reverse external effects already committed. A process shutdown waits up to five seconds for active handlers before closing its database connection.

The guarantee is at-least-once handler invocation after uncertain interruption, not exactly-once side effects. A handler can complete an external effect and lose its lease before recording success. Make effects idempotent and use the stable execution ID exposed as `idempotencyKey` with downstream systems where possible. Generic handler errors retry with bounded exponential delays; throw `new JobError(message, { retryable: false })` for terminal failures or set `retryable: true` to make a domain error retryable. Input validation and `OperationError` failures are terminal. Manual retry is only available for terminal failures and starts a fresh attempt budget.

## Running workers

`aonida jobs:process [limit]` checks schedules and processes one bounded batch. `aonida jobs:worker` polls PostgreSQL continuously and handles SIGINT/SIGTERM. A serverless function can call `runtime.jobs.processBatch({ limit })` from an authenticated platform trigger and return when that bounded batch finishes. PostgreSQL remains the authoritative state in both modes.

## Optional adapters

The built-in PostgreSQL runner is the only implemented execution adapter. Redis and BullMQ are not installed or required. A future adapter must preserve PostgreSQL as the authoritative lifecycle store and define how it recovers lost dispatch notifications before it can safely take execution responsibility.
