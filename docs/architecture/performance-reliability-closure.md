# Stage 12.1 · Performance and reliability closure

Local verification on PostgreSQL 18, starting from Stage 12 `a1e7f31`. Keep the [original measurements](comparative-performance.md), [samples](../../benchmarks/cms/evidence/samples.jsonl) and [reproduction procedure](../../benchmarks/cms/README.md) as the historical comparison. No competitor runs were repeated.

## 1. Public read bursts · RESOLVED

Eight active requests used to reject every additional simultaneous query. The [admission change](../../packages/modules/content/public/index.ts) permits one wave of up to eight waiting queries for at most 50 ms within the original request deadline. Slots pass directly to waiters. A continuously full pool cannot refill that wave. Cancellation, timeout and thrown reads release resources. Draft grants are checked again after admission. Redirect and Media lookup overload remains immediate.

| Local probe | Before | After |
| --- | ---: | ---: |
| 20 synchronized groups of 10 | 160/200 OK | 200/200 OK |
| 20 synchronized groups of 16 | 160/320 OK | 320/320 OK |
| 20 synchronized groups of 25 | 160/500 OK | 320/500 OK |
| Scheduled 500/s, two 3 s trials | 70/3,000 HTTP 503 in Stage 12 | 3/3,000 HTTP 503 |
| Scheduled 100/s after pressure | 600/600 OK | 600/600 OK |

Reproduce on the prepared 1k app with the arrivals block in the benchmark guide. For synchronized groups use the same product ID query against the HTTP handler, await all responses before each next group and validate the first product slug. Follow-up 500/s successful-read p95 was 9.6 and 11.6 ms. At 1,000/s only 3,857/6,000 succeeded. A separate unmodified control lost 270/1,500 at 500/s. Scheduling and machine load varied. These are short observations, not a capacity guarantee. During the restart drill ten requests returned 500 and all 15 recovery reads succeeded. Exercise deterministic expiry, cancellation and overload with [admission tests](../../packages/modules/content/public/admission.test.ts).

## 2. Migration ownership · RESOLVED

PostgreSQL inferred the catalog union's identity column from a schema name. Qualified names truncated at 63 bytes could hide a column rename and produce ties whose order changed with the query plan. Both regressions failed before the fix. Starting with text and ordering the complete tuple using C collation preserves the distinction. The guarded transaction still rejects external changes and cross-owner dependencies. The rename test checks both the original column and zero applied history. This guard covers the catalog structures it inspects. Only run trusted, reviewed migrations.

The interrupted run had an extra generated `Migration20261216142105_reference_storage.ts` in the disposable Playground directory. The recovery test's December 13 follow-up correctly remained incompatible behind that December 16 entry. Separately, the native adoption fixture withheld the managed Media migration while loading SQL that needed its tables. Both failures reproduced with the extra file and disappeared without it. Historical fixtures now copy only through their transition baseline and pass even with the extra file present. No recovery rule, assertion or applied migration changed.

The original two focused checks and three registered-owner checks passed. The neighboring run failed on missing Media and stopped before the parallel command. A separate rerun during a build lost the package exports temporarily. Keep rebuilds and test readers in separate directories. On stable builds the neighboring and parallel owner selections passed, as did all 17 migration cases. Reproduce after a frozen build with the disposable loopback test admin URL set.

```sh
bun run test:migrations
bun vp test --maxWorkers=2 --testTimeout=60000 --sequence.shuffle.files --sequence.seed=73 tests/migrations packages/aonida/postgres-test/{reference-concurrency,transactions,native-owners,ownership,registered-owners}.test.ts
```

## 3. Playground storage · VERIFIED BY DESIGN

The 111 statements reflect an explicit model storage transfer omitted from the frozen history. Installing native Media alone cannot reconcile existing model data. Follow the [operational procedure](../aonida/migrations.md#playground-rehearsal). On empty and populated fixtures the same generated migration added one history row, the next migrate applied none, the second diff was empty and generation returned no file. Missing category and managed asset records each aborted the transaction. Checks cover source and target identities, position, localized usage and caption, revision snapshot and search propagation. The reference-pair suite also exercises distinct published and working targets and retained disabled-owner usages.

The original manifest intentionally continues to report 111 changes. No cutover is registered for automatic application. Each installation still needs a reviewed migration, backup, reconciliation and authorization. Synthetic data cannot establish site-specific safety.

## 4. Contended writes · VERIFIED BY DESIGN

Stage 12 rejected 498 of 600 same-document writes. An exclusive transaction lock protects the source read, write and reference diff before version validation. This includes unrelated field edits. Removing the lock would leave unversioned documents exposed to stale updates. Shared target locks let different sources reference one target while preventing concurrent deletion. After commit a retained target is protected by a relationship conflict. A localized publication during editing was busy, then stale, then succeeded with the reviewed version. See [consumer recovery](../aonida/application.md#concurrent-edits-and-recovery).

Two additional defects were **RESOLVED** during this investigation.

- Two ORM instances shared the default ambient transaction name. In a nested two-database test the second connection saw both markers in the first transaction. Each runtime, migrator and planner now has its own context name. The first rollback leaves its database empty and the second commit intact. Same-instance savepoints remain covered by [transaction tests](../../packages/aonida/postgres-test/transactions.test.ts).
- With an upload model installed, ordinary edits took an exclusive Media index lock before the source lock. An independent edit waited on that key until the 60 s test timeout. Non-upload updates and autosaves now share that lock. Two sources committed two links and two Media usages while a competing title change was rejected. Reload and explicit resubmission succeeded. Maintenance could acquire its exclusive lock only after commit. Moving the shared lock to a different key in a disposable copy failed that check. Deletion, index maintenance, publication and asset changes retain exclusive Media serialization. Mixed operations can still wait or encounter a database deadlock. No automatic replay was added.

## Deferred performance backlog

**DEFERRED WITH JUSTIFICATION** · Collect representative application data and Dashboard interaction traces before changing execution or storage. Preserve query equivalence, authorization, exact result semantics and resource ceilings in every comparison.

| Area | Next measurement |
| --- | --- |
| SQL amplification, IAM and Operations Engine | Count statements and time grant resolution, hooks, transaction work and audit records per real operation. |
| Public query planning and exact counts | Separate planning from execution and compare filtered count plans at realistic selectivity. |
| Sorting, deep pagination and relationship expansion | Record index use, rows visited, fan-out and hydration by page depth and projection. |
| Startup, idle memory, optional modules and dependency footprint | Compare cold initialization, retained memory after disposal, loaded modules and packed dependency sizes. |
| PostgreSQL pool efficiency | Measure acquisition waits, occupancy, timeouts and recovery with mixed reads, writes and workers. |
| Dashboard and representative applications | Trace editor load, save, publish, navigation and Media browsing including browser work and end-to-end tail latency. |

The [Stage 10 release obligations](security-assurance.md#supply-chain-and-outstanding-obligations) and [Stage 11 qualification limits](reliability-resilience.md) remain. No production capacity, hosted failover, live backup consistency, long-term memory or independent security approval follows from these checks. Feature freeze continues. Stage 13 needs an approved executable specification.
