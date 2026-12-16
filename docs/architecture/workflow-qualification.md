# Stage 09 · Native Workflows qualification

2026-12-16 · Baseline `e3d9e47` · Engine correction `5d9d085` · [Consumer contract](../aonida/workflows.md)

## Decision and correction

**VERIFIED** for the local cases below. With two uncertain parallel calls, committing the first receipt could execute its subsequent business rejection during validation of the second receipt. The pre-fix PostgreSQL regression failed with `business rejection after receipt`. This stranded a valid operator decision.

During reconciliation only, the planner now stops at each frame's last admitted dispatch. A later command or return marker proves that earlier receipts in the same frame were already consumed. Normal worker replay remains responsible for advancing the business logic. The correction uses existing ordered occurrence paths and preserves invocation checks under the run lock. No schema, queue or API changes.

After restart the fixture rejects malformed output, accepts the valid second receipt and queues continuation. Only then does the business rejection produce `WORKFLOW_FAILED`. The two decisions persist, both effects remain visible and each provider call ran once. See [parallel regression](../../packages/aonida/postgres-test/native-workflows.test.ts) and [planner tests](../../packages/modules/workflows/plan.test.ts).

## Transition and ownership matrix

The run row serializes updates. Worker changes also require the current delivery and lease. The initiating grant continues to bound business work after operator intervention.

| From | Owner and trigger | Result and boundary |
| --- | --- | --- |
| Absent | Authorized start, subscription or scheduled start with system profile | Run and resume Job enter `queued` together. Matching key and input reuse admission. Changed input fails. |
| queued, waiting | Current worker replays the registered definition | Admit actions as `running`, persist a wait with a due Job, requeue a match, or finish `succeeded` with output and no delivery. |
| running | Worker settles the admitted branches | Persist receipts, queue replay or stop. Only transient local and idempotent work can retry automatically within three business attempts per occurrence. |
| Live delivery lost | Jobs redelivery or maintenance | Fence stale writers. Preserve attempts. Missing or exhausted delivery requires recovery. Entered external calls require evidence. |
| Before dispatch or during execution | Worker checks compatibility, authority and limits | Block as `failed` or `compensationFailed`. Restore compatible code or authority before eligible retry. A limit failure is final. |
| Any stop with unresolved calls | Worker or cancellation control | `reconcile` with no delivery. Preserve local failure and each unknown invocation independently. |
| reconcile | Authorized administrator, matching invocation and evidence | Committed records validated output. No effect clears entry. Remain suspended until all decisions, then resume or honor cancellation or prior failure. Identical current decisions deduplicate. Stale and conflicting submissions fail. |
| Cancellable run, including failed | Owner with current access or administrator | Cancel delivery. Resolve uncertainty first, then compensate, mark irreversible effects as cleanup failure, or finish `cancelled`. |
| Business failure or cancellation with prepared cleanup | Worker | `compensating` releases pending receipts in reverse order after branch settlement. Completed releases survive restart. Finish `compensated` or stop as `compensationFailed`. |
| failed, compensationFailed | Authorized retry with current grant and retryable error | Resume `queued` or `compensating`. Reject other retries. A controller cannot substitute a new grant. |
| succeeded, cancelled, compensated | Controls, delayed workers, maintenance | No new business attempts. Maintenance prunes terminal rows without a pending delivery older than 90 days and separately prunes old closed or unmatched signals. Retain active waits, failures and ambiguous runs. |

A selected failure describes its own attempt. Within a delivery, known denial precedes terminal rollback, then other non-retry failures and transient failures. Admission order breaks ties. A terminal local sibling prevents forward retry. Completed timers and waits contribute no business effects.

## Reproduction and fault evidence

Use a frozen install and built workspace. Point `AONIDA_TEST_POSTGRES_ADMIN_URL` at a dedicated disposable loopback cluster. Run `bun run test:migrations` and `bun run test:integration` sequentially. For optional BullMQ use a disposable `AONIDA_JOBS_REDIS_URL`. The [qualification fixtures](../../packages/aonida/postgres-test/workflow-qualification.test.ts) check the following alongside the native regressions.

| Injection | Observed result |
| --- | --- |
| Nested document write, Outbox emit, invalid output or concurrent cancellation | No document or event survived. Cancelled run had no continuation, result or undo input. |
| Five duplicate starts and a thrown acknowledgement after real commit | One run, document, event and completed attempt. Prepared undo matched the saved version and a continuation remained. |
| Newer document before compensation | Release failed across restart and retry. The newer record and original event survived. Joined provisioning separately verified reverse cleanup and retained successful releases. |
| Provider rejection, lost response, invalid result and interrupted worker | Independent receipt table distinguished acceptance. External outcomes stopped without delivery. A repeated idempotency key reused the receipt on attempt two. |
| Three bounded consumers, duplicate delivery, missing Job | One claim per consumer, terminal attempt counts unchanged. Repair retained the original grant. [Process interruption](../../packages/aonida/postgres-test/workflow-interruption.test.ts) also kills a worker before and after commit. |
| Changed revision or version mid-run | Mismatched workers could not continue. Restoring the matching worker executed only the remaining action. |
| Early or repeated signals, competing ownership and two wait generations | A collision failed. Separate resource tokens stayed isolated. No running Job or idle transaction remained at suspension. Delivery racing cancellation left no continuation. |

**VERIFIED** for tested authorization paths. Synthetic identities exercise copied registrations, cross-user inspection and controls, denied reconciliation with no evidence written, human-only actions, machine profiles, nested checks, grant ceilings, expiry, shared roles and transactional revocation during forward and cleanup work. Public snapshots excluded the synthetic input and provider error. Unit predicates simulate missing and inactive principals. Database evidence applies to local commits. Provider calls cannot share IAM commit ordering. Applications own authorization of signal producers and business resources. Tokens alone confer no authority.

