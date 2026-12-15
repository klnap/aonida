# Native Workflows · ADR 07.2

**Stage 07 design record.** Consult the [implemented Stage 08 contract](../aonida/workflows.md) for current behavior. [Engine selection and primary sources](workflow-research.md) · [Failure experiments](workflow-experiments.md) · [Existing execution boundaries](unified-execution.md)

A workflow is a versioned TypeScript function that can be run again from the beginning. Its durable commands return recorded results or perform one newly admitted action. PostgreSQL owns history. A Job delivers a bounded turn. An Operation owns each local business action. Keep ordinary CRUD, independent subscribers, fixed Chains and independent Batches on their existing paths. Applications without workflows need no worker for this feature, provider, configuration or registration.

## Proposed consumer contract

[Declarations](../../packages/aonida/postgres-test/workflows/contracts.ts) and [compiled examples and counterexamples](../../packages/aonida/postgres-test/workflows/consumer.type-test.ts) live outside package exports. This example combines an idempotent fetch Step with a registered draft Operation.

```ts
const importArticle = defineWorkflow({
  name: 'articles.import', version: 1, input: source, access,
  async run({ input, step }) {
    const article = await step.run('fetch', fetchArticle, input)
    return step.run('draft', createDraft, article)
  },
})
const id = await app.workflows.start('articles.import', { url }, { actor })
const state = await app.workflows.wait(id, { actor, timeoutMs: 500 })
if (state.status === 'succeeded') console.log(state.output.id)
```

- Contribute `workflows: [importArticle]` in a module. Extend the existing strict module parser and App inference together. Collect literal names in resolved dependency order per App. Reject missing dependencies, duplicate active names, reserved keys and impostor objects. One active version per name for new starts. Keep old versions available separately for recovery. The type experiment uses a structural intersection and the resolver experiment removes the proposed key before native parsing.
- `defineWorkflow` requires a positive integer version and existing access rules. Parse input before admission. Infer return type from `run` or constrain it via optional `output`. Validate output before terminal success. A final parser failure cannot undo previously committed steps. Require lossless bounded JSON at every persistence boundary even without a parser. Reject cycles, undefined, dates without codecs and nonfinite numbers. Require deterministic, versioned parsers and store normalized values.
- `step.run(key, action, input)` accepts existing Operations directly. `defineStep` is optional for reusable idempotent or external work with input and output parsers, stable key and cooperative signal. Optional fourth argument `{ compensate, prepare }` derives the undo Operation input from result and original input. Initially support this only for checkpointed local writes. Narrow the overload before shipping because the type experiment also accepts Step compensation.
- `step.parallel(key, branches)` gives each callback a scoped step handle and returns an ordered tuple. `step.workflow(key, definition, input)` returns the typed child result in a nested scope. Require a registered child and its own access check. Start with joined children sharing the parent history and cancellation domain. Detached children are outside scope.
- `step.waitForEvent(key, event, { field, equals, timeoutMs })` returns `{ kind: 'event', payload }` or `{ kind: 'timeout' }`. Restrict durable correlation to approved scalar fields and durable registered events at runtime. `step.sleep(key, ms)` returns void on resumption. Bound all durations.
- `start(name | definition, input, { actor, idempotencyKey? })` returns a typed run ID after durable admission. `get(id, { actor })` returns an authorized snapshot or null for hidden or missing records. Branded IDs aid inference only. Validate stored definition and scope on lookup. Design transport-safe lookup for unbranded IDs before exposing any remote API.
- `wait(id, { actor, timeoutMs, signal? })` observes until terminal, intervention, abort or caller budget. Return latest snapshot on observer timeout, throw on observer abort, leave execution unchanged. No unbounded requests. `cancel` and `retry` take ID and actor and return the resulting snapshot. Serialize control requests against the current revision. Repeated cancellation is harmless. Reject unsafe retry, conflicting starts and stale controls explicitly.
- Admission, authorization and infrastructure errors use existing mapped application errors. An unknown start acknowledgement must be resolved by the original idempotency key before resubmission. Execution failures are stored outcomes. Only success exposes output. `failed` and `compensationFailed` carry a safe code, retryability and the last action's known outcome (`committed` or `rolledBack`). `reconcile` carries `unknown` and forbids retry. Before release distinguish actions never entered and compatibility blocks from rollback in the snapshot contract.

## Persistence and ownership

Proposed logical records, with private domain-owned persistence. No schema changes in Stage 07.

