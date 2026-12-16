# Stage 12 · CMS performance on local PostgreSQL

16 December 2026 · [Protocol and commands](../../benchmarks/cms/README.md) · [Raw samples](../../benchmarks/cms/evidence/samples.jsonl) · [All 412 groups](../../benchmarks/cms/evidence/summary.csv) · [Execution plans](../../benchmarks/cms/evidence/plans.json)

## Decision

**Move document conversion after pagination.** A ten-product Local API page at offset 99,990 took 246.58 ms at the Stage 11 baseline and 55.01 ms after the correction, a 77.7% reduction in median latency. PostgreSQL still visits the skipped entries. Stable Payload took 26.01 ms on this path. Its public list, ordinary local reads and basic writes were also faster here. The corrected local page and the original public deep page were faster than the separate Payload 4 beta observations. The prerelease results say nothing about a future stable release.

**Keep the integrity and overload controls.** The most consequential remaining results are expensive exact totals and public sorting, and rejected reads under pressure. At 500 scheduled requests/s the framework returned 70 HTTP 503s across 3,000 attempts. At 100/s after overload all 600 succeeded. A fast failure is never counted as a fast read. These short probes cannot establish sustainable production throughput. No combined score or release recommendation follows from this experiment.

## Experimental record

[Environment and source pins](../../benchmarks/cms/evidence/environment.json) and the three participant lockfiles define the installation. Stage 11 was `f1f561c3931d59b674c5a9d00b8364f482fa251e`. The correction was `fe3250b3908eb75b266c3412369d281bd471d96d`. The protocol predates final collection in `e17c7be`. Stable [Payload 3.96.0](https://github.com/payloadcms/payload/tree/bbcfa00a87a314b8dd59f37e160c7c41963993af) and [4.0.0-beta.14](https://github.com/payloadcms/payload/tree/a493e60a77e9116b29bd9ff026641f48b6184336) were resolved from [npm tags](https://registry.npmjs.org/-/package/payload/dist-tags) and upstream Git tags. Each uses its matching db-postgres adapter, GraphQL 16.11.0 and pg 8.23.1. No competitor source patches. The beta warrants a separate series given its different localization, response metadata and observed query behavior.

- **Measured environment** · Eight logical cores on an i3-10105, 6.77 GiB RAM, Ubuntu 26.04.1 WSL2. No CPU pinning or exclusive physical host. Before the extension, 5,169 MiB memory and 695 GiB disk were available. All trials were local, one participant at a time. No production service or development database participated.
- **Topology** · Node 26.13.1 production-mode processes, separate disposable databases on PostgreSQL 18.6, C locale, UTF8, TCP loopback, 128 MiB shared buffers, 4 MiB work memory, synchronous commit and fsync on. Five main pool connections per participant. aonida also has an authentication pool. A separate five-connection pg pool serves the harness. Diagnostic release storage opens another ORM only in the native probe. Connection ceilings do not imply equal active session counts.
- **Boundaries** · Compiled production modules and ordinary Content API and Payload REST handlers behind identical Node loopback listeners. The maintainer bootstrap uses the built host for dispatch and sign-in. No development servers, proxy, CDN, TLS, frontend rendering or Next admin. Authenticated calls use App methods or registered Operations with the document API, and Payload Local API with a signed-in user and access checks enabled. The harness has no public mutation endpoint. Payload schema push and initial user bootstrap occur only in setup.
- **Order and caches** · 1k, 10k, 100k in order. At each size collect the SQL diagnostic separately, then three fresh processes per participant. Rotate A/S/B, S/B/A, B/A/S, starting instead with B/S/A at 10k and rotating that list. A denotes baseline aonida, S stable Payload, B the beta. The rebuilt A ran afterwards on the same 100k fixture. OS and database caches remained warm across processes. Imports and connections start fresh. No global cache eviction, synthetic cold-disk result or application cache flush. Case order is fixed. Time drift and garbage collection can affect close results.
- **Statistics** · Validate, warm five calls, then time 40 completions per read per process including result checks. Use nearest-rank p50 and p95 within runs and median across runs. CSV includes ranges of p50, successes, errors and achieved completions/s. Raw `us` arrays are microseconds in completion order. `elapsed`, `warmMs`, `cpuMs`, `init` and `first` are milliseconds, uptime is seconds, RSS is bytes. Suppress p95 below 40 successes per trial and make no p99 claims. Small samples and three process repetitions support descriptive comparisons only. CPU includes the in-process client except in scheduled arrivals, excludes PostgreSQL and can include GC. RSS is a point sample. No implied confidence intervals.
- **Trial disposition** · Preflight corrected a rejected public JSON projection, beta Polish publication, schema setup ordering, repeated login throttling and rich text paragraph metadata. The first pressure pass stopped on a 503. Completed segments remain in the JSONL under `app-pressure-10000-1`. Only runs reaching the recovery check enter the pressure summary. Retesting counted all rejections. An initial build inherited a fixture URL rejected by the Playground guard. Clearing that input allowed the full build. The separate 1k replay installed frozen packages, generated fresh schemas and validated every participant before supplemental measurements.

## Functional equivalence matrix

Seed 17 drives padded ordinal slugs, titles and body lengths. Product 1 and the editorial graph use framework APIs. Flat products 2 through N use equivalent set-based fixture inserts followed by VACUUM ANALYZE. No historical revisions are fabricated for those rows. Synthetic text IDs in A and integer IDs in Payload, defaults, audit columns and physical widths differ. Every 17th item is rare, every fifth lacks a description, other lengths range from 20 to 469 characters. Both slug uniqueness and primary keys have indexes. Segment has no added index.

| Class | Common work and checked result | Boundary |
| --- | --- | --- |
| Authorized server | Product ID, unique slug, first match, exact count, sorted page of ten, last page, common, rare and compound filters. Compare ordered values and totals. Selected reads check title, slug and absence of description. | A refreshes authority and enters the Operation boundary. Payload checks user presence with overrideAccess false. Equal permission intent, different enforcement work. No unrestricted comparison. |
| Public | Anonymous GET by ID and sorted pages with totals, filters, selected fields, publication and locale. Draft 10 stays hidden on all three. | A returns null with 200 for hidden content, Payload returns 404. Envelope, timestamps, IDs and extra selected metadata differ. |
| Editorial | Twelve articles, English and Polish, nine published and three drafts. Shared author with a PNG metadata portrait, one to three ordered categories, one variant linked to product 1. Short and long paragraphs repeat a word 80 or 2,048 times. Hero and copy structures are checked. | Small fixed graph at every scale. A rich text and Payload JSON hold the same document. Validate A's generated paragraph ID separately. Layout is JSON on both. Native editors, media bytes and block validators are outside equivalence. |
| Relationships | Check variant product, author, three ordered categories and nested portrait. Authorized local composition uses the same explicit reads. HTTP compares A field expansion with Payload depth 0, 1 or 2. | Normalized returned values match. Payload can include extra fields. Local composition measures application fan-out separately from server expansion. |
| Website | Two parallel requests for the nested story and selected products. A Composite Query requests both in one call. | Page latency ends after both results. Composite checks representative fields and has its own envelope. No equivalent single-request claim for Payload. |
| Writes | Required title, slug, segment, optional description, changing relationships, localized drafts and publication transitions. Read back outcomes. | Revision history, trash, references, lifecycle concurrency, audit, access and transactional effects differ. Compare elapsed workflows only. |
| Reference | Direct bound SQL on each physical schema for ID, slug-only offset and filtered window count. | Omits grants, trash, history and framework projections. SQL is context, never a competing CMS result. |
| Framework-specific | Cursor, search, shared-role grants, guarded restore, releases, Jobs, Events and Workflows. | No matched guarantee established for Payload. Native bulk contracts and Payload workflow equivalence remain unverified. |

## Startup, installation and data growth

[Installation samples](../../benchmarks/cms/evidence/install.csv) use three rotating Bun 1.4.5 frozen installs into empty external projects with a warm package cache and scripts disabled. [Distribution measurements](../../benchmarks/cms/evidence/distribution) are apparent bytes. Dev workspace dependencies are excluded. Projects include their benchmark driver and differing framework requirements.

| Measurement | A | S | B |
| --- | ---: | ---: | ---: |
| Install median seconds | 0.30 | 0.12 | 0.12 |
| Installed dependency bytes | 303279554 | 129171783 | 125514727 |
| Initialization to usable signed-in API, median ms across nine starts | 2562 | 1361 | 1678 |
| First local ID ms | 12.68 | 3.09 | 4.50 |
| Two first HTTP observations ms | 31.58 / 31.77 | 26.20 / 24.56 | 26.32 / 26.20 |
| Idle RSS MiB after two seconds, median of three | 320.7 | 219.3 | 220.9 |
| 10k to 100k product preparation ms | 716 | 779 | 966 |
| 100k table / index bytes | 31629312 / 9109504 | 28524544 / 6782976 | 28524544 / 6782976 |
| 100k to 1M additional preparation ms | 5728 | 7477 | 7168 |

Initialization includes the directory guard, dynamic imports and connection setup. A checks ready and restores a session. Payload performs login. The 1k HTTP observations include a preceding local lookup and reached first HTTP success at process ages 2.76–3.64 s, 1.45 s and 1.68–1.69 s respectively. These are fresh process starts with warm filesystem caches. Same-process reinitialization and full production CLI or Next server boot are unverified. Headless Payload used distributed modules with no separate build. A single packed A consumer production build took 2.83 s with 888,216 KiB peak RSS. No cross-stack build ranking.

A's server archive measured 1,948,286 bytes and reproduced the same SHA-256. Two standalone SDK JavaScript files totaled 9,229 bytes, with 2,684 gzip bytes for the main file. The Playground dashboard build contained 58 JS files totaling 6,271,059 bytes across all chunks. Neither the archive nor all chunks represents initial browser delivery. Beta installation included a 0.47 s run.

## Authorized local reads

Median ms at 100k. A′ is the rebuilt framework. The raw series preserve all runs, including slow ones.

| Case | A | S | B | A′ |
| --- | ---: | ---: | ---: | ---: |
| ID | 4.339 | 1.364 | 1.423 | 4.815 |
| Unique slug | 4.974 | 1.853 | 2.183 | 4.742 |
| First by filter | 4.842 | 1.821 | 1.859 | 4.489 |
| First page | 14.123 | 5.978 | 6.553 | 13.099 |
| Two selected fields | 13.784 | 5.717 | 5.601 | 13.525 |
| Count | 13.685 | 5.408 | 4.873 | 12.427 |
| Rare segment | 15.898 | 11.804 | 12.517 | 16.256 |
| Last page | 246.579 | 26.013 | 172.919 | 55.006 |
| English draft | 7.895 | 1.981 | 1.915 | 7.843 |
| Polish publication | 5.318 | 1.729 | 1.606 | 5.120 |

At 1k and 10k the same last-page medians were 8.84 and 33.28 ms for A, 2.00 and 3.89 for S, 4.38 and 19.05 for B. At 100k common-segment reads took 17.78 / 13.35 / 14.39 ms and compound matches took 5.53 / 1.73 / 2.15 ms. The supplemental probes use three warmups and 40 measured calls in one process. The 1M extension uses ten measured calls per case in independent clones. Common matches took 96.43 / 65.94 / 68.79 ms, last unique matches 5.50 / 1.47 / 2.15 ms and SQL offset 51.43 / 50.88 / 52.52 ms. Only these and the compound filter were exercised at 1M.

Three additional 1k trials checked the whole Polish structured and rich document at 8.18 / 2.03 / 1.98 ms, with author at 11.44 / 2.84 / 3.39, with parallel category reads at 13.02 / 3.40 / 4.46, and with a further portrait read at 15.28 / 3.89 / 5.32. Each participant did the same explicit 1, 2, 5 or 6 calls.

## Public HTTP

At 100k each entry is p50 / p95 in ms across three runs. All 120 measurements per cell succeeded. The HTTP planner is distinct from the corrected Local API path.

| Case | A | S | B | A′ |
| --- | ---: | ---: | ---: | ---: |
| ID | 4.26 / 6.17 | 2.24 / 3.35 | 2.79 / 4.09 | 4.17 / 5.37 |
| First page | 33.49 / 37.23 | 7.25 / 7.76 | 8.07 / 9.56 | 32.16 / 36.23 |
| Rare segment | 25.83 / 30.89 | 13.25 / 14.63 | 13.82 / 17.30 | 24.14 / 30.23 |
| Last page | 93.72 / 110.47 | 26.39 / 31.47 | 171.08 / 190.01 | 91.85 / 101.55 |
| Selected page | 31.08 / 37.30 | 7.11 / 8.53 | 7.57 / 8.82 | 30.50 / 34.62 |
| Localized rich story | 4.66 / 6.82 | 2.98 / 4.06 | 3.55 / 4.71 | 4.32 / 6.14 |
| Author and categories | 5.18 / 6.44 | 4.64 / 5.86 | 6.46 / 9.40 | 5.12 / 6.00 |
| Plus portrait | 5.80 / 8.05 | 5.56 / 7.17 | 7.07 / 8.19 | 5.48 / 7.59 |
| Story and selected page together | 31.28 / 35.66 | 8.48 / 11.56 | 8.15 / 9.71 | 31.35 / 35.61 |

A Composite Query took 33.20 / 38.17 ms and 13,088 bytes. Two parallel calls took 13,066 bytes. The single call saved a round trip but showed no latency benefit here. Small differences between A and stable for nested stories are inconclusive. The additional variant expansion in the handler without sockets took 3.83 / 2.32 / 3.30 ms and short rich content took 3.37 / 2.10 / 2.75 ms in A/S/B order.

At one client, the ID read delivered 223 / 408 / 342 successful responses/s, with 154 / 197 / 287 uncompressed body bytes, 3.55 / 3.27 / 3.73 process CPU ms per success and 327 / 224 / 184 MiB RSS. Selected fields reduced A's first-page body from 2,160 to 536 bytes while retaining an exact count. The CSV includes resource results per workload. Empty cells mean unmeasured or insufficient samples.

## Mutations and publication

Each process began on a fresh clone of the 100k fixture. Three trials in A/S/B order used one initial observation then 20 samples per case. A separate slug per iteration prevents collisions. History grows inside each trial. Timers exclude setup, version acquisition and readback. Product writes are the simpler case. The editorial lifecycle includes validation, reference updates and the framework's own durable records. No optional consumer audit plugin or external delivery was added. Payload also persists article versions. Restoring a guarded locale revision was qualified only on A.

| Median ms | A | S | B |
| --- | ---: | ---: | ---: |
| Create product | 8.41 | 3.85 | 6.97 |
| Single / multiple fields | 9.63 / 9.21 | 5.60 / 5.25 | 10.94 / 11.14 |
| Delete from visible results | 16.43 | 5.58 | 8.28 |
| Create draft | 19.57 | 9.21 | 9.42 |
| Localized draft save | 20.59 | 11.24 | 11.12 |
| Replace structure / ordered references | 20.24 / 16.24 | 10.68 / 10.70 | 10.89 / 11.11 |
| Publish / unpublish | 30.72 / 31.46 | 15.27 / 14.76 | 17.16 / 16.24 |
| Restore draft from revision | 22.78 | — | — |
| Ten independent updates | 34.99 | 21.94 | 53.25 |
| One update and nine reads | 16.88 | 6.75 | 14.68 |

A had lower observed update medians than B. The table cannot isolate the cost of each guarantee. Ten-way same-key attempts took 24.84 / 25.79 / 134.78 ms per group. **Not comparable** · A rejected 498 of 600 timed updates with REFERENCE_BUSY. Both Payload participants completed all writes. The check verifies the final value belongs to a successful writer. It does not infer a deterministic winner. CSV successes here count completed groups. Individual A conflicts are in `contendedConflicts`, excluding the first warm group. Independent groups check every key. No bulk atomicity is inferred.

A separate 40-iteration trial saved a draft, verified the previous anonymous value, raced publication with three reads accepting only the old or new value and verified the final edition. This complete cycle took 81.09 / 37.75 / 41.86 ms. No incorrect edition was observed.

## SQL, profiles and correction

[Plan inputs](../../benchmarks/cms/plans.sql) use EXPLAIN ANALYZE with buffers on disposable fixtures. Diagnostic processes reset pg_stat_statements only on the private cluster between operations. The extension remained loaded for all runs. V8 sampling and connection polling ran separately. Statement totals include framework transactions and access work. One diagnostic execution per shape supports structural interpretation, not percentile estimates.

- Direct SQL at 100k took 0.42 / 0.49 / 0.41 ms by ID, 5.84 / 5.94 / 5.91 ms for ten slugs at the end, and 12.92 / 12.86 / 12.88 ms for rare rows with window count. The reference slug lookup used an index scan on each. A's rare query examined 100,000 rows, filtered out 94,118 and sorted after counting 5,882. Its slug-only offset used an index-only scan over all 100,000. Planning in the stored plans took 0.05–0.55 ms. Differences in query shape make subtraction an unreliable estimate of framework CPU.
- A's deep page statement grew from about 2.5 to 29.7 to 235.7 ms at the three scales. The original projection evaluated row JSON for discarded rows. The paired plan kept the same trash anti-join, incremental ordering and 100k index entries, but moved conversion outside the limited page. Shared hits were 6,158 and 6,161. Execution fell from 275.89 to 67.98 ms in the plan exercise and to 41.89 ms in the rebuilt statement diagnostic. A′ repeats the order outside the subquery for deterministic ties. The change only wraps unlocalized positive offsets. Existing parameter binding, visibility and exact-value conversion remain in place.
- End to end, deep page p50 ranges moved from 239.40–251.76 to 54.33–57.11 ms and median p95 from 262.62 to 60.44 ms. Throughput rose from 4.02 to 17.92/s. Other cases were mixed. Rare p95 worsened from 18.62 to 31.06 ms and ID p50 increased by 0.48 ms. Neither path uses the new offset subquery. No general speedup is inferred.
- Count used to hydrate a page of one and fetch locale state even for an unlocalized model. It now requests only the filtered total, and unlocalized finds skip the locale lookup. Count went from 11 to 9 statements and list from 11 to 10. The isolated data path issues one and two respectively. Payload issued one and two overall in both versions. A's published localized / expanded / nested probes used 7 / 7 / 7 statements, S used 1 / 3 / 4 and B used 2 / 4 / 5. These small graphs do not establish absence of N+1 behavior for arbitrary cardinality.
- The separate A public deep query wrote 4,027 temporary blocks before and 4,028 after. Its ordering and count plan remains costly. Any index or query change must match public collation, tie breaking, filters and visibility. No schema change is justified across arbitrary consumer fields by this fixture alone. Exact totals still scale with visible rows. Prefer cursor navigation where totals are unnecessary.
- Under 25 clients doing 200 local lists, V8 recorded 225 of 747 and 237 of 807 samples idle. Heap snapshots of used bytes around the loops moved from 181 to 193 MB and 187 to 136 MB. Sampling at roughly 10 ms found at most eight other database sessions and no lock wait. Oldest observed transaction ages reached 19.88 and 34.57 ms. These are sampled ages, not durations. Client pool acquisition was not instrumented separately. No leak, specific pool wait or single JavaScript hotspot can be established. A fixture-only JSON stringify including object creation took 0.009 ms.

## Load, queueing and recovery

Closed-loop HTTP ID probes at 10k recorded successful responses/s below. Each level had five warmups then max(150, 4 × concurrency) attempts. A single sweep per participant is sensitive to burst timing. Latencies exclude rejected requests. The closed loop omits arrivals while clients wait.

| Clients | A | A successes | S | B |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 241 | 150/150 | 471 | 397 |
| 5 | 453 | 150/150 | 765 | 639 |
| 10 | 360 | 83/150 | 985 | 766 |
| 25 | 189 | 18/150 | 1062 | 931 |
| 50 | 103 | 13/200 | 1293 | 895 |
| 100 | 65 | 13/400 | 1199 | 770 |

The Content API admits eight in-flight requests. It returned 503 under pressure. S and B completed every closed-loop attempt. At 100 clients p50 was 180 / 87 / 126 ms. Local lists reached 509 / 1589 / 987 per second at 100 clients. The post-load ID probe passed 100/100 on each. These observations show queueing and admission effects. They do not prove a specific CPU or pool ceiling.

**Scheduled arrivals** · On fresh 1k fixtures a separate Node process timed from scheduled arrival through body validation, including scheduling lag. Two rounds ran in opposite order. Each rate had ten warmups and three seconds of offered work with a 10 s timeout and 100 in-flight client ceiling. The trivial endpoint served all 6,000 per participant at 1,000/s. Heavy-run p95 scheduling lag stayed below 1.7 ms. Successful p50 / p95 and misses are measured across the two trials.

| Offered/s | A ms | S ms | B ms | Misses across both trials |
| ---: | ---: | ---: | ---: | --- |
| 100 | 5.18 / 7.09 | 2.95 / 3.88 | 3.55 / 4.42 | None |
| 500 | 7.30 / 20.75 | 2.58 / 4.74 | 3.08 / 9.57 | A 70/3000 HTTP 503 |
| 1000 | 17.55 / 29.40 | 3.05 / 15.01 | 97.16 / 123.67 | A 3043/6000 HTTP 503, B 335/6000 client cap |
| 100 recovery | 4.66 / 6.20 | 2.78 / 3.50 | 3.15 / 3.89 | None |

At 1,000/s effective successful rates were 491 / 999 / 931 per second. B hit the client ceiling. Those arrivals never reached the server. No network timeout threshold or long-duration capacity was established. Server process CPU used roughly 3.2 / 2.9 / 3.6 seconds over a heavy window including client launch and warmup. This allows multiple threads. Host-wide CPU and database CPU attribution remain unverified.

## Framework probes and limits

A only, median ms. The authorized no-op Operation took 3.70. Two invited non-admin principals reading with a shared role took 5.80 together. A cursor page after ten products took 21.08. Search for Books across three categories took 8.33. These include different work and cannot isolate a pure authorization cost.

The native clone used one initial sample then ten iterations per path, with five starts per iteration. A transaction-bound hook update took 37.64. One-entry draft Content Release persistence took 2.28 via the internal storage adapter. Full release application was not measured. Job enqueue / processing took 2.69 / 10.64. Two-job Batch / Chain through drain took 24.38 / 31.14. A scheduler tick with a forced due time took 11.82. Durable event emission / Outbox processing took 2.49 / 9.75 with a waiting workflow and no external network delivery.

Workflow admission took 9.41. Draining a transactional checkpoint took 58.79, parallel branches 65.27, compensation 86.20, reaching a durable wait 29.09 and resuming 49.30. A simulated unavailable external response reached reconciliation in 30.35. Recording a committed decision with fixture evidence took 13.80 before final drain. Terminal states and outputs were verified. These probes exclude idle wait duration and arbitrary external effect costs. Preserve [Stage 09 semantics](workflow-qualification.md), [Stage 10 release obligations](security-assurance.md) and [Stage 11 operational limits](reliability-resilience.md). Hosted capacity and failure behavior remain Stage 15 work.

## Verification and reproduction

Use the [isolated recipe](../../benchmarks/cms/README.md) to reproduce collection. To review the evidence without running a database, use the commands below from the repository root.

```bash
out=$(mktemp -d)
python3 benchmarks/cms/report.py benchmarks/cms/evidence/samples.jsonl "$out"
cmp "$out/summary.csv" benchmarks/cms/evidence/summary.csv
```

For regression checks, install the frozen workspace, build and set only AONIDA_TEST_POSTGRES_ADMIN_URL to a disposable local cluster's explicit admin URL. Clear DATABASE_URL and ambient PGHOST, PGPORT and PGDATABASE before running tests. Do not reuse the measurement cluster during timed work.

```bash
bun install --ignore-scripts --frozen-lockfile
bun run check:dependencies
bun run check:ci
node_modules/.bin/vp test --maxWorkers=1 packages/aonida/src/database/postgres/document-page.test.ts packages/aonida/postgres-test/content.test.ts
bun run --filter aonida test:postgres
(cd apps/playground && bun run persistence:check)
```

**Verified** · Before correction the count test observed three queries instead of one and both compiler fixtures attempted an unwanted locale read. All three passed after correction. The tests enforce a single filtered count, two queries for an unlocalized list, exclusion of deleted records, tie ordering and JSON conversion above the page boundary. Six focused suites passed 18 tests. The frozen gate built 14 tasks and passed 414 offline tests. Three lifecycle, access and translation suites passed 22 tests. Test selections overlap. The packed consumer matched the archive and passed installed type checks and the [Orders and Chromium checks](../../examples/orders/README.md) including revocation, transaction rollback, durable delivery and denied timeline access. The Playground persistence probe initially targeted a missing relation with ambient PostgreSQL settings. It passed with only the isolated admin URL.

The full PostgreSQL run first passed 144/145. The registered-owner Redirects case raised OWNER_SCHEMA_BOUNDARY_VIOLATION. It passed in isolation and all 145 tests across 36 suites passed in a clean rerun. No code change or relaxation of the owner check intervened. The initial trigger remains unknown.

**Failed on both revisions** · Running `bun run schema:check` in apps/playground against its frozen history reports 111 pending reference and media transfer statements. Stage 11 and A′ produced byte-identical diagnostics. In a separate empty disposable fixture, applying that plan transactionally and repeating diffSchema yielded zero statements. Reproduce the second diff using the transactional loop in [reference-pairs.test.ts](../../packages/aonida/postgres-test/reference-pairs.test.ts) on the plan from [schema-check.ts](../../apps/playground/scripts/schema-check.ts). This does not qualify existing user data for a schema transfer. Preserve the [explicit reconciliation requirement](../aonida/migrations.md#reference-migration). The page correction requires no migration. No migration files or schema checks were changed.

**Limits** · This is a local engineering comparison. No independent human review, production profiling, repeated long soak, cold-disk measurement, matched frontend build, equivalent native bulk or external provider qualification was performed. No estimates substitute for missing measurements. The delivery PR records hosted checks and integration.