## Bounds and compatibility

**VERIFIED** at the tested layer. Planner tests cover 8 versus 9 actions, nested width, 256 commands including returns, labels up to 180 characters, depth 16, delays from 1 to 2,592,000,000 ms and provider deadlines through 60,000 ms. UTF-8 encoding includes delimiters at 65,536 and 2,097,152 bytes. Admission reserves results and undo inputs against 2,000,000 bytes. A seeded PostgreSQL history permits attempt 1,024 and prevents dispatch above it. Aged rows exercise pruning and active wait retention. The 90-day grant is checked at creation and around expiry.

**PARTIAL** · Encoding boundaries do not establish that every history can fill the journal. Tests challenge insertion, removal, order, repeated labels, changed specifications, child identity and frame returns. Source fingerprints cannot detect arbitrary closure changes or fully describe opaque parsers. Pin explicit revisions and retain a compatible worker. Arbitrary JavaScript determinism and exactly-once external execution are **UNSUPPORTED**.

## Local measurements

Run `node packages/aonida/scripts/measure-workflows.ts` from the built workspace on an otherwise idle disposable cluster. One pass on Linux x86-64, Intel i3-10105, 8 logical CPUs, 6.8 GiB memory, Node 26.13.1 and PostgreSQL 18.6 with fsync and synchronous commit enabled. Mutation tests shared CPU. Each serial Operation returned 4,096 random base64 characters. Elapsed time includes enqueue and start. Resume times cover individual limit-one calls including final replay.

| Actions | Resume Jobs | Elapsed ms | p50 / p95 ms | Stored body bytes | Cluster WAL bytes | Sampled peak RSS bytes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 112 | 42 / 42 | 5,000 | 31,568 | 235,905,024 |
| 16 | 17 | 769 | 43 / 53 | 71,360 | 1,417,480 | 237,477,888 |
| 64 | 65 | 3,353 | 48 / 73 | 283,712 | 21,082,592 | 335,257,600 |
| 128 | 129 | 8,188 | 59 / 110 | 566,960 | 80,924,872 | 432,922,624 |

Doubling from 64 to 128 roughly doubled final body size and nearly quadrupled WAL. WAL includes Jobs and other cluster activity. RSS samples share a process and can miss peaks. Keep receipts small. This sample sets no performance threshold.

An installed CLI worker blocked on the run row as observed through PostgreSQL blocking PIDs. After a deliberate 102 ms hold, success was observed 69 ms after release with one attempt. SIGTERM exited zero and removed the single worker heartbeat. **NOT VERIFIED** · hosted execution, arbitrary provider partitions, exhaustive interleavings and sustained contention.

## Mutation evidence

StrykerJS 10.1.1 in a disposable copy with Vite+, one command worker, coverage analysis off, 15 s timeout and `node_modules/.bin/vp test --exclude '**/.stryker-tmp/**' workflows`. Copy the workflows directory and its auth dependencies from packages/modules with built workspace dependencies available. Use these exact Stryker mutate ranges relative to packages/modules.

| Scope | Killed / generated |
| --- | ---: |
| workflows/execution.ts, 58-80 | 67 / 67 |
| workflows/journal.ts, 8-13 and 61-104 | 178 / 178 |
| workflows/plan.ts, 23-27, 32-65 and 147-149 | 83 / 83 |

The initial 413 s campaign killed 304/307. Surviving changes mutated command order in place, erased the invalid-label diagnostic or bypassed reserved label validation. Commit `7484a60` strengthened those assertions. The expanded run on corrected sources took 522 s and killed 328/328 with no timeouts or errors. Report sources matched the checkout and all kills recorded failing tests. This score covers selected deterministic predicates only. PostgreSQL transactions, provider behavior and process death have separate runtime evidence.

## Migration, distribution and developer experience

**VERIFIED** · All 14 migration tests and all 14 build tasks passed. On a database created by the Stage 07 build at `834d695`, seed an existing Job and Outbox row, then open with the current production build. Startup refused pending history without installing it. Explicit migration installed only `native:workflows` (`Native0001_workflows`). Repetition did nothing. Job and Outbox rows and table OIDs remained unchanged. An ordinary application opened without workflow declarations. Renaming the signal occurrence column caused readiness and migration to reject drift.

A frozen disposable build was packed with Bun and installed outside the workspace. Installed files matched the tarball apart from installer metadata. The guide matched the checkout. Its example and the workflow consumer contracts compiled under strict TypeScript. Runtime imports resolved defineWorkflow, defineStep and WorkflowRetry. The browser entry exposed none of those APIs or createApp. Gitleaks reported no leaks in the extracted package. The archive included a compiled CLI argument test with synthetic invalid arguments. No workflow test fixture or measurement script shipped.

The external Orders fixture passed shipment, denied access, rollback, duplicate rejection, durable delivery, timelines, mentions, revocation, disposal and server readiness. The installed worker used PostgreSQL without Redis. Source integration scenarios separately exercise draft import, conditional product publication, fulfillment and cleanup, returns with durable waiting and joined parallel provisioning. The guide now explains how to submit receipts before resuming business logic and why small return values matter. These are engineering checks of declarations, inference and recovery instructions. No editor usability study or registry publication was performed.

## Evidence boundaries

The change review compared replay paths, persisted decisions, permission checks and the public contract against the regression cases. Automated checks and same-session technical review confer no independent human or external security approval. See the [completion ledger](../feature-completion.md) for delivery evidence.
