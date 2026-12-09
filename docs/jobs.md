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

Add the definition to a module's `jobs` array. The input parser is the runtime validation boundary; an optional `result` parser validates handler output before it is persisted. Without a result parser, output still must be JSON serializable and fit within 32 KiB. Handler code is trusted server code and must not come from Dashboard input. Job names are stable lowercase identifiers. Inputs are capped at 64 KiB, progress at 8 KiB, results at 32 KiB and failure messages at 1000 characters. Each definition supports at most ten attempts and defaults to three.

Use the default system actor for trusted system operations. If enqueueing on behalf of a user, provide the authenticated user identity and define `authorize`; the runtime calls it again immediately before execution. If current authority has been revoked, the execution fails terminally. The runtime cannot infer domain-specific permissions, so the handler's authorization callback must query the consumer's current authority source.

The public runtime API is `runtime.jobs.enqueue(name, input, options?)`, `schedule(name, input, runAt, options?)`, `get(id)`, `list(options?)`, `cancel(id)`, `retry(id)`, `createSchedule(input)`, `updateSchedule(id, input)`, `setScheduleActive(id, active)`, `cancelSchedule(id)`, `listSchedules()` and `processBatch(options?)`. `processBatch` is bounded to 100 claims per call and leases between 3 and 300 seconds; it is suitable for a serverless endpoint that authenticates its trigger outside the CMS. The core does not register a public HTTP execution endpoint.

## Persistence and migrations

The PostgreSQL adapter stores executions, individual attempts, and recurring schedules using the same ORM-owned connection pool used by CMS persistence. After adding Jobs to an existing project, run `aonida migration:create jobs`, review the generated forward-only migration, then run `aonida migrate`. Runtime startup never applies migrations.

Completed, failed and cancelled execution history is pruned in bounded batches after 30 days when a runner processes work. Input and result payloads are only returned through the trusted runtime API; the administrative list view omits inputs. Do not put credentials or unnecessary personal data in payloads. Generic exception messages are redacted; `JobError` messages are retained, so only include safe operational text in them.

## Scheduling policy

One-time execution uses `runtime.jobs.schedule(name, input, runAt, options?)` and persists the requested absolute instant. Recurring schedules support two distinct modes:

- `everyMs` is elapsed-time recurrence from UTC instants. It is suitable for “every N milliseconds” and does not follow wall-clock changes.
- `cron` is calendar recurrence in the selected IANA `timeZone`. It is suitable for “at 09:00 local time” and follows timezone offset changes.

Calendar expressions use the `cron-parser` syntax accepted by the installed version (five or six fields; the optional sixth field is seconds). During a spring-forward gap, a nonexistent local time advances to the same minute in the first valid hour (for example 02:30 becomes 03:30). During a fall-back overlap, an ambiguous local time runs once at its first occurrence; the repeated hour does not produce a second run. Invalid expressions and unknown IANA zones are rejected when creating or changing a schedule.

The runner makes at most one invocation for due ticks observed after downtime, then advances the recurrence to the next future tick. Fixed intervals retain their original elapsed cadence while coalescing missed ticks. Calendar recurrences advance from the current observation in the configured zone. A schedule edit recalculates its next tick from the edit time. Paused schedules do not create invocations; reactivation retains the stored next tick, so an already-due tick is eligible once. `overlap: 'skip'` avoids queueing another invocation while one is queued or running; `allow` permits overlap. PostgreSQL row locks and a unique `(schedule, tick)` constraint serialize duplicate scheduler processes.

A provider scheduler or persistent worker must call `runtime.jobs.processBatch()` periodically. Each call checks due schedules, prunes bounded history and claims a bounded batch. Invocation latency is bounded by trigger cadence, PostgreSQL availability, worker capacity and handler duration. Exact-second execution is not promised. A persistent process can use `aonida jobs:worker`; serverless deployments should use an authenticated platform trigger rather than an in-memory timer.

## Optional BullMQ wakeup adapter

The optional `@aonida/jobs-bullmq` package can run a BullMQ worker against Redis. BullMQ stores recurring wakeups only; each wake calls the same `runtime.jobs.processBatch()` method. PostgreSQL remains authoritative for invocation status, attempts, retries, cancellation, progress, result, idempotency, claims and leases. Native and BullMQ runners may both be active safely because both claim from the same atomic PostgreSQL queue. Redis downtime delays adapter wakeups but does not lose PostgreSQL work; resume the native runner or restore Redis polling to recover due work. Redis and BullMQ are not dependencies of the default CMS runtime.

```ts
import { createBullMQRunner } from '@aonida/jobs-bullmq'

const bullmqRunner = await createBullMQRunner({
  connection: { host: '127.0.0.1', port: 6379 },
  jobs: runtime.jobs,
})

// On shutdown, close the wakeup worker before closing the CMS runtime.
await bullmqRunner.close()
await runtime.close()
```

## Execution guarantees

PostgreSQL atomically leases queued executions using `FOR UPDATE SKIP LOCKED`. A lease is renewed while a handler is running. Expired leases are recovered as another attempt, and updates from a stale lease owner are rejected. Handlers receive an `AbortSignal`; cancellation is cooperative and cannot reverse external effects already committed. An optional `timeoutMs` aborts the signal and lets the runner record a bounded retryable `JOB_TIMEOUT` outcome. JavaScript cannot forcibly stop a non-cooperative handler; it may continue running after the runner abandons its attempt, so handlers must honor the signal and make external effects idempotent. A process shutdown waits up to five seconds for active handlers before closing its database connection.

The guarantee is at-least-once handler invocation after uncertain interruption, not exactly-once side effects. A handler can complete an external effect and lose its lease before recording success. Make effects idempotent and use the stable execution ID exposed as `idempotencyKey` with downstream systems where possible. Generic handler errors retry with bounded exponential delays; throw `new JobError(message, { retryable: false })` for terminal failures or set `retryable: true` to make a domain error retryable. Input validation and `OperationError` failures are terminal. Manual retry is only available for terminal failures and starts a fresh attempt budget.

## Running workers

`aonida jobs:process [limit]` checks schedules and processes one bounded batch. `aonida jobs:worker` polls PostgreSQL continuously and handles SIGINT/SIGTERM. A serverless function can call `runtime.jobs.processBatch({ limit })` from an authenticated platform trigger and return when that bounded batch finishes. PostgreSQL remains the authoritative state in both modes.

## Optional adapters

The BullMQ adapter is a wakeup transport and does not execute handler functions directly. It does not own or mirror the job lifecycle. Redis is optional; the native PostgreSQL worker remains complete without it.
