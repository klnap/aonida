# Stage 06 · Unified execution architecture

Reviewed from `cbbbd7c` on 2026-12-15. **PARTIAL** for future orchestration. The existing PostgreSQL execution foundation can carry continuation work. A checkpoint store, durable wait correlation and delegated execution authority remain design requirements. No workflow API, migration, new registry, queue or service is required by this change.

## Ownership and evidence

**VERIFIED** means observed in the named implementation or test within the stated scope. **PARTIAL** identifies a bounded result with a remaining gap. **FAILED** records a reproduced failure. **NOT VERIFIED** means no qualifying evidence here. **UNSUPPORTED** means the current contract does not supply the guarantee. **NOT APPLICABLE** indicates work outside this decision.

| Owner | Decision or durable state | Evidence |
| --- | --- | --- |
| Models, Fields, Modules | Domain data, reusable contracts, dependency order and instance-local registration | `models/registry.ts`, `application/app-services.ts` under `packages/aonida/src`. Module setup follows dependency order and teardown reverses it. |
| Operations | Registered business action, validation, current actor, access and transaction participation | `application/instance.ts` (`execute`, `runAuthorized`, `invokeOperation`), `models/declarations.type-test.ts` |
| Content hooks | Extend an existing mutation. Before hooks can replace data. Both phases can reject. | `packages/aonida/src/execution/model-operations.ts` (`runAfterHooks`, `queuePublicChange`, `makeAPI`) |
| Events and subscribers | Declare a fact and register independent reactions per App | `instance.ts` (`emit`, `on`, `deliverEvent`). No implicit process participation or authority. |
| Outbox | Store event and per-target deliveries, claim, dispatch, retry and settle | `packages/modules/content/postgres/outbox.ts` (`appendCustom`, `dispatch`, `process`) |
| Jobs and queue | Definitions supply trusted code. PostgreSQL executions are the queue. Attempts record individual ownership periods. | `packages/modules/jobs/{jobs,jobs-runtime,postgres/jobs}.ts`, `cms_job_execution`, `cms_job_attempt` |
| Worker | Request work, run handlers, renew, signal cancellation and submit outcomes. PostgreSQL fences writes. | `processBatch`, `postgresJobs`, `packages/aonida/src/cli.ts` |
| Scheduler and cron | Turn due recurrence rows into eligible executions. Cron expresses a local calendar. | `nextOccurrence`, `nextAfter`, `processSchedules`, `cms_job_schedule` |
| Batch and chain | Independent members or a fixed sequence gated by `current_step` | `createGroup`, `refreshGroups`, `getGroup`, `cms_job_group` |
| BullMQ | Optional recurring wakeup and provider connection lifecycle | `packages/providers/jobs/bullmq/src/index.ts` (`createBullMQRunner`). Redis and BullMQ PostgreSQL both invoke the native batch. |
| Future Step and Workflow | Proposed occurrence boundary and process state, respectively | **UNSUPPORTED** today. Dynamic branching, output dependencies, compensation and durable waiting belong in the next design. |

## Transaction and event paths

```text
app.api.execute → require actor input → resolve declaration → parse input
  → resolve current trusted actor → open transaction → participate
    → authorize → run → validate optional output → drain admitted work
      ↳ nested execute → same actor + transaction → authorize again
      ↳ document mutation → hooks, domain writes, transactional Jobs or Outbox
  → commit → ordered after-commit callbacks
  ↳ participant failure → rollback → no transaction-bound deliveries
```

**VERIFIED.** Registered strings and their declaration objects use the same frozen registry snapshot. A different object with that name fails before its parser or handler runs. A standalone trusted declaration with an unused name remains valid. Concrete configurations infer literal names, inputs and outputs. Dynamic strings return `unknown`. Admin and Management transports retain their separate access contracts. Registration creates no HTTP route.

`settleTransactionWork` tracks admitted promises and retains their failures even if a caller catches one. A nested output failure therefore poisons the transaction. Missing identity, lookup and parsing can reject before participation. Catching a preflight error does not have the same guarantee. Nested calls cannot swap actors. Retained document handles reject after scope closure. Unknown handler exceptions map to `OPERATION_FAILED` (abort to `CANCELLED`) with unknown outcome. Input validation is pre-execution. `runTransaction` runs follow-ups sequentially after commit and reports `AFTER_COMMIT_FAILED` with committed outcome on failure. Remaining callbacks can be skipped. Neither a callback nor an email or network effect is a durable rollback mechanism.

```text
in-process emit outside transaction → validate → await each local listener
durable emit → validate stable JSON → append event + @subscriber rows → commit
  → claim delivery → resolve stable ID + event name → parse again → listener
publication transaction → public event + target rows → commit → external dispatcher
  → record per-target outcome by lease token → retry / exhaust / operator action
```

