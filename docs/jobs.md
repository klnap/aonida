# Jobs and scheduling

Jobs use a trusted handler registry and PostgreSQL execution records. They are separate from the Transactional Outbox, which continues to own delivery of committed events.

## Register a handler

```ts
import { Job } from 'aonida'
import { z } from 'zod'

export const rebuildIndex = Job({
  name: 'search.rebuildIndex',
  maxAttempts: 4,
  input: z.object({ model: z.string().min(1) }),
  async run({ input, ctx }) {
    await ctx.reportProgress({ phase: 'indexing', percent: 0 })
    // Call the existing trusted domain operation. Pass ctx.signal and ctx.idempotencyKey to downstream services when supported.
    return { indexed: input.model.length }
  },
})
```

Add the definition to a module's `jobs` array. The Zod input schema is the runtime validation boundary; an optional Zod `result` schema validates handler output before it is persisted. Without a result parser, output still must be JSON serializable and fit within 32 KiB. Handler code is trusted server code and must not come from Dashboard input. Use stable dotted camelCase Job names. Inputs are capped at 64 KiB, progress at 8 KiB, results at 32 KiB and failure messages at 1000 characters. Each definition supports at most ten attempts and defaults to three.

Trusted work defaults to a system Job identity. This identity alone does not supply an authenticated Actor to `app.api.execute()`. The hook-provided `jobs.enqueue` joins the current transaction. Calling `app.jobs.enqueue` writes independently, including from an Operation. If enqueueing on behalf of a user, provide the authenticated user identity and define `authorize`; the application checks it again immediately before execution. If current authority has been revoked, the execution fails terminally. The application cannot infer domain-specific permissions, so the handler's authorization callback must query the current authority source.

Enqueue and manage jobs and recurring schedules through `app.jobs`; run them with `aonida jobs:worker` or `app.processJobs(options?)` on an App created with `createApp()`. A worker batch claims at most 100 jobs and leases them for 5 to 300 seconds. This worker batch is not a grouped business-job batch. A serverless trigger can call `app.processJobs()` after authenticating the trigger.

```ts
const execution = await app.jobs.enqueue('search.rebuildIndex', { model: 'article' }, {
  idempotencyKey: 'rebuild:article:v3',
})
const schedule = await app.jobs.createSchedule({
  name: 'search.rebuildIndex', input: { model: 'article' }, cron: '0 3 * * *', timeZone: 'Europe/Warsaw',
})
```

`app.jobs.batch([...])` enqueues up to 100 independent jobs as one durable group. `app.jobs.chain([...])` persists an ordered sequence and only exposes the current step to workers; each successful completion advances the next step transactionally. A terminal chain failure cancels later steps, and explicitly retrying that failed step restores those later steps. `getBatch(id)` and `getChain(id)` return durable counts and status derived from persisted executions. Each group is created atomically, and normal Jobs attempt, lease, cancellation, retry, and handler semantics apply to each member.

## Persistence and migrations

The PostgreSQL adapter stores executions, individual attempts, recurring schedules, and grouped execution metadata using the same ORM-owned connection pool used by application persistence. Existing projects need the generated job-groups migration applied before using batch or chain methods. App startup never applies migrations.

Completed, failed and cancelled execution history is pruned in bounded batches after 30 days when a runner processes work. A batch or chain stays intact until all members qualify for removal and fit in the cleanup batch. Its group record and member histories expire together. Input and result payloads are only returned through the trusted server code; the administrative list view omits inputs. Do not put credentials or unnecessary personal data in payloads. Generic exception messages are redacted; `JobError` messages are retained, so only include safe operational text in them.

## Scheduling policy

One-time execution persists the requested absolute instant. Recurring schedules support two distinct modes:

- `everyMs` is elapsed-time recurrence from UTC instants. It is suitable for “every N milliseconds” and does not follow wall-clock changes.
- `cron` is calendar recurrence in the selected IANA `timeZone`. It is suitable for “at 09:00 local time” and follows timezone offset changes.

Calendar expressions use the `cron-parser` syntax accepted by the installed version (five or six fields; the optional sixth field is seconds). During a spring-forward gap, a nonexistent local time advances to the same minute in the first valid hour (for example 02:30 becomes 03:30). During a fall-back overlap, an ambiguous local time runs once at its first occurrence; the repeated hour does not produce a second run. Invalid expressions and unknown IANA zones are rejected when creating or changing a schedule.

