# Stage 08 · Native Workflows implementation

[Public contract and operational limits](../aonida/workflows.md) · [Stage 07 decisions](workflows.md) · [Execution foundation](unified-execution.md)

## Ownership

```text
user start / durable subscriber / scheduled Job
  → validate definition, input and authority
  → commit unique run + first resume Job
  → claim delivery → lock run and verify Job attempt → replay recorded prefix
      → admit bounded set of independent actions or suspend on signal / timer
      → local Operation → fenced checkpoint + prepared undo + domain writes
      → provider Step → separate receipt or unresolved outcome
      → last settlement queues next delivery in the same transaction
  → replay → validated success / failure / compensation / reconciliation
```

[Composition](../../packages/aonida/src/models/registry.ts) resolves one active definition per name. [Planning](../../packages/modules/workflows/plan.ts) uses paths, positions, call signatures and end markers to detect incompatible histories. Joined children share a grant and a journal. Only structured branches can run concurrently. Independent subscribers cannot modify the plan. There is no workflow graph extension API.

[Native0001_workflows](../../packages/modules/workflows/postgres/schema.ts) installs two tables. A bounded JSONB aggregate keeps the history, grant, checkpoints, prepared releases, attempt records and resolution evidence under one run lock. Indexed columns support request deduplication, delivery recovery and retention. The second table stores signal arrivals and wait ownership across transactions. This choice trades row rewrite cost for atomic state transitions. Large or indefinitely growing processes exceed this design.

[Execution](../../packages/modules/workflows/execution.ts) uses the App transaction and registered Operation boundary. It rechecks current authority and locks the active Job attempt before checkpointing. The worker's system delivery identity grants no business permissions. A superseded or cancelled writer cannot commit the receipt or its local effects. Independent provider calls have no such transaction. [Settlement](../../packages/modules/workflows/runner.ts) tracks the delivery attempt separately from each business invocation. The last branch observes durable sibling failures. A failed undo stops at the current occurrence. Retry resumes outstanding releases, with prepared requests validated again at the Operation boundary.

[Runtime](../../packages/modules/workflows/runtime.ts) registers subscriptions and Jobs per App. A matching arrival replaces the delayed Job in the inbox transaction. A timeout and delivery compete for the same signal row. A closed token cannot accept duplicates. Terminal or missing delivery with outstanding work surfaces during Jobs maintenance. Expired authority and incompatible builds require intervention. Restoring a compatible definition does not restore expired authority.

### Failure evidence

Each failed action records its classification on its append-only attempt. Under the run lock, settlement selects one error from the same Job and delivery attempt, using admission order to break ties. A local denial outranks a terminal local rollback, then a non-retryable provider failure, then a transient failure. A terminal local sibling vetoes forward retry even when denial wins. A denial alone can allow explicit retry under current authority. Only the transient class can schedule automatic business retry.

The selected error references the one-based attempt position. There is no separate recovery cause. Pending provider entries independently require reconciliation before a stopped group can proceed. After the last decision, cancellation takes precedence, then the selected terminal local failure. Cleanup retains the forward history and reports its own failure. A successful release remains complete on retry.

Settlement checks for a committed receipt under lock before recording a local rollback or provider uncertainty. Failure preserves the selected attempt's outcome independently of earlier commands. An exhausted delivery without entry has no new business outcome. A superseded transactional writer cannot commit. Only confirmed forward action receipts count toward committed effects and only released undo records count toward compensation. A wait, timer or frame never establishes a business commit. This changes new settlements. Historical terminal errors are retained as recorded, so verify pre-upgrade summaries against the journal before recovery.

### Local revocation ordering

Stage 07 requires a consistent revocation boundary at local commit. The final forward or undo check runs on the Operation transaction after the run and delivery locks. It takes PostgreSQL shared row locks on the identity, account and any administrator grant, then the direct assignments, contributing team memberships and team assignments, and their role definitions. The assignment queries lock their own source rows before combining results. The permission intersection and original grant ceiling still apply. Read-only inspection and planning do not acquire these locks.

An earlier committed removal or permission update is reflected by the locking read at read committed isolation. A later conflicting write waits until the checkpoint transaction ends. Grants added after the read cannot broaden the decision already made. Existing rows suffice without a migration or a global lock. Readers share locks, including on common roles. Changes to a shared role can wait for all affected checkpoints. Keep this final section short. IAM writers never need the workflow run lock. Application code that introduces other lock orders can still deadlock and PostgreSQL can abort a transaction. These guarantees exclude provider calls.

### Invocation evidence

The command key is stable across retries. The one-based position in the append-only run attempt list identifies a specific invocation. Inspection exposes both values. Under the run lock, both resolution paths compare the latest invocation for that key and record a digest of the actor, outcome, evidence and submitted output. Duplicate requests return the current snapshot without another write. Conflicts and superseded invocations fail closed. Existing evidence remains intact. Legacy resolutions have no request digest and cannot be replayed as verified duplicates. Upgrade all control processes together so older writers cannot accept key-only decisions.

## Reproduction

Use the repository's isolated PostgreSQL harness with `AONIDA_TEST_POSTGRES_ADMIN_URL` set to a disposable local cluster. Run the workspace build before tests that import the distribution. Do not rebuild dist during those tests.

| Gate | Evidence |
| --- | --- |
| `bun run check:dependencies` and `bun run check:ci` | Tooling, types including [consumer contracts](../../packages/aonida/consumer-test/workflows.type-test.ts), architecture, translations, exports, offline tests and coverage |
| `bun run test:migrations` and `bun run --filter aonida test:postgres` | Migration replay, native owners, installed worker interruption, atomic rollback, competing claims, waits, recovery and IAM |
| [Public consumer scenarios](../../packages/aonida/postgres-test/native-workflows.test.ts) | Article draft and catalog publication, order reservation and release, returns and nested parallel provisioning. Domain conflicts in the reservation fixture are injected. Document writes use PostgreSQL. |
| [Worker interruption](../../packages/aonida/postgres-test/workflow-interruption.test.ts) | Kill before and after commit, expire the abandoned lease, recover in another process. Assert zero then one Outbox effect and a single recorded result. |
| StrykerJS 10.1.1 | Copy `journal.ts` and `journal.test.ts` into an isolated folder with workspace Vite+ and Zod available. Mutate the return line of `mayRetry` only. Use command runner `vp test journal.test.ts`, coverage analysis off, concurrency one. |
| Distribution | Pack the built framework, extract and compare installed files, compile the consumer type fixture against the archive and run `bun packages/aonida/scripts/verify-orders.ts <installed-orders-directory>`. |

## Limits of the evidence

Process kills exercise real PostgreSQL transactions. They do not prove behavior under arbitrary network partitions, sustained load or hosted serverless time limits. Wall-clock deadlines require cooperative application code. Function source and schema descriptions cannot identify all closure or dependency changes. Provider deduplication, tenant-safe correlation and version checks in compensation depend on domain contracts. No automatic history migration, unbounded replay, exactly-once external effects or replacement grant is provided.
