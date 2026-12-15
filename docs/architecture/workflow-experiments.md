# Stage 07 experiment record

[Architecture and Stage 08 gates](workflows.md) · [Test sources](../../packages/aonida/postgres-test/workflows) · [Completion ledger](../feature-completion.md)

Run from the root using the repository toolchain, Node 26 and an isolated PostgreSQL 18 cluster. Set `AONIDA_TEST_POSTGRES_ADMIN_URL` to the loopback disposable cluster's admin URL first. Never use a development database. The existing `withDatabase` helper creates and drops randomized databases. The child process additionally checks the database name. No Docker or Redis is needed.

```sh
: "${AONIDA_TEST_POSTGRES_ADMIN_URL:?set disposable loopback admin URL}"
bun install --frozen-lockfile --ignore-scripts
bun run check:dependencies
bun run check:ci
node_modules/.bin/tsc -p packages/aonida/postgres-test/workflows
node_modules/.bin/vp test --maxWorkers=1 packages/aonida/postgres-test/workflows
bun run --filter aonida test:postgres
```

The offline gate builds the private host used by these experiments. Focused compilation and database tests are separate from that gate. The experiment code is outside distribution inputs. Test-only SQL, triggers and business models are confined to disposable databases.

## Results on PostgreSQL 18.7

**VERIFIED — contracts and composition.** `consumer.type-test.ts` compiles positive registered starts, child results, typed tuples, undo preparation, event fields and narrowed snapshots. Ten expected errors reject unsafe calls or reads. `composition.test.ts` reuses native module resolution, checks dependency ordering, missing prerequisites, conflicting active names, instance isolation and an ordinary module without workflows. The proposed App methods are declarations only.

**VERIFIED — shared commit.** `atomic.test.ts` uses a real signed-in actor, nested `stock.reserve → stock.insert → documents.create` and a transaction-bound Job. A disposable trigger projects the validated output and prepared release input into a unique receipt and strips them from the wakeup. A document trigger records the [top-level transaction ID](https://www.postgresql.org/docs/18/functions-info.html). It matched the receipt, whose row transaction matched the Job. Comparing all row `xmin` values directly would give a false negative because document savepoints can use [subtransactions](https://www.postgresql.org/docs/18/subxacts.html).

| Injection | Observed business rows / receipts / wakeups |
| --- | --- |
| Invalid registered output and explicit pre-commit throw | 0 / 0 / 0 |
| Node worker killed with SIGKILL after writes before commit | 0 / 0 / 0 |
| New worker killed after commit | 1 / 1 / 1 with matching release input |
| Caller discards committed return and looks up receipt | 2 / 2 / 2 cumulative, recovered the recorded output |
| Two competing writers for one new key | 3 / 3 / 3 cumulative, one winner |
| Separate transaction control | 4 / 3 / 3 cumulative, one orphan |

A second test expired a claimed Job, reclaimed it under a new owner and attempt, and rejected the old writer at the locked checkpoint. Only the replacement committed. **FAILED by design** — separate checkpointing cannot meet atomicity. **PARTIAL** — acknowledgement loss was injected after the actual commit in caller code. The receipt bridge demonstrates transaction feasibility only. A typed workflow persistence port and a broken connection during COMMIT remain untested.

**VERIFIED — replay and business scenarios.** `replay.test.ts` exercises three paths.

1. An article draft and two SKU-keyed product drafts, one transformed and published, survived replay through a fresh App without new rows. Changed start input, definition version, dependency marker, action and truncated history were rejected. Invalid Step output stopped execution. A rejected final workflow output left an earlier committed action intact.
2. An order reserves stock and invokes nested tenant provisioning with concurrent storage and seat reservations. Replayed success returned the same IDs. A failure after a branch effect joined both branches before release. A database constraint interrupted undo after two releases. Resuming released tenant then stock, and another attempt left exactly four undo receipts. A concurrent version change prevented stale release.
3. A synthetic ambiguous provider call stopped on replay. The explicitly idempotent variant reused its key and replayed the recorded result without a third provider invocation for that variant.

**PARTIAL** — one replay driver per run, four branches per fork, manual dependency marker, local compensation selected explicitly and reverse admission order for this structured graph. No arbitrary graph recovery, provider qualification, automatic code compatibility detection or sandbox.

**VERIFIED — return processing.** `waiting.test.ts` persists an early event, interrupts its subscriber and redelivers through the Outbox without changing the winner. After App closure another App processes a pending return, resumes through a Job, sleeps durably and completes through a subsequent Job. Cancellation and timeout reject later arrivals. Two database clients compete to settle one open wait with exactly one winner. A durable subscription and a recurring schedule each create a start record through native Jobs.

**PARTIAL** — the wait fixture uses one correlation field, a single scripted return and separate start receipts. Eligibility timestamps were advanced in SQL. It does not execute a general child on start or atomically pair every inbox transition with its wakeup. Wait handling and replay are separate experiments. Production must close that crash window.

**VERIFIED — current Operation authorization.** `authority.test.ts` denies a cloned actor, hides another user's record and denies direct system Job access to a protected Operation. A private resolver intersects an original ceiling with current IAM. A newly granted nested permission remained unavailable. Session revocation stopped inspection. The explicitly separated test grant allowed one restricted resume. Revocation then denied retry, undo and event intents. Inactive, missing and cancelled cases failed closed.

**PARTIAL** — the test constructs a restricted delegated actor inside a trusted host fixture. No production credential or durable grant is issued. Missing identity uses an absent ID. This does not qualify every IAM dimension or a concurrent deletion.

**NOT VERIFIED** — hosted execution, failover, retention and load limits, production grant management, mixed-version deployments, concurrent replay drivers, actual external providers and upstream suites. **UNSUPPORTED** — arbitrary JavaScript determinism, automatic reversal of irreversible effects, exactly-once remote effects and distributed atomic commits. **NOT APPLICABLE** — production migrations, publication and deployment in this stage.