The runner makes at most one invocation for due ticks observed after downtime, then advances the recurrence to the next future tick. Fixed intervals retain their original elapsed cadence while coalescing missed ticks. Calendar recurrences advance from the current observation in the configured zone. A recurrence edit or a calendar time zone change recalculates the next tick from the edit time. Input and overlap edits preserve the next tick. Paused schedules do not create invocations; reactivation retains the stored next tick, so an already-due tick is eligible once. `overlap: 'skip'` avoids queueing another invocation while one is queued or running; `allow` permits overlap. PostgreSQL row locks and a unique `(schedule, tick)` constraint serialize duplicate scheduler processes.

A provider scheduler or persistent worker must call `app.processJobs()` periodically. Each call checks due schedules, prunes bounded history and claims a bounded batch. Invocation latency is bounded by trigger cadence, PostgreSQL availability, worker capacity and handler duration. Exact-second execution is not promised. A persistent VPS can run `aonida jobs:worker`; `aonida start` also runs the managed Outbox dispatcher. Run `aonida outbox:worker` when Outbox delivery needs its own process. Serverless deployments should invoke a bounded application batch from an authenticated platform trigger, never an in-memory timer. Schedules are durable, but due work is not executed while no worker or trigger is running; after downtime, missed recurrence ticks coalesce according to the policy above.

## BullMQ backend review and current integration status

BullMQ 6.7.13 is the pinned stable v6 release reviewed on 2026-12-11. The published npm tarball contains the PostgreSQL backend and ordered schema migrations (currently 13 migration entries), and its PostgreSQL adapter uses a dedicated `bullmq` schema, an explicit `runMigrations()` step, regular `pg.Pool` queries, and a separate `LISTEN` connection. It supports the same Queue/Worker/QueueEvents/FlowProducer surface on PostgreSQL and Redis. The upstream PostgreSQL backend requires PostgreSQL 13+ (14+ recommended) and the `pg` peer; Redis users must provide a Redis client peer. The package checks its schema version and does not support schema downgrades.