**VERIFIED.** In-process emission inside a transaction rejects. Durable emission outside one opens a transaction. The internal path needs one to 32 unique registered targets and at most 256 KiB of stable JSON. Missing registrations at emission reject. A handler removed after emission cannot redirect its payload to a webhook. Missing or throwing handlers leave retryable deliveries. The processor uses a six-minute lease, up to eight attempts per budget, jitter and bounded retry hints. Ambiguous acceptance can repeat. The dispatcher owns transport and signing configuration. Outbox owns delivery retry. A shutdown can leave a claim for lease recovery.

A durable listener receives the event ID, parsed payload, App and signal. No authenticated actor is inherited. A call to an Operation without authority fails. Trusted listeners can deliberately enqueue system work. Use a subscriber-specific event key with the Job name, stable across redelivery. The unique key lasts only as long as the execution record. Reusing the key returns the existing execution even if arguments differ. Scope keys by principal and purpose where needed. For longer replay windows or non-Job effects, persist a consumer receipt with the effect or use provider idempotency and reconciliation.

## Jobs, schedules and workers

```text
enqueue / delayed runAt / recurring tick → queued execution
  → eligible row lock (SKIP LOCKED) → running + owner + lease + attempt
    → parse → resolve active user and authorize if user → handler → validate result
    → owner and live lease checked → success / cancellation / failure / requeue
expired lease → new claim and lease_lost history, or terminal reap if cancelled or spent
native poll / bounded trigger / BullMQ wake → same processBatch
```

**VERIFIED.** A batch admits 1–100 claims with 5–300 second leases. One fresh owner token per claim call fences heartbeat, progress, success and failure together with execution ID, running state and unexpired database time. A heartbeat failure logs a warning. A lost lease aborts cooperative work. An uncooperative handler can continue after timeout or lease loss. Cancellation is a request and can race successful completion. Progress is throttled to one update per second. JSON limits are 64 KiB input, 8 KiB progress and 32 KiB result. Definitions allow 1–10 attempts (default three), manual retry resets the budget subject to policy and 100 lifetime attempts. Execution ID stays fixed across attempts.

Generic failures, invalid results, deadlines and Operation errors are terminal. Only explicit retryable `JobError` requests handler retry with exponential delay capped at five minutes. Cooperative shutdown can requeue within budget. Independent failures retain their classification. Lease expiry can repeat an interrupted effect. **UNSUPPORTED** for arbitrary exactly-once side effects. Keep downstream keys stable and reconcile uncertain outcomes before manual retry.

The tracked App stops admission, aborts workers and module signals, stops delivery, drains admitted calls, then disposes modules and resources. The persistent CLI renews a 30-second diagnostic heartbeat every ten seconds and unregisters on orderly exit. This is separate from execution leases. Close an optional BullMQ runner before closing its App. Duplicate wakeups contend on native claims. Loss of Redis can delay polling. A native runner can still drain PostgreSQL. **NOT VERIFIED** for a live provider network partition or a non-cooperative handler that outlives shutdown.

One-time delay changes the eligible instant of a single execution. A recurrence creates new executions. Interval ticks preserve elapsed cadence and coalesce downtime. Calendar ticks advance from observation in the configured IANA zone. Warsaw 02:30 advances to 03:30 in the spring gap and occurs only at the first fall overlap in the tested cases. Pausing retains the next tick. Recurrence edits and calendar zone changes recompute it. Input or overlap edits alone preserve it. Skip suppresses an occurrence while an earlier one is queued or running. Allow permits overlap. Row locks serialize scans, a unique schedule/tick pair rejects repeats, and insertion and advancement commit together.

Groups are created transactionally with at most 100 members. Chain success advances the cursor, terminal failure cancels successors and retry restores them. A batch can report failure while independent members are still active. Group locks precede a fresh count under ordinary READ COMMITTED isolation. Terminal time requires all members to settle. Retention uses a 30-day cutoff and a 100-execution cleanup budget per runner call. It skips partial or locked groups. **PARTIAL** for historical groups whose members were already pruned. Lost history cannot be reconstructed by this fix.

## Reference review

**VERIFIED by source inspection** at the linked release commits. The final column is design inference for aonida. No reference suite was executed and no upstream implementation was imported. MIT reuse requires preserving applicable notices. The restricted trees below are research references only. The Sanity scope is the open client, not hosted service internals.