| Record | Identity, contents and constraints |
| --- | --- |
| Run | UUID, application and tenant scope, name, pinned version and manifest digest, normalized input and digest, typed output or error, grant reference, status, revision, cancellation intent, timestamps and deadline. Unique scoped initiator + name + non-null start key. Same key and request returns existing ID after authorization, different input or explicit version conflicts. |
| Command | Unique run + structured path + occurrence label, also unique run + frame + ordinal. Kind, action revision, normalized arguments, dependency edges, status, output, compensation descriptor and progress. Include child, join, branch end and workflow return records. |
| Attempt | Command + direction + monotone number. Record admission before dispatch, delivery ID and attempt, start, deadline, provider key, classification and settlement. Append facts without erasing prior attempts. One successful receipt per occurrence and direction. |
| Wait and inbox | Unique wait occurrence and generation with due time and winner. Unique scoped subscriber + event ID, event revision, correlation token, validated projection, arrival and consumption. Index open match keys and due waits. |
| Delivery | Existing Jobs row and idempotency key per run, frame, generation and purpose. Run or frame stores expected generation and pending Job reference. Index runnable and blocked records for reconciliation. Never use Job retention as the execution journal. |

Use tenant-scoped canonical encoding with explicit type and length boundaries. Reject oversized input, output, undo data, history, depth and fan-out before effects. Bound work per turn and schedule continuation before yielding. Cap total attempts and wall time. Keep audit metadata separate from encrypted sensitive projections, redact errors and diagnostics, restrict inspection, and retain active histories and required undo data. Purge terminal payloads by policy after recovery and dispute windows. Retain minimal deduplication tombstones through the longest producer retry window. Select numeric quotas, encryption key lifecycle and retention periods during implementation.

```text
authorized start + first Job → queued → running → succeeded
running → bounded yield or scheduled safe retry → queued
running → waiting → event / timeout / timer → queued
running → failed → approved safe retry → queued
running → reconcile → verified resolution or manual stop
running → compensating → compensated
compensating → compensationFailed → approved resume → compensating
cancel intent → stop admission → settle in-flight → cancelled / compensating / reconcile
```

Successful, compensated and cancelled runs are sealed. A failed run is stopped until authorized retry or explicit closure. Compensation failure can resume only pending undo. Reconciliation requires audited evidence of success or no effect, or a terminal manual disposition. Preserve the original cause and cancellation request through cleanup. A terminal result never changes on duplicate delivery.

### A local turn

1. Jobs owns claims, renewal, expiry, attempt settlement and delivery backoff. Load the expected generation and pinned history. A stale delivery exits without progress. Re-authorize, replay the prefix and reserve the next occurrence. Create the attempt once. On redelivery inspect its outcome before allocating another.
2. Enter the private trusted scope and `services.api.transaction`. Bind the execution context, transaction, lifetime and Outbox exactly as the host does. Call registered `app.api.execute`. Keep validation, hooks, nested authorization, rollback-only checks and settling admitted work. Never call the Operation handler directly.
3. Before commit validate and encode the result and prepared undo input. Check current grant, run revision, frame generation and cancellation. Lock and verify the live Job ID, owner, attempt and unexpired lease with database time. Serialize the final writes in a consistent lock order across controls and workers. A failed predicate aborts the entire write. Keep final locks brief and avoid waiting for a worker while holding them.
4. Insert the unique receipt, update progress, record any domain Outbox work and enqueue necessary continuation through transaction-bound ports. Add a private workflow store beside Jobs in the [PostgreSQL transaction factory](../../packages/aonida/src/database/postgres/index.ts), using the same transactional executor. No raw public handle, second pool, post-commit checkpoint or production trigger.
5. Commit before acknowledging delivery. After-commit callbacks cannot reverse this result. On ambiguous commit read the authoritative primary by occurrence after excluding an outstanding writer via the same lock. Return a committed receipt, retry a proven rollback under policy, or pause if unresolved. Never infer rollback from a network error.

A registered Operation qualifies only when all relevant effects, including hooks and nested actions, participate in this transaction. Require an audited local classification at registration or deployment. Refuse unclassified effects by default. Calls outside this database, irreversible callbacks and independently committed writes require explicit external treatment. The experiment assumes known local Operations. Enforcing this classification is a release gate.

### Failure ownership

| Mode | Admission and recovery |
| --- | --- |
| Transactional | A proven rollback plus a classified transient error permits bounded backoff. Duplicate receipt returns the winner. Invalid data, access denial, incompatible code and unexpected exceptions stop automatic business retries. |
| Idempotent | Persist intent before dispatch. Reuse an occurrence-scoped provider key and exact input across attempts. Require provider deduplication for the entire retry horizon or a reliable lookup. Retry only classified failures within that contract. |
| External | Persist entry before dispatch. A crash, timeout, invalid response or cancellation after entry may mean success. Freeze in reconciliation until evidence establishes the outcome. A local lease cannot fence a remote provider. |

Jobs retries transport failures only. The workflow records a business retry decision and next eligible time, schedules one new generation and settles the old delivery. Recover exhausted delivery through an authorized repair Job checking the pending generation. No second lease loop. Deadlines signal abort, prohibit further admission and fence late writes. Graceful shutdown drains admitted work within budget. Check unknown remote effects before compensating. Never promise exactly-once external execution.

## Replay, concurrency and compensation