Upstream references: [PostgreSQL backend and migrations](https://docs.bullmq.io/guide/postgresql), [connection ownership](https://docs.bullmq.io/guide/connections), [v6 changelog](https://docs.bullmq.io/changelog), [published v6 package](https://www.npmjs.com/package/bullmq).

The current framework integration below remains an optional wakeup adapter (now on BullMQ 6.7.13) for either Redis or PostgreSQL. It is not yet a BullMQ-owned queue backend, and the PostgreSQL native job tables remain the queue engine. This must not be described as satisfying the BullMQ v6 consolidation assignment.

BullMQ PostgreSQL migrations are library-owned and must run as an explicit deployment step, separate from MikroORM application migrations. BullMQ writes cannot join an unrelated aonida application transaction; any migration of transaction-bound enqueueing must use a durable post-commit dispatch record (the existing Outbox is the applicable delivery boundary). Queue backend reachability also does not prove a worker is available. These constraints are required design inputs, not evidence that jobs have been migrated.

## Optional BullMQ wakeup adapter

The optional `aonida/jobs/bullmq` subpath provides a BullMQ worker against Redis or BullMQ's PostgreSQL backend. BullMQ stores recurring wakeups only; each wake calls the same `app.processJobs()` method. PostgreSQL remains authoritative for invocation status, attempts, retries, cancellation, progress, result, idempotency, claims and leases. Native and BullMQ runners may both be active safely because both claim from the same atomic PostgreSQL queue. Redis downtime delays adapter wakeups but does not lose PostgreSQL work; resume the native runner or restore Redis polling to recover due work. The `bullmq` and `ioredis` dependencies are optional and are only needed when this subpath is used.

```ts
import { createBullMQRunner } from 'aonida/jobs/bullmq'
import config from './app.config.js'
import { createApp } from 'aonida'

const app = await createApp(config)

const bullmqRunner = await createBullMQRunner({
  connection: { host: '127.0.0.1', port: 6379 },
  jobs: { processBatch: app.processJobs },
})

// Close the wakeup provider before its application.
await bullmqRunner.close()
await app.close()
```

## Execution guarantees

PostgreSQL atomically leases queued executions using `FOR UPDATE SKIP LOCKED`. A lease is renewed while a handler is running. Expired leases are recovered as another attempt, and updates from a stale lease owner are rejected. Handlers receive an `AbortSignal`; cancellation is cooperative and cannot reverse external effects already committed. An optional `timeoutMs` aborts the signal and lets the runner record a terminal `JOB_TIMEOUT` outcome. JavaScript cannot forcibly stop a non-cooperative handler; it may continue running after the runner abandons its attempt, so handlers must honor the signal and make external effects idempotent. App shutdown stops admitting batches, signals cancellation, and lets admitted work settle before closing PostgreSQL.

The guarantee is at-least-once handler invocation after uncertain interruption, not exactly-once side effects. A handler can complete an external effect and lose its lease before recording success. Make effects idempotent and use the stable execution ID exposed as `idempotencyKey` with downstream systems where possible. Generic handler errors are terminal. Throw `new JobError(message, { retryable: true })` only when repeating the effect is safe. Retries use exponential delays starting at one second and capped at five minutes. Cooperative shutdown can requeue work within the attempt budget when the runner observes its own abort reason. A separate failure during shutdown retains its own retry policy. Input validation and `OperationError` failures are terminal. Manual retry is only available for terminal failures when the definition permits it and starts a fresh attempt budget, subject to a lifetime limit of 100 attempts. Reconcile uncertain external outcomes first.

## Running workers

`aonida jobs:process [limit]` checks schedules and processes one bounded batch. `aonida jobs:worker` polls PostgreSQL continuously, records a database heartbeat every 10 seconds with a 30-second lease, and handles SIGINT/SIGTERM by deleting its heartbeat before application shutdown. Abrupt termination leaves an expired heartbeat; Doctor counts it as stale for one day. A later worker registration removes older expired rows; if no worker starts again, old diagnostic rows remain inert. `aonida outbox:process` handles one batch; `aonida outbox:worker` polls until SIGINT/SIGTERM. A HTTP app runs the Outbox processor as a lifecycle-owned background task. A request-scoped `createApp()` does not start Jobs polling; call `app.processJobs({ limit })` and `app.processOutbox({ limit })` from an authenticated platform trigger and close the application before returning. Persistent worker diagnostics do not observe serverless trigger configuration or invocation success. PostgreSQL remains authoritative in all modes.

### Vercel Cron with Next.js

Vercel Cron invokes a production route with an HTTP GET. Configure a route and cron entry in the consumer project; the aonida package does not add a cloud-specific dependency or claim to register the hosted schedule. Vercel sends `Authorization: Bearer $CRON_SECRET`; reject the request when the secret is unset or does not match. Keep the route uncached and use a cadence supported by the deployment plan. Do not rely on Vercel to retry failed invocations: the next invocation discovers overdue durable work in PostgreSQL. Repeated or overlapping invocations are safe because PostgreSQL leases and schedule idempotency coordinate them.

```ts
// app/api/cron/aonida/route.ts
import { createApp } from 'aonida'
import config from '../../../../app.config'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response('Unauthorized', { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }

  const application = await createApp(config, { root: process.cwd(), production: true })
  try {
    const [jobs, outbox] = await Promise.all([
      application.processJobs({ limit: 25 }),
      application.processOutbox({ limit: 25 }),
    ])
    return Response.json({ jobs, outbox }, { headers: { 'Cache-Control': 'no-store' } })
  } finally {
    await application.close()
  }
}
```

Register `/api/cron/aonida` in the consumer's `vercel.json` `crons` array and set `CRON_SECRET` in the production environment. This example wires the documented handler contract; an actual Vercel deployment and trigger remain separately verified. Choose limits and function duration so the bounded job and Outbox dispatch deadlines fit the invocation budget.

## Optional adapters

The BullMQ adapter is a wakeup transport and does not execute handler functions directly. It does not own or mirror the job lifecycle. Redis is optional; the native PostgreSQL worker remains complete without it.

### Optional Redis wakeups

Use the queue adapter to wake a persistent worker for indexing while keeping job identity, retries and execution in PostgreSQL. A request-only host or a host configured only for caching opens no queue connection.

```ts
import { Config } from 'aonida'
import { bullmq } from 'aonida/jobs/bullmq'

export default Config({
  providers: {
    queue: bullmq({ url: process.env.QUEUE_URL!, namespace: 'catalog-jobs' }),
  },
})
```

Start the worker with `bun run aonida jobs:worker`. The adapter owns a separate Redis connection and checks for a non-evicting memory policy. Use a separate queue deployment if the cache requires eviction. The worker also polls PostgreSQL when idle to recover missed wakeups. A queue wakeup carries no business payload. The existing explicit runner remains available for applications that manage worker startup themselves.