| Pin and source | Observed behavior and license boundary | Decision |
| --- | --- | --- |
| [Payload v3.96.0](https://github.com/payloadcms/payload/blob/bbcfa00a87a314b8dd59f37e160c7c41963993af/packages/payload/src/queues/operations/runJobs/index.ts) | `runJobs` checks runner access when enabled and conditionally updates processing state for a selected ID. MIT. | Keep admission separate from per-attempt authorization and expiry fencing. |
| [Medusa v2.24.1](https://github.com/medusajs/medusa/blob/f4826683c0c826fc72593488f13fe0eee456ac42/packages/core/orchestration/src/transaction/transaction-orchestrator.ts) | `TransactionOrchestrator` computes forward and compensation paths and manages step retry timing. MIT core with separately licensed enterprise material. | Compensation needs process history beyond chain position. Symbolic construction is optional design space. |
| [Laravel v13.47.0](https://github.com/laravel/framework/blob/bc2c3c7b9b24767c9b70616a4071e4f007288797/src/Illuminate/Queue/Queue.php) | `enqueueUsing` can defer dispatch through a database transaction callback. MIT. | A callback alone leaves a crash window. Prefer transaction-bound native rows for required effects. |
| [Sanity client v8.18.0](https://github.com/sanity-io/client/blob/70e7241b17884bd46be1c117fd4be7dd5ec651be/src/data/transaction.ts) | `Transaction.commit` passes serialized mutations to the client. MIT. | A remote mutation envelope cannot establish a shared local SQL transaction. |
| [Directus v12.7.0](https://github.com/directus/directus/blob/3e3bdddd20bc5f80200452d2b1aad4e3029c95e4/api/src/flows.ts) | `FlowManager` distinguishes filters, actions and synchronized schedule triggers, with accountability in event context. [MSCL-1.0-GPL](https://github.com/directus/directus/blob/3e3bdddd20bc5f80200452d2b1aad4e3029c95e4/license) includes competing-use restrictions. | Keep veto hooks distinct from independent reactions and retain one scheduler. |
| [Strapi v5.66.0](https://github.com/strapi/strapi/blob/9a910bb6f2b85a969a23929185ad780411562b58/packages/core/database/src/transaction-context.ts) | `commit`, `rollback` and `savepoint` scope callbacks and propagate successful child callbacks. See [community, cloud and EE conditions](https://github.com/strapi/strapi/blob/9a910bb6f2b85a969a23929185ad780411562b58/LICENSE). | Explicitly distinguish participation from independent savepoint recovery. |
| [DBOS TS v5.8](https://github.com/dbos-inc/dbos-transact-ts/blob/fd0ab21592c4d8256de31946450e4c398d8fc281/src/system_database.ts) | `recv` checks recorded operation identity and checks persisted notifications after registering a listener. [Recovery tests](https://github.com/dbos-inc/dbos-transact-ts/blob/fd0ab21592c4d8256de31946450e4c398d8fc281/tests/recovery.test.ts) exercise local recovery and dead-letter budgets. MIT. | Persist early signals and distinguish delivery attempts from durable occurrences. |
| [Temporal TS v1.28.0](https://github.com/temporalio/sdk-typescript/blob/6f38a51a0b3cea6eb412bf392644522c1607e49a/packages/workflow/src/workflow.ts) | `scheduleActivityNextHandler` and `timerNextHandler` correlate commands by sequence. [Replay tests](https://github.com/temporalio/sdk-typescript/blob/6f38a51a0b3cea6eb412bf392644522c1607e49a/packages/test/src/test-replay.ts) alter the workflow type and expect a determinism violation. MIT. | Test old histories against new code before accepting replay compatibility. |

## Stage 07 design prerequisites

1. **PARTIAL · Atomic local effects.** `services.api.transaction((transaction, database) => …)` is the internal boundary. `LocalTransactionAPI.participate` admits work. `DatabaseTransaction` is assembled by `packages/aonida/src/database/postgres/index.ts` from the same transactional EntityManager and Kysely executor, including transaction-bound Jobs and Outbox. A future domain-owned checkpoint writer could be bound there. The outer owner must establish the same authorized execution scope, invoke `app.api.execute`, persist the validated result and occurrence conditionally, then commit once. A failed checkpoint must roll back both. Calling a top-level Operation and then saving a checkpoint is too late. Public `AppContext` has no raw executor. Ordinary `app.jobs.enqueue` is independent, whereas hook `jobs.enqueue` participates. External effects need idempotency and reconciliation. Prove commit acknowledgement loss and concurrent duplicate occurrences before claiming safety.
2. **PARTIAL · Continuation ownership.** Reuse Job leases for delivery. A future engine should conditionally advance a process version once per stable run, definition version and step occurrence. Duplicate or stale deliveries should observe already-recorded progress and exit. Give the engine business retry and compensation decisions, and Jobs transport recovery. Persist the next wakeup with progress. Do not rely on a delivery lease to fence a separate process write. Distinguish delayed continuation of an existing run from creating a fresh run on each recurring tick.
3. **UNSUPPORTED · Durable waiting.** A stable subscriber can receive events but cannot recover an already-acknowledged early event by registering a new handler later. Design a durable inbox keyed by event, consumer and correlation scope, with an atomic match in both arrival orders, deduplicated wakeups, expiry, cancellation and retention. Test the race between matching, timeout and restart.
4. **PARTIAL · Authority.** User Jobs reload active membership and grants through `activeUserOperationContext` and require the definition's `authorize` check each attempt. Trusted hooks, groups and schedules can create system work. The worker's internal `OperationContext` is distinct from a trusted App actor. `execution.run({ context }, run)` supplies no ambient `TrustedActor` for `app.api.execute`. A future trusted resolver must bind a bounded principal, recheck current rights and original scope at resume, retry and compensation, and fail closed on revocation. Never persist bearer credentials or use event payload claims as identity.
5. **NOT VERIFIED · Replay and hosting.** Decide version pinning, deterministic time and randomness, stable parallel and nested occurrence IDs, incompatible history handling, typed result retention and compensation safety. Test crash points around commits and acknowledgements. Existing persistent workers and bounded invocations can call the same runner. Batch size alone cannot guarantee a serverless deadline. Hosted cadence, resource budgets and recovery require deployment evidence.

## Qualification record

The [ledger](../feature-completion.md) records Stages 01–03. Earlier packed consumer and bounded StrykerJS 10.1.1 evidence covers selected cases. **NOT VERIFIED** for separate completion of campaigns 04 and 05 at the starting revision. There is no standing Stryker command in this checkout. No new mutation campaign was run. **NOT APPLICABLE** to publication, product deployment, a workflow implementation or a migration change.

| Change | Failure and regression evidence |
| --- | --- |
| `acd467d` | **FAILED** before correction. An authenticated same-name declaration returned a different result. **VERIFIED** registry snapshot and collision rejection in `registry.modules.test.ts` and `app-documents.test.ts`. |
| `e8d43fe` | **FAILED** before correction. A shutdown race attached `retryAt` to a generic provider error. **VERIFIED** terminal classification in `jobs-runtime.test.ts` and cooperative requeue in `application-lifecycle.test.ts`. |
| `d9d4152` | **FAILED** before correction. Three claimed members still appeared queued in the group row. **VERIFIED** mixed concurrent outcomes, cancellation, retry, lease recovery and all-member retention in `jobs.test.ts`. Twenty expired chains refresh in four statements, including the serialization lock. |
| `a5b8a5b` | **FAILED** before correction. An already stored tick counted as a new invocation. **VERIFIED** actual insert count, rollback after insertion, competing scans and overlap in `jobs.test.ts`. |
| `18a038d` | **VERIFIED** authenticated nested rollback, redelivery, missing subscriber isolation, one deduplicated Job and grant revocation in `app-documents.test.ts`. |

Additional disposable process probe on PostgreSQL 18.7 used a Node child running a registered blocking Job. After the handler signalled its execution ID over IPC, the parent sent SIGKILL. A peer immediately claimed zero, then claimed one after the five-second lease expired. The same execution key produced `lease_lost` followed by `succeeded`. This was a local experiment outside the test suite. `transactions.test.ts` covers shared connections and savepoints. `outbox.test.ts` covers rollback, claim competition, ambiguous delivery, exhaustion and recovery. No live external webhook provider was qualified.

**VERIFIED locally** with Node 26.13.1 and Bun 1.4.5. Frozen install and high-severity dependency audit passed. `bun run check:ci` completed all 14 build tasks, type and consumer checks, both dependency graphs, localization, package exports and 392 tests across 70 files with configured coverage gates. The isolated `aonida test:postgres` run passed 101 tests across 26 files. The optional BullMQ suite passed both PostgreSQL and Redis tests. The remaining integration commands passed 69 module tests, five cross-package tests and four upload adapter tests. The aggregate integration script was run as its component commands against the rebuilt workspace. Migration-specific and standalone mutation campaigns were not run. No Docker or persistent development database was used. Hosted checks and the integrated revision are recorded by the pull request and merge history.

## Stage 16 trusted execution

### Example Usage

A reservation calls a warehouse method in the same transaction. The caller declares the warehouse dependency. The warehouse API executes its own registered operation. Both operations check their own access rule, share the verified actor and correlation ID, and use their own transaction-bound document capabilities.

```ts
import { modules } from 'aonida'

// Inside the reservation operation with a registered warehouse contract
await modules.get('warehouse').allocate(itemId)
```

The HTTP host carries the original cancellation signal through transaction admission. Check `ctx.signal` before expensive work. Cancellation is cooperative. Never forward a caller's document capability to another module. Capturing a public method does not transfer a dependency declaration. After the call settles the previous owner resumes. Detached continuations cannot reuse expired bindings.