Use ordinary branches and loops over immutable inputs and recorded results. Label repeated occurrences with immutable item IDs and disambiguate duplicates explicitly. Use tuple paths, reserve internal labels, pin branch order and reject collisions. Each frame compares command kind, key, position, version, input and dependencies before new work. Replay completed outputs without redoing effects. Compare frame ends to catch deleted suffixes. Record decisions requiring clocks, random values, environment or I/O as commands. Forbid untracked promises, ambient I/O, mutable globals and native races in workflow bodies. Static checks help but cannot prove determinism.

Pin a build manifest covering workflow code, Operations, Steps, codecs, hooks and child versions. Route in-flight runs to compatible builds. Keep previous executors until drain. Block mismatches for intervention before executing new code. Test old histories on deployment, including interrupted prefixes. Require explicit migration with preserved history and audit for incompatible changes. Never silently restart on latest. Path comparison cannot detect all semantic changes, especially beyond the recorded prefix.

Persist fork membership before dispatch. Give independent branches separate frame revisions, deterministic input order and bounded concurrency. Serialize join settlement once. On failure stop new admissions, settle or reconcile siblings, then unwind successful effects across joined child scopes in reverse dependency order. Break independent ties deterministically. Release a reservation by persisted ID and expected revision through a freshly authorized Operation. Persist each undo receipt atomically with its effect. Retry only a safe unfinished undo. Concurrent changes, missing authority or irreversible effects require intervention and a visible partial outcome. Never mark the run compensated when mandatory effects remain.

## Durable correlation and starts

```text
domain commit → Outbox → stable subscriber → scoped inbox ─┐
run → arm wait + delayed Job → release worker ─────────────┼→ one winner + continuation
timer Job / cancel request ────────────────────────────────┘
```

Use a unique business correlation token per intended generation, authenticated producer scope and event schema version. Allow early events only inside a bounded correlation window. Serialize arrival and arming on the same unique key, including when neither row exists. Consume one eligible inbox entry once or persist the wait with its delayed Job. Matching, timeout and cancellation conditionally change the open state. First committed eligible transition wins, including late delivery after the due time if timeout has yet to win. Check due time on timer admission. Duplicate and losing deliveries are harmless. Commit the winner, recorded payload or timeout and next Job together before subscriber acknowledgement. Cancel or ignore obsolete timers. Retain deduplication through redelivery. Broadcast and reused correlation tokens need a separate policy.

End the turn immediately on suspension. Prevent a user catch or finally block from scheduling work or returning success after suspension by invalidating the frame and checking it at settlement. Resume by replay with a fresh worker. No retained promise, transaction, process or HTTP session is required between turns. Use bounded `processJobs` and `processOutbox` calls or persistent workers. A recurring schedule creates a start Job per occurrence. A durable subscriber can request a start keyed by subscriber and event ID. Both use the same authorized admission path. A delayed wake resumes an existing run. Preserve Scheduler recurrence and overlap semantics.

## Trust and extensions

Separate initiating principal, bounded grant, current caller and transport worker. Authenticate start and persist a revocable grant reference, initiator ID, purpose, scope ceiling and expiry. Never store cookies, bearer tokens or serialized trusted Actors. Re-resolve active IAM and intersect current permissions with original action, tenant, model, field, locale and row constraints on every turn, retry, child and undo. Fail closed on missing identities, revocation or expiry. Recheck before local commit with a consistent revocation boundary. Session-independent continuation requires an explicitly authorized durable grant. Otherwise stop on session loss. System starts require named, allowlisted service scopes. Event contents and worker identity confer no permissions.

Authorize inspection, waiting, cancellation, retry and reconciliation independently against current ownership and visibility. Recheck on return from observation. Cancellation cannot authorize undo. If policy requires cleanup after revocation, require separately approved least-privilege authority and record who authorized it. Stage 07 demonstrates only a permission intersection. Grant issuance, revocation races and cleanup policy remain open.

Operation Hooks remain local lifecycle extensions. Event subscribers are independent reactions. For a required product compliance check before publication, call a typed registered Operation explicitly and pin its module revision. A failing check then participates in the process. Defer a general Workflow Hook API until multiple consumers require it. Never permit runtime graph mutation or third-party journal writes.

## Stage 08 implementation order

1. Specify the codec, error taxonomy, effect classification, access and grant lifecycle, module parser and version resolver. Re-run consumer tests against actual exports. Keep registration opt-in.
2. Implement private transaction ports, schema, uniqueness and fenced transitions. Replace trigger instrumentation with adapter tests. Repeat kill, concurrency and stale-owner tests, adding lost wire acknowledgement and cancellation during commit.
3. Deliver one local Operation per bounded turn through Jobs. Qualify redelivery, exhausted delivery repair, mixed deployments, history mismatch, revocation races and shutdown before enabling external effects.
4. Add explicit remote modes, reconciliation and deadlines. Implement transactional inbox, wait arming, timers and starts. Kill between each transition and acknowledgement. Prove suspended frames stay closed under caught exceptions.
5. Implement joined children, bounded fork and join, cancellation and resumable compensation. Test competing drivers and partial cleanup across restarts. Add retention, diagnostics and resource limits. Keep distribution and hosted qualification separate from prototype evidence.
