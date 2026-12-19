# Stage 15.4.1.A · Source and architecture audit

**15.4.8 update.** [Gate outcomes, recovery and current C01–C32 disposition](f8.md) supersede the historical status below.

**15.4.2 update.** [Snapshot reuse, composite batching and qualification](m2.md).

**C update.** [Performance baseline, frozen gates and handoff](c-baseline.md) on integrated B. No contract status promotion.

**B update.** [Correctness and independent processes](#b-correctness-and-independent-processes). The matrix incorporates B evidence. Earlier execution traces remain historical.

**R1 update.** D1 is resolved for standalone PostgreSQL list reads. [Repair and verification](#r1-snapshot-consistency-repair). Stage 15.4.1.B can proceed separately.

2026-12-19. **Historical audit at PR #57.** No production code, provider contract or deployment change. This assessment applies to integrated private main `a1c776e532bde851c88c9feed621b54b898dbe51` (PR #57), with the added tests identified below. [F] The fetched remote matched the clean single checkout on main, no PR was open and the private checkpoint matched. Other worktrees were left alone. Node 26.13.1, Bun 1.4.5, Vite+ test runner 5.1.2, local PostgreSQL 18.7. No independent human security approval. Existing release and production Remote MCP restrictions stand.

[F] Facts below come from the cited lines (static), captured JSON (observed), or named tests (only reported runs count as execution). [W] denotes inference, [H] a testable hypothesis and [?] missing evidence. The [previous report](../content-cache.md) and [ledger](../../feature-completion.md) include disabled, memory, Redis and two-App runs at three sizes. Local evidence under `~/aonida154` includes `base100000`, `memory100000`, `redis100000`, `multi100000`, `resumed00–02`, `lastoffline` and `main-ci.json`. These are historical, including Valkey recovery and same-process consistency. No expensive rerun is implied.

## Source index and ownership

All range references below use the following paths. Test ranges use the audit revision. The application-specific scope is important.

| Ref | Source and responsibilities [F] |
| --- | --- |
| A | `packages/aonida/src/application/config.ts:88,173-176` checks provider names and exports prepareContentCache. `packages/aonida/src/application/app-services.ts:204,318-319,441-450` validates settings, constructs one controller per configured App, injects it into createContentAPI, reports stats and closes it. Omission leaves no shared result cache. |
| K | `packages/modules/content/public/cache.ts:9-42` ContentCacheProvider, ContentCacheStore, settings and optional identity. 44–65 dependencies. 67–138 createContentCache counters, timeouts, version, stats and close. 139–208 read, flights, signed envelopes, admission and fill. Generic coordination lives in Content alongside domain eligibility. |
| P | `packages/modules/content/public/index.ts:138-258` createContentAPI.query plans, authorizes, reserves capacity, resolves locales, acquires and projects. `plan.ts:37-145,237-258` in the same directory normalizes operations and field sorts. `cursor.ts:5-14` cursorContext sorts object keys recursively and preserves array order. `database.ts:48-99` contentFieldUsage walks filters, nested selections and sort fields. |
| V | `packages/aonida/src/database/postgres/content-cache.ts:8-22` global sources and cacheLayout, 24–97 provisionCache and SQL, 99–117 versionReader. This is explicit maintenance DDL after model reconciliation, outside applied migration history. |
| DB | `packages/aonida/src/database/postgres/index.ts:162-174,186-247` Content read, transaction and observeQueries. `orm/index.ts:11-54` in that directory binds databaseOf to EntityManager, creates one pool per ORM and separate context names. `packages/modules/content/postgres/content.ts:28-71,96-122,186-253,342-430` postgresContentSession, source, relations, predicates, field projection and query SQL. |
| L | `packages/modules/content/local-api.ts:248-261,482,681-703,1296-1305,1347-1372` lifecycle checks, runTransaction and find. `packages/modules/content/postgres/documents.ts:382-389,982-1067` findDocuments, count and page selection. |
| S | `packages/aonida/src/providers/cache/memory.ts:3-44` memoryCache creates a private Map, byte and count eviction, expiry sweep and disposal. `redis.ts:5-59` redisCache opens a lazy standalone Redis-compatible connection with bounded GETRANGE, SET PX, no replay and disconnect. Both import Content contracts. Valkey uses the Redis adapter. |
| T / U | `packages/aonida/postgres-test/content-cache.test.ts` (T) and `packages/aonida/src/providers/cache/cache.test.ts` (U). Test identifiers below are starting lines. `tooling/testing/postgres/support.ts:14-23,54-100` validates disposable admin URLs and owns transactions and database disposal. |

[W] Core owns lifecycle and concrete providers, PostgreSQL owns durable validity and Content owns query semantics **and** generic flight, signature, timeout and admission logic. This is partial separation. No general CacheModule, postgresCache payload store, epoch service or second invalidation bus was identified. The Content contracts import domain plans and database types. Reuse outside Content would require boundaries for identity, authorization and declared dependencies. No extraction was attempted.

[F] K44–65 admits single public queries with supported scalar and relationship fields. It excludes draft, composite, search, ranking, cursor, upload, hierarchy, orderable, path, dynamic model access, unknown field, renderer and opaque-reference cases. K143–144 caps dependency sets at 32 models. Direct relation targets are included even when only their identities are selected. P database.ts:48–99 recurses through predicates, quantifiers, inverse selections and nested order. This is field usage, not proof of arbitrary reverse closure. DB content.ts:44–71 applies locale policy, stored publication state and grant constraints. No general cross-language fallback dependency was established. Test omitted default changes separately from unsupported-language rejection. V cacheLayout fingerprints selected model, relation and physical mapping attributes. It does not encode every serializer or arbitrary callback change. Treat incompatible rollouts as separate namespaces.

[F] Defaults in K27–42 and S are 900,000 ms expiry shortened by up to 10%, 262,144 envelope bytes, 50 ms provider wait, 1,024 entries and 16 MiB of UTF-8 keys and values. K76–114 bounds eight unresolved operations, one second of provider backoff and a 250 ms maximum validation wait within the caller deadline. P index.ts:40–76 separately controls request capacity and queuing. K127–138 bounds close, S clears the sweep timer or disconnects. Neither close nor a JS timeout proves cancellation of already submitted SQL or third-party work.

## Execution paths

[F] [Driver traces](probe.json) and [route traces](routes.json) record pg Client submissions including BEGIN/START, SET and COMMIT, without bind values. One entry is one driver call, not the number of statements executed inside triggers. PID counts are observed backend counts on direct loopback. Auto means a standalone statement outside an explicit block. Counts below describe these fixtures only. A matching PID across transactions does not imply a common snapshot.

| Entry and fixture | Driver calls | Explicit blocks + auto | PIDs | Execution and boundaries [F] |
| --- | ---: | --- | ---: | --- |
| plain.content.query, one public author, name only | 7 | 1 + 0 | 1 | P → DB, read-only repeatable read (RR), three SET LOCAL commands, project localization, one page CTE, commit. |
| app.content.query, cold memory | 9 | 1 + 2 | 1 | V in autocommit, K miss, same RR sequence, V again after commit, signed set only on exact match. |
| same request warm | 1 | 0 + 1 | 1 | V before get, no result SQL. Envelope checked against key and expiration. |
| plain.api.find, one author, default page | 2 | 0 + 2 | 1 | L resolves model/locale, record rule and predicates, count then page, compose and decorate. Separate default read-committed snapshots. See D1. |
| plain.api.update, existing author | 13 | 1 + 0 | 1 | L → DB read committed (RC), localization, transaction advisory locks, row reads, update with trigger, follow-up reads and writes, commit. RR is not assumed for writes or transaction-bound reads. |
| createContentRequestHandler POST categories, en, name only | 7 | 1 + 0 | 1 | Public handler after credential routing, provider omitted. RR. Private no-store response asserted. No reverse proxy. |
| DashboardClient.listDocuments categories en page 1 limit 10 | 17 | 1 + 12 | 3 | Authenticated scenario, one RR block plus independent selects. This does not put the whole list in RR. |
| Management diagnostics, same scenario | 28 | 4 + 8 | 2 | Authenticated GET. Two explicit read-only RR and two plain BEGIN blocks (default RC), other selects standalone. No single snapshot across checks. |

[F] For the last two paths see `packages/aonida/postgres-test/testing/management.mjs:17-59,87-151` (empty Categories, provisioned Super Admin, cookie transport), `packages/aonida/src/dashboard/api/client.ts:755-768` and `packages/aonida/src/api/admin-api.ts:461-468,1042-1055,3201-3257`. The Dashboard route rejects disallowed fields, resolves locale and filters and calls runtime.api.find. The separate Management list at 1730–1796 checks field permissions and projects after find. Its complete SQL count is [?] unmeasured. Neither list uses K. Diagnostics read process totals, without cache admission. Thumbnail jobs, search (DB 175–176), editorial feed (177–185) and Auth have separate execution paths. The feed requests read-only without explicit RR. [?] No complete statement/connection trace for each optional module, SDK network stack or custom route. [Interface analysis and C17–25/C29](../cache-interfaces-audit.md) covers those policy boundaries.

[F] For the public route, P clones grants and checks operations before K. Only otherwise eligible anonymous plans reach V. Explicit locales participate in the plan. Omitted locale resolution occurs inside the RR loader, covered by global source tokens. K includes dependency IDs, the ordered version string and normalized plan in a digest, signs with the namespace and secret and prefixes the result with `aonida:content:v1:`. The payload is signed JSON of expiry and data, readable by the operator. K joins identical in-flight keys only inside one controller. A missing version bypasses. Invalid integrity or expired values miss. Failed lookups bypass with backoff. Database errors still propagate through P. No stale serving. A hit linearizes at validation under the supported single-history assumptions, not at delivery. [W] A change after final validation can strand a late write at the older key.

### Routing and snapshot assumptions

[F] DB uses a single configured clientUrl, default maximum five connections. No read replica selector or primary enforcement probe was found. Validation and loading can borrow different connections. Each RR callback stays on its transaction connection. V returns no version in an ambient transaction. A transaction-bound service must also use the correct connection to see pending writes. [H] A read-splitting endpoint, lagged replica, divergent DNS targets or mixed layout deployment could defeat the assumed authoritative observations. Such configurations are unsupported here. No pooler was run.

[F] [PostgreSQL isolation](https://www.postgresql.org/docs/18/transaction-iso.html) gives RR a stable snapshot from the first non-control statement and RC a new statement snapshot. [PgBouncer feature matrix](https://www.pgbouncer.org/features.html) distinguishes transaction affinity from session affinity. DB uses transaction-local timeout/trigram settings and V uses a transaction advisory lock for installation. No LISTEN, session cache state or session lock is required for these reads. [W] Transaction pooling still needs correct backend pinning inside a block, consistent primary routing and driver/protocol qualification. No statement-pooling or general migration compatibility claim.

## Contract matrix

[F] At the original audit, across this table and [the interface supplement](../cache-interfaces-audit.md#contract-mapping): 2 VERIFIED, 5 IMPLEMENTED, 17 PARTIAL, 6 MISSING, 1 DEFECT and 1 UNKNOWN. The source index, path tables, P0 records and interface supplement are part of each row. Status applies only to the stated scope. VERIFIED requires a passing original, a semantic mutation failure, byte restoration and a passing rerun. Missing functions have no test or implementation mapping. B and C below mean 15.4.1.B and 15.4.1.C. Later stage numbers retain their roadmap meaning.

| ID | Required behavior | Actual path and evidence | Status | Gap, mutation or next check |
| --- | --- | --- | --- | --- |
| C01 | Equal authorized results | [F] P → K or direct load. T62,185,219 compare published, locale, sorting and deletion. | IMPLEMENTED | B differential and process traces. C measure reuse. Extend inverse and locale configuration coverage in 15.4.3. |
| C02 | Reads after commit see new data | [F] V99–117 before K148. T62,109,254 and snapshot.json observe subsequent reads. | VERIFIED | VERIFIED scope only for committed related author edits on T62, M-generation. B process traces support other cases without promoting them. Recovery in 15.4.3. |
| C03 | Primary evidence before hits | [F] K100–114,145 → V. U133, T31, warm trace. | PARTIAL | B evidence and sockets. No primary enforcement. Routing remains unqualified for 15.4.3. |
| C04 | Atomic bump and rollback | [F] V39–47,89–94. T31,301 show uncommitted changes hidden and rollback. | IMPLEMENTED | B atomic and tx show trigger participation, rollback, savepoint and TRUNCATE. No general raw DDL or release cache verdict. 15.4.3. |
| C05 | No ABA in one history | [F] V32–47 uses fresh random tokens, writer xid8 and ordered slots. T31 reprovision. | PARTIAL | B tx colliding slots and fresh writer checks. Random uniqueness remains probabilistic. Forced token reuse and recovery in 15.4.3. |
| C06 | Late, ordered and deduplicated bump | [F] V39–47 fires after statement. T301, P0.3 and lock sample. | PARTIAL | Dedup only VERIFIED via M-bump. B tx reproduced a slot deadlock. 15.4.3 address ordering and acquisition timing. |
| C07 | Consistent logical reads | [F] D1 at L1347–1372 (original). R1: L1347–1379, DB115–127, M-C07-R1 and [results](r1.json). | VERIFIED | VERIFIED standalone PostgreSQL Local lists via R1. B snapshot also verifies the tested composite read across two projections. No RC caller upgrade. |
| C08 | Fill only against matching observations | [F] K145–149,188–205, DB162–174. T109, M-fill. | VERIFIED | RR publication admission via M-fill only. B process also exercises delayed SET. Retention and replacement in 15.4.5. |
| C09 | Complete dependency closure | [F] P database.ts:48–99 → K44–65 → V49–76. T62,185. | PARTIAL | M-related detects missing expansion target. B differential covers related filters, totals and empty pages. Inverse/configuration closure open in 15.4.3. |
| C10 | Stable physical key | [F] K148 changes key on every generation. T140–183 exercises signed storage only. | MISSING — no implementation identified | Stable key plus metadata in 15.4.3/15.4.5. Test churn after implementation. |
| C11 | Exact entry evidence | [F] K148,174–184 signs for the exact observed generation, K196 compares equality. T109,140. | PARTIAL | M-integrity and generation exercise signed binding and freshness. No epoch or comparable metadata. 15.4.3. |
| C12 | Atomic monotonic replacement | [F] S memory 26–40 and Redis 48–54 unconditionally set by generation. | MISSING — no implementation identified | 15.4.5 test non-atomic compare/set, regression, equal skip, expired replacement and incomparable vectors. |
| C13 | Epoch observed with versions | [F] V99–117 returns tokens only, K148 uses configured identity. | MISSING — no implementation identified | 15.4.3 remove namespace isolation or use startup epoch during delayed fills. |
| C14 | Recovery rotates history | [F] A174–176 and V80–95 reprepare. [Operator instructions](../../aonida/caching.md) require namespace rotation. T31 checks fresh tokens. | PARTIAL | [?] No enforced recovery barrier. 15.4.3 restore, PITR, reset and lossy failover with old entry acceptance mutant. |
| C15 | Bounded retired namespace cleanup | [F] S expiry and LRU only, U21 covers ordinary expiry. | MISSING — no implementation identified | 15.4.3/15.4.5 test late writes during bounded cleanup and failure recovery. |
| C16 | Compatible readers only | [F] K148–167, P255–256, T254 and U46,67. M-flight. | VERIFIED | VERIFIED anonymous generation separation only. B sockets, pages and process evidence. No distributed flight claim. 15.4.3/15.4.6. |
| C26 | Safe bounded provider failure | [F] K76–114,127–138,169–205 and S. U82,97,133 and T140. | IMPLEMENTED | B sockets, pending and integrity. Further combined outages and sustained recovery tests in 15.4.5/15.4.8. |
| C27 | Bound storage and work | [F] K27–42,76–104,190–199, S and U21,82. | PARTIAL | B pending, LRU and socket probes. Remote retention, retained heap and close races in C and 15.4.5. |
| C28 | Admit by cost and reuse | [F] K44–65,142,190–199, T219 and previous distinct-ID measurements. | PARTIAL | Eligibility and size only. C measure avoided work and unsuccessful fills, 15.4.5 test forced admission. |
| C30 | Independent processes | [F] B b-process.txt and b-results.json supersede T62 same-process evidence. | IMPLEMENTED | B process events show distinct PIDs, pools, reverse commits, late writes and restart. No process-specific mutation verdict. C and 15.4.8 cover sustained load and abrupt death. |
| C31 | No notification dependency | [F] V99–117 and K145 before every lookup. T62 uses no delivery. | IMPLEMENTED | B process uses no notifications. No delivery mechanism to mutate. Future delivery loss in 15.5. |
| C32 | Bounded diagnostics | [F] K67–125, A441 and admin-api.ts:1042–1055. T254, routes.json. | PARTIAL | M-metrics and B results cover hits, misses, fills, validation, errors and pending. C overhead and 15.4.5 richer counters. |

## Reproduction and mutation record

Use a trusted built workspace at the audit revision with the [repository prerequisites](../../quality-gates.md), rsync, loopback disposable PostgreSQL admin URL and optional test Redis. The maintained test additions are the only code delta from the baseline. D must be a fresh private absolute directory. No environment exports or payloads need to be recorded.

```sh
export D="$(mktemp -d)"
bash docs/architecture/cache-audit/mutate.sh
bash docs/architecture/cache-audit/probe.sh
bash docs/architecture/cache-audit/probe.sh snapshot
bash docs/architecture/cache-audit/probe.sh routes
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 packages/aonida/postgres-test/content-cache.test.ts packages/aonida/src/providers/cache/cache.test.ts packages/aonida/src/api/content-http.test.ts packages/modules/content/public/key-access.test.ts packages/aonida/src/dashboard/api/dashboard-queries.test.mjs
```

[F] [mutate.sh](mutate.sh) copies tracked sources into D/mut with existing dependency and build links, edits only copied sources, checks each restored source with cmp and runs each filter separately. Inspect the assertion lines as well as the script exit. [mutations.txt](mutations.txt) contains extracted results. Raw local logs in `~/aonida1541a/{fill,flight,bump}.{original,mutant,restored}`. [probe.sh](probe.sh) uses the existing T schema/install fixture plus a second author-shaped model, then appends the specified diagnostic fragment in the disposable copy. It never changes production paths. [probe.txt](probe.txt), [snapshot.txt](snapshot.txt) and [routes.txt](routes.txt) record actual commands, driver hooks and SQL. The snapshot probe records observations without asserting a broken invariant. No deliberately failing test is in the suite. All three diagnostics are separate from CI. Focused run passed 26 tests in five files including configured Redis. Package typecheck and check:tooling passed. Typecheck excludes postgres-test and check:tooling lints configured build files only. No broader test-file lint claim.

| Investigation and scope | Original / mutant / restored [F] | Expected and observed distinguishing result |
| --- | --- | --- |
| P0.1 M-fill, C08, K196 read, T109–138 | PASS / FAIL / PASS | Replace equality with presence of evidence. T133 saw one fill instead of zero. |
| P0.2 M-flight, C16, K149,167,205 read, T254–299 | PASS / FAIL / PASS | Omit generation from flight get/set/delete only. T288 observed one join instead of zero. |
| P0.3 M-bump, C06 deduplication within C04 transaction, V39–47 advance, T301–333 | PASS / FAIL / PASS | Remove writer inequality from conflict update. T318 saw a different token on the second statement in one transaction. |

**P0.1.** [F] T109 pauses the second version call after the RR data transaction returns. A real Local API edit commits before that observation resumes. The original caller gets Before, no retry and no fill. Two later reads return After with one fill and one hit. For the other boundary [snapshot.json](snapshot.json) pauses before page SQL, commits an insert after localization and observes one row then two in both Content modes. Memory recorded zero fills for that overlapping read. [W] Existing ordering does not attach an old body to a newer identity in these executions. M-fill admits an obsolete body under the **old** key. It demonstrates loss of admission protection, not an observed stale hit under a new key. No proof for recovery or lagging backends.

**P0.2.** [F] T254 pauses after real DB.read returns and before the loader resolves. A committed update precedes reader two. The barrier waits for independent completion or a recorded join before releasing reader one. No timing sleep decides this race. Original results are Before and After, no join, one new fill and a subsequent hit. A granted field-scoped request bypasses. The mutant still returned After because failed revalidation released the joined reader to an authoritative load. The join assertion detected the independent identity violation. K148 uses the same generation-specific key for storage and flights. Flights are App-local even with shared namespace. Deadlines and signals govern each wait, not identity. No actor, session, role, transaction or epoch component exists. Incompatible contexts must remain excluded. T62 and U110 also exercise denial and dynamic bypass. No authenticated result sharing was added.

**P0.3.** [F] Installed inventory and function text are in probe.json under installed, fn and restored. Every row below used the same enabled nondeferrable AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE FOR EACH STATEMENT trigger `aonida_cache_version` invoking `aonida_cache.advance()`. The trigger runs within the writing transaction even when the App omits its provider. No service-level bump was identified in the traced write. Applied model migrations alone do not install this registry.

| Version resource | Installed relations (unqualified names in public) |
| --- | --- |
| global * | aonida_content.content_trash, aonida_localization.cms_content_locales, aonida_localization.cms_model_locale_policies, aonida_localization.cms_project_settings |
| authors | authors |
| writers | writers |
| briefs | briefs_records, briefs_locales, briefs_authors |
| landing | landing, landing_locales, landing_authors |

[F] V looks up TG_RELID, inserts or updates one (model, full XID modulo 32) slot and assigns a random UUID on first write by this XID. Slot −1 is an installation sentinel. V reads all tokens ordered by model and slot including global, checking layout, sentinel counts and registered enabled trigger identities in the same statement. Repeated statements still invoke the trigger and conflict path. T31 and T301 cover raw insert, bulk update, delete rollback, external invisibility during the transaction, committed change and repeated-token equality. T62 covers Local API writes. TRUNCATE coverage here is catalog evidence only. [W] Statement triggers can fire for zero matching rows. DDL repair, manual registry changes, disabled triggers during writes and privileged replication are not protected by an unchanged token. Re-enabling a previously bypassed trigger alone cannot reconstruct missed history.

[F] The explicit blocker probe held an updated authors row in an open transaction. After UPDATE returned a second backend requested FOR UPDATE on its version slot. pg_blocking_pids identified the holder and wait_event was transactionid. Only then did the holder deliberately sleep 50 ms and commit. probe.json lock shows 2.26 ms for UPDATE, at least 53.27 ms between its return and COMMIT submission and 55.32 ms elapsed for the waiter including client/SQL overhead. The lock was acquired by statement completion and held into commit. Exact acquisition timestamp and pure server wait are unavailable. See [PostgreSQL locking](https://www.postgresql.org/docs/18/explicit-locking.html). [W] Slot distribution reduces single-row concentration but does not order writes by commit. V sorts registration at installation only. Runtime order follows statements and relations touched. [H] Opposite orders across models with colliding slots can deadlock. No deadlock was forced. Do not equate transaction deduplication with late acquisition.

## Preliminary contention measurements

[F] Frozen workload in probe.txt: direct loopback PostgreSQL 18.7, RC, fsync, full_page_writes and synchronous_commit on, wal_level replica, shared buffers 128 MiB, max_connections 100, pg_stat_statements preloaded. Full settings in probe.json. Two 32-row tables with identical scalar shape, 64 preconditioning updates per table, pool maximum four. Each mode runs ON/OFF/OFF/ON. Reset names to x each round, five warm-up transactions then 40 measured per client, closed loop, append one character per selected row. One client for single and bulk, four for others. Same uses different IDs in authors, multi alternates two models and different IDs, hot shares one authors ID, bulk updates all 32 authors in one statement. These are SQL writes on actual provisioned models, not estimates of application save throughput.

Only within withDatabase, OFF executes:

```sql
ALTER TABLE public.authors DISABLE TRIGGER aonida_cache_version;
ALTER TABLE public.writers DISABLE TRIGGER aonida_cache_version;
```

ON and finally use ENABLE in both statements. No function, other trigger, registry, constraint or service change. No result provider is used in either write loop. The check inside every measured transaction counts rows with writer = pg_current_xact_id(). Each ON sample recorded one and OFF zero. One per record for point writes and 1/32 per record for bulk ON. This counts distinct slots written, not internal lock attempts. The aggregate increase in data length matched all intended edits after each round. The final inventory equaled the initial inventory before database disposal. No claim of equivalent cache safety with triggers off. Earlier attempts using pg_stat_xact_user_tables produced increasing values across transactions (6, 7, 8 on the first measured client). Those runs aborted and were excluded. The measurement query was replaced identically for both variants with direct writer evidence. Workload parameters were retained.

[Raw measurements](probe.json) samples contain elapsed milliseconds, cluster WAL byte delta and tuples [client milliseconds through commit, pool acquisition milliseconds, slots, affected records]. Pool observations include scheduling. Combine both rounds per variant. Throughput is total measured commits divided by summed wall seconds. Use median and nearest-rank p95 on pooled latencies. Tx is median client time less acquisition per sample. WAL is delta per measured transaction, including unrelated cluster activity if present.

| Mode | Bumps | tx/s | p50 ms | p95 ms | Tx ms | Pool ms | WAL B/tx |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Single | ON | 459 | 2.360 | 2.892 | 2.342 | .020 | 310 |
| Single | OFF | 505 | 2.248 | 2.628 | 2.232 | .020 | 152 |
| Same | ON | 1318 | 2.964 | 3.762 | 2.953 | .010 | 305 |
| Same | OFF | 1482 | 2.700 | 3.505 | 2.683 | .009 | 145 |
| Multi | ON | 1361 | 2.877 | 4.151 | 2.867 | .008 | 307 |
| Multi | OFF | 1556 | 2.591 | 3.248 | 2.582 | .007 | 146 |
| Hot | ON | 533 | 5.833 | 15.946 | 5.823 | .013 | 467 |
| Hot | OFF | 616 | 5.322 | 13.798 | 5.312 | .012 | 279 |
| Bulk | ON | 436 | 2.314 | 3.402 | 2.297 | .013 | 3618 |
| Bulk | OFF | 459 | 2.314 | 3.205 | 2.305 | .014 | 3414 |

[W] This short run measures the whole instrumented write path, including the same diagnostic SELECT in both modes. Physical table history and WAL checkpoints can vary. Lower ON throughput and higher WAL are observations without a significance claim. Hot-record slowdown also appears OFF. [?] No attribution of the throughput delta to slot waits alone. No reliable per-workload server wait split, engine-only duration, WAL attribution, steady-state/p99 or saturation estimates. No deadlock errors among completed samples. No retries. These timings are **not** mutation-qualified guarantees.

## Defect and hypothesis register

**D1 · C07 · confirmed correctness defect, medium severity, resolved by R1.** [F] L find at 1347–1372 returns separately observed totalDocs and docs. L documents.ts:1027–1067 counts first on the unfiltered path and then selects rows. [Reproducer](snapshot.txt) waits for submission of the page SELECT after the count and commits a second author via a different connection before forwarding that statement. [Observed output](snapshot.json): first total 1 with 2 rows, next total 2 with 2 rows. Expected a logically possible page, either 1/1 or 2/2. This affects concurrent unfiltered Local API lists without a surrounding stable snapshot. [W] Dashboard and Management lists calling the same path can inherit inconsistent pagination. No demonstrated authorization leak, corruption, stale public cache hit or reproduction for every filter. Separate repair scope: make count and page agree while retaining policy, projection, pagination, batching and Stage 15.3 costs. Add the failing invariant only with a passing repair and rerun this exact barrier. The original audit made no repair. R1 below supersedes this blocker.

[H] Cross-model lock cycles, broad invalidation under frequent edits, delayed timeout work, stale client state on principal change and untracked temporal or custom dependencies need experiments. [?] No independent-process, real failover, pooler, CDN or remote latency proof. These are distinct from D1. No confirmed security or performance defect from this limited experiment. C10–15, HTTP validators and postgresCache gaps are roadmap work, not regressions against PR #57.

## Qualification handoff

**15.4.1.B** (plan only). Reuse T109/254/301, U, the driver barrier and installed-catalog queries. Retain the R1 count/page regression for affected lists. Differentially compare disabled, private memory and shared Redis/Valkey on equal database states. Cover null, empty, negative, count, filters, projections, locale changes, shared fields, visibility, model and database isolation, ordered references and dependent edits. Include draft/revision grants, denial, ownership, field/record constraints, key revocation, session loss, malformed envelopes and cancellation. Test transaction reads, nested rollback, trigger loss, raw SQL, import, restore, release, withdrawal, deletion and commits between each boundary. Hold an old provider write after final validation, deliver a newer fill first and assert subsequent reads. Launch separate OS processes with independent pools, memory and IPC barriers, exercise reverse commit order, worker death, restart, delivery loss, duplicate events and mismatched deployment configuration. Compare responses, fills, version deltas and SQL traces. Execute the row-specific existing-feature mutants only, with original/failure/restoration logs. No future-feature mutants before implementation.

**15.4.1.C** (plan only). `packages/aonida/scripts/database-profile.ts:18-78,162-212,245-329,455-579,618-633,788-792` supplies deterministic fixtures, generated locale/link data, timers, SQL statistics, activity, WAL, pool, serialization, cache and RSS observations. DB243–247 counts wrapped calls only. `tooling/maintainers/dashboard.mjs`, `dashboard-navigation.mjs`, `dashboard-storage.mjs` and `editor-autosave.mjs` provide browser journeys, not browser capacity gates. Reuse the P0 ON/OFF matrix and hot control. Collect driver boundaries and sampled backend blockers, queue time, per-statement WAL, trigger duration, retained heap, external store memory, network bytes, browser requests, render timings and permission-safe invalidation. Separate diagnostics and measurement overhead with an uninstrumented control. Historical 20-sample tails and same-process multi are unsuitable for production gates.

Candidate design inputs, not frozen gates: cross 1k/10k/100k documents with 1/4/16 models, 1/3 locales, 0/1/10 links, 1/4/16 clients and concurrency per process of 1/4/8, 1/2/4 processes, pools 2/5/10 and measured RTT targets 0.5/5/25 ms. Start with 30 s warm-up, 120 s observations and five randomized paired repetitions. Select representative combinations before running. Compare cold/warm, 100/0, 95/5, 50/50, 10/90 and 0/100 read/write ratios. Uniform, Zipf (candidate exponent 1.1), hot 1%, sequential and distinct keys. Include sustained, burst, hot-record, one/many-model, bulk, editorial, relation-heavy, localization-heavy, outage and recovery profiles. Record seeds, offered and achieved load, errors, dropped requests, p50/p95/p99 with sample support and confidence intervals. C should set numerical limits for latency ratios, minimum throughput at fixed error budget, extra SQL per miss, WAL per changed record, lock time, memory per live entry and recovery duration. Evaluate disabled regressions and distinct misses separately. No future provider or validator measurements.

## Decisions left open

- **Granularity and timing.** [F] V39–76 covers whole models plus global resources. [W] Record versions may narrow point invalidation but cannot alone validate arbitrary membership, totals or new matches. Compare model, record and predicate scopes for validation fan-out, precision, hits, HTTP prevalidation, bulk cost, WAL, storage, lock order and throughput. Late updates must still cover direct SQL and rollback. No replacement selected.
- **Epochs and recovery.** [F] V provides transactional DDL, sentinels, layout checks and a maintenance lock. No current single authoritative epoch observation, administrative rotation barrier or retired-generation diagnostics. [W] Evaluate a common epoch and version observation, retained original fill namespace, bounded cleanup after late writes and rotation before traffic after restore, reset, PITR or lossy promotion. [PostgreSQL recovery timelines](https://www.postgresql.org/docs/18/continuous-archiving.html) describe recovery branches. No proof that timeline, system ID, clock or WAL position uniquely identifies every application history.
- **Providers.** [F] K9–25 accepts opaque strings and TTL with optional usage. It can transport metadata or a stable key but has no conditional comparison, monotonic ordering, equality skip, scan or epoch cleanup guarantee. Random tokens have no later-than order. Future tests must distinguish corrupted, equal, regressive and incomparable states. DB pool and explicit schema preparation are potential reuse points for postgresCache. Compare combined validation/fetch, pool pressure, LOGGED vs UNLOGGED payload loss, TOAST, vacuum, cleanup quotas and WAL. Keep authoritative state durable. No new store was tested.
- **Observation.** [F] P field walk, DB observeQueries, probe driver instrumentation and [PostgreSQL statistics](https://www.postgresql.org/docs/18/monitoring-stats.html) offer partial views. Service calls omit raw SQL. SQL traces can hide view/function internals. Relation statistics lack predicate and external dependency semantics. A sampled execution cannot prove unvisited branches. Future custom operations must explicitly establish determinism and dependencies or remain outside cache.
- **Admission and diagnostics.** [F] K counters include hits, misses, bypasses, coalescing, observed changes, provider errors, corruption, oversize, validations, version bypasses, elapsed times, fills, pending and optional usage. Observed groups are capped at 128. No reliable denominator for eligible fill attempts or separate aborted/mismatch counters. A successful store call need not mean retention (S memory skips an oversized budget). Evaluate cost and reuse before admission. Distinguish ordinary mismatches, revalidated rollback suspicion, incomparable vectors, rejected regressions, equal skips, retired storage and cleanup failures without per-key labels or secrets.
- **HTTP and authorization.** [W] Only precomputable complete dependencies can support fast authorized 304s. Bind the actual body snapshot to schema, serializer format, representation, locale, projection and effective access. Preserve private no-store defaults until explicitly qualified. Ownership, record and field rules, token/session revocation and previews require more than a role key. See the interface supplement. Sessions and broadcasting remain outside this stage.

## R1 snapshot consistency repair

**D1 closed. C07 VERIFIED for standalone PostgreSQL Local API list results only. GO for separate 15.4.1.B qualification.** Baseline `63ac5597950452bcaa0865011834447487985692` (PR #58), repair `e7ed16cb23b5081a926659114cfada39312c686f`. Historical traces and totals above describe the original audit.

[F] The unchanged [snapshot barrier](snapshot.txt) reproduced one counted author with two rows. An independent insert committed after the count and before the page SELECT. On the repair, the overlapping read returned one with one, then a fresh read returned two with two. Both public Content controls continued to return one row then two. Memory recorded zero fills for the overlapping read. [Captured observations, timings and mutation excerpts](r1.json).

### Read boundary and scope

- [F] `packages/modules/content/local-api.ts:1266-1267,1347-1379` routes find and findOne through the same list implementation. The model and input checks precede snapshot acquisition. Locale resolution, record rules, filter compilation, count, page, relationships, computed dependencies and working lifecycle metadata use the selected connection. The loader in `packages/modules/content/postgres/documents.ts:382-389,1027-1067` can count either before the page or after a full filtered first page. Combining only the first two SQL statements would omit subsequent relationship and metadata queries.
- [F] `packages/aonida/src/database/types.ts:98-101` adds an optional adapter callback, readDocumentSnapshot. The ordinary adapter transaction is read committed, while ContentDatabase.read provides a public query session without Local document operations. Neither provides the required standalone Local boundary. PostgreSQL reuses databaseOf.transaction, observeQueries and makeOperations at `packages/aonida/src/database/postgres/index.ts:115-127` and `orm/index.ts:16-23`. A read-only repeatable-read transaction pins one connection and one snapshot. The callback also covers transaction completion and error mapping. No changes to SQL planning, cache admission, version slots or write isolation.
- [F] A caller-supplied transaction takes precedence. An ambient MikroORM transaction on the same adapter is reused via its contextual executor. Neither path opens a nested snapshot or savepoint. Both can see their own pending writes. [W] An existing READ COMMITTED caller can still see different committed states across statements. A savepoint cannot strengthen its isolation. Other adapters without the optional callback retain their prior behavior. No general transaction upgrade is implied.
- [F] Dashboard and Management lists delegate to runtime.api.find at `packages/aonida/src/api/admin-api.ts:3201-3257,1730-1796`. The repaired scope is the returned list and its pagination metadata. Outer authentication, additional capability checks, translation summaries and other independent requests do not acquire one shared snapshot. Standalone count, findById, history, feed, search, separate lookups and custom external dependencies are outside this verification. Public Content keeps its own RR loader. No sessions, cache or authorization features were added.

### Regression and mutation evidence

[F] [Eight real PostgreSQL cases](../../../packages/aonida/postgres-test/document-snapshot.test.mjs) exercise insertion, deletion at the last page, a record-policy membership change, a deferred filtered count, caller and ambient visibility with rollback, Dashboard and Management inserts, and a second App changing localized draft data with ordered references. The latter also checks the fresh draft, unchanged publication and absent locale. Tests wait for actual statement boundaries. The transaction control checks one backend, no nested transaction commands, pending writes hidden from a separate session, preserved validation error and a successful subsequent read.

[F] M-C07-R1 changes only the new standalone block from repeatable read to read committed while keeping readOnly true. Run [mutate-r1.sh](mutate-r1.sh) from the built workspace with a fresh private D and the repository disposable loopback PostgreSQL URL. The script runs the same test file in an isolated copy, restores by copying the original and verifies byte equality. Expected D1 failure and observed assertion: [1,2] instead of [1,1]. Repaired 8/8 passed, mutant 7 failed and the caller control passed, restored 8/8 passed. Dashboard showed 1/2, Management 2/3. The localized case distinguishes the chosen earlier snapshot. Seeing changed fields alone would not prove an impossible page. Raw logs are in `~/aonida154r1/final/{repaired,mutant,restored}`.

```sh
export D="$(mktemp -d)"
bash docs/architecture/cache-audit/mutate-r1.sh
```

The focused regression run passed 89 tests in 14 files, including content-cache.test.ts (P0.1–P0.3), the memory provider, PostgreSQL page plans, access, transactions, collection perspectives, hierarchy, computed access, application documents, Dashboard and Management. The final transaction assertions also ran in the mutation sequence. Full test counts overlap. Local evidence is in `~/aonida154r1/regression`. Package build, module typecheck, configured tooling checks, new test lint, architecture and exports passed.

### Focused cost

[F] [Probe](r1-latency.txt) and [raw samples](r1.json) use a disposable PostgreSQL 18.7 loopback database, 100 authors, page two, 25 rows ordered by name, cache omitted and a two-connection pool. Ten warmups then 50 measured reads per client in a closed loop. Elapsed time covers api.find with the same driver spies. Medians use all measured calls and p95 uses nearest rank. No parallel benchmark workload. The unmodified D1 snapshot probe was run separately.

| Clients | Revision | Calls/read | Explicit transactions/read | Distinct backends across run | p50 ms | p95 ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Baseline | 2 | 0 | 1 | 1.452 | 1.787 |
| 1 | R1 | 4 | 1 | 1 | 2.098 | 2.649 |
| 4 | Baseline | 2 | 0 | 2 | 2.692 | 4.109 |
| 4 | R1 | 4 | 1 | 2 | 4.023 | 5.233 |

[F] Previously two autocommit RC statements. R1 issues START TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY, two SELECTs and COMMIT. Two extra driver exchanges per standalone read. One connection stays checked out through the operation. After each run all opened connections were idle and no clients waited. [W] The short samples show an added local cost. They do not establish server-only latency, pool wait percentiles, packet-level RTT, sustained leak freedom, remote capacity or an acceptance threshold. Reuse these observations in Stage 15.4.1.C.

To repeat latency measurements, use a separate disposable source copy of each revision with the same installed dependencies and build links as mutate-r1.sh. Save the R1 probe outside both copies. In each copy run the following with a distinct private D and the absolute path to the saved probe in PROBE. The generated test belongs only in the disposable copy.

```sh
fixture=packages/aonida/postgres-test/content-cache.test.ts
target=packages/aonida/postgres-test/cache-preliminary.test.ts
sed '/^test(/,$d' "$fixture" > "$target"
cat "$PROBE" >> "$target"
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$target"
```

## B correctness and independent processes

[F] Clean synchronized private main `3be9d47d8abbcf0318b1a1065f15ca02b21e46ab`, PR #59, integrated CI 50508210810 successful, no competing PR. No production changes. [Results](b-results.json) contain the selected run summaries, mutation assertions, metrics and ordered process trace. The private raw directory is `~/aonida154b`. Files in runs identify the accepted trials. The initial trigger mask, missing explicit English locale and invalid synthetic identity filters were fixture mistakes. The unqualified locale returned zero in both modes. The first saturation trial hit the outer API queue before the provider cap. The final test distinguishes both limits.

**Campaign PASS for the stated local scenarios. Implementation PARTIAL. Access boundaries PARTIAL. Independent processes PASS. GO for separate C measurements on this topology.** No new confirmed correctness or security defect. D1 remains closed in R1 scope. Matrix totals after R1 were 3 VERIFIED, 5 IMPLEMENTED, 17 PARTIAL, 6 MISSING and 1 UNKNOWN. After B they are 4 scoped VERIFIED, 5 IMPLEMENTED, 17 PARTIAL and 6 MISSING. C02 gains a scoped mutation verdict and C30 gains direct evidence. [Interface rows](../cache-interfaces-audit.md#stage-1541b-interface-evidence) retain their limitations.

### Reproduce

Use the built workspace, Node 26, a fresh private D and the loopback disposable cluster from the audit. Supply AONIDA_TEST_POSTGRES_ADMIN_URL, AONIDA_CACHE_REDIS_URL and B_VALKEY separately. This run used PostgreSQL 18.7, Redis 8.0.5 and Valkey 9.0.6 on 127.0.0.1. Use distinct standalone endpoints, no production data. Each probe replaces only the generated test in the disposable copy. Run sequentially. B used a second restored copy for the public snapshot and final differential runs (logs under probes). The scripts use the existing Vite+ fixture, not a separately compiled runtime. The fragments are executed as tests, outside package typechecking.

```sh
export D="$(mktemp -d)"
a=docs/architecture/cache-audit
bash "$a/mutate.sh"
bash "$a/mutate-r1.sh"
bash "$a/b-mutate.sh" auth evidence generation integrity lru metrics atomic related
bash "$a/b-diff.sh"
bash "$a/b-mutate.sh" snapshot
bash "$a/probe.sh" b-tx
bash "$a/probe.sh" b-failure
bash "$a/b-mutate.sh" pending
bash "$a/probe.sh" b-process
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 packages/aonida/postgres-test/{content-cache.test.ts,document-snapshot.test.mjs,content-query.test.ts,content-releases.test.ts,access-control.test.ts,management-bulk-access.test.mjs} packages/aonida/src/providers/cache/cache.test.ts packages/aonida/src/api/content-http.test.ts packages/modules/content/public/key-access.test.ts packages/aonida/src/dashboard/api/{dashboard-queries,workspace-state,account,access-contract}.test.mjs
node tooling/maintainers/dashboard-storage.mjs "$PLAYWRIGHT_TOOLS"
```

The focused suite passed 73 tests in 13 files. The other results overlap and must not be added to that count. Chromium storage evidence covers the isolated modules only. PLAYWRIGHT_TOOLS points at the existing local Playwright installation directory.

### Transparency and snapshots

[F] [Fixture](b-diff.sh) and [assertions](b-diff.txt) use T's models with explicit author filters. Each provider compared full strict cold and warm responses against the disabled App on the same committed data. Twelve requests per provider yielded 12 misses, 12 fills, 12 hits and 36 validations each. They cover find, sorted second page with total, identity-filtered findOne, findById, count, ID projection, English, Polish and omitted locale singleton, published relation, filtered count and page. A related rename changed zero matches to one then zero. Draft denial, unsupported locale and dotted related sort produced the expected error codes. No response normalization. T covers cursor bypass, invalid private projection, draft preview grant, related updates and reference reversal. Unsupported sorting is rejected by planning. No assumption of cross-language fallback from a missing translation.

[F] The sort barrier commits after localization and before the page SELECT. Disabled and cold memory returned First then Last, next read Ahead then First, warm identical. The older cold result was not stored. Order alone does not demonstrate a torn representation. The composite barrier changes membership between two projections, which must agree. M-snapshot returned zero then one within the same result. R1 still passes its eight cases including caller visibility, rollback, record policies, localized drafts, Dashboard and Management. Caller RC can observe independent statement snapshots. No new guarantee for adapters without readDocumentSnapshot.

### Transactions and contention

[F] [Transaction probe](b-tx.txt) checks enabled advance triggers with mask 60 (statement AFTER INSERT/DELETE/UPDATE/TRUNCATE), multi-model abort, savepoint rollback with outer commit, direct insert and cascading truncate, publication plus shared field and relationship reorder rollback, separate reader invisibility and exact vector restoration. T301 and M-bump cover bulk deduplication. The existing release suite tests atomic publication, not a separate release-specific warm cache scenario. The V source and installed inventory in A describe the unchanged 32-slot UUID design. B checks behavior and event mask, not a new complete catalog dump.

**L1 · reproduced contention limitation, nonblocking for C.** V39–47 acquires resources in statement order. Two clients force equal XID modulo 32, insert distinct IDs in authors and writers, then acquire the other model in reverse order. A five-second statement timeout bounds each competing statement. The test requires exactly one 40P01 with advance in its PostgreSQL context, one matching survivor in each table and a successful subsequent update. No application row is shared. The database correctly aborts one writer. This can surface an operation failure without stale data or a partial commit. No automatic retry claim. Compare with non-colliding traffic and shared relation contention in 15.4.3. No new lock-duration estimate.

### Processes and fill boundaries

[F] [Process probe](b-process.txt) starts a separate Vite+ child after warm-up, then closes and restarts it. Each App has its own ORM pool capped at two. Atomic file renames communicate commands and acknowledgements. PID and observed pg Client backend IDs distinguish the runtimes. Trace keys are replaced with consistent integers. Writes are logged upon successful return. Each provider uses a fresh database. Memory stores are private. Shared stores use one fresh namespace and signing secret per pair. Initial shared peer reads must hit. No delivery service runs.

The trace checks both write directions, related authors, localized title, shared brand, publication, withdrawal, deletion, a reader during an uncommitted write, rollback and restart. For each enabled store, A pauses after final validation at SET. B commits and reads Newest. A completes Delayed. The older response is valid for A's overlapping invocation. Later reads on both sides must return Newest. Obsolete physical keys can consume capacity until expiration or eviction. In memory, distinct App secrets also distinguish physical keys. There is no distributed coalescing or monotonic replacement claim. P0.1 and P0.2 separately isolate revalidation and the in-flight window. Not every instruction boundary, abrupt OS death or incompatible deployment configuration was exercised.

### Failure and resource behavior

[F] [Socket and pressure probe](b-failure.txt) destroys both ends of a test-only loopback proxy and blocks new connections to the App. A direct writer commits through a separate connection. Six simultaneous reads per remote store returned the new value with fallback. After backoff both stores reconnected and hit. With PostgreSQL disconnected a warm read rejected, then recovered with current data. This tests App-side loss, not server failover. U covers refused startup, malformed data, failed SET, expiration, timer cleanup, follower cancellation, leader rejection and missing evidence. T140 tests damaged Redis values and replacement Apps.

Forty distinct pages with capacity four ended with four entries and 38 evictions including earlier generations. Usage is encoded payload and key bytes, not RSS. Eight held GETs exhausted request capacity. The next request hit QUERY_LIMIT. After timeout and backoff, pending stayed at eight, validation bypassed and a correct database read succeeded. Releasing underlying operations returned pending to zero. This does not guarantee cancellation of arbitrary hung work on close. No sustained heap test. Metrics in results show no payloads or credentials. A fill counts successful SET completion, not guaranteed retention. No independent aborted-fill counter exists.

### Mutation register

[F] [B patches and exact filters](b-mutate.sh), [P0](mutate.sh), [R1](mutate-r1.sh). Baseline as above. Each row passed before mutation, failed semantically and passed after byte comparison. See results.mutations in [evidence](b-results.json), indexed by script ID. Raw files use ID.original, ID.mutant and ID.restored, except R1 repaired/mutant/restored and snapshot under probes. No survivors. Each assertion covers only the named behavior.

| ID | Contract | Expected and observed distinguishing behavior |
| --- | --- | --- |
| fill / flight / bump | C08 / C16 / C06 | Same extra fill, incompatible join and changed second token as A |
| R1 | C07 | 1/2 mismatch returned, seven failures and caller control passed |
| snapshot | C07 | Public RC changed sort and split composite membership |
| generation | C02 | Omitting generation in K148 returned Ana after Lee committed |
| related | C09 | Restricting dependencies to primary model returned Ana instead of Lee |
| evidence | C03 | Ignoring enabled state returned a token despite disabled trigger |
| atomic | C04 | Suppressing trigger insert left zero writer slots instead of one |
| auth | C19 | Removing anonymous guard reused result 1 instead of executing load 4 |
| integrity | C11/C26 | Disabling signature verification accepted Forged |
| lru | C27 | Delayed count eviction retained value 2 |
| pending | C27 | Raised bound permitted a ninth GET |
| metrics | C32 | Counting a hit as a miss reported zero hits instead of one |

### Handoff to C

Use integrated R1 and the unchanged B production tree. Retain the R1 two additional driver calls and measured medians above. Use all four process configurations and the earlier C plan. Measure pending saturation, obsolete keys, connection pressure, independent warm hits and transaction aborts separately. No new latency gates. Open limits include forced ABA and recovery, language-policy edits, localized related fallback, inverse and custom closure, every grant transition, client identity switching, combined outages, conflicting relationship writes, replicas, poolers and sustained memory behavior. No pooler was available in the tested setup. Technical review only, no independent human security approval. No later stage executed.
