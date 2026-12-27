# Framework cache architecture

## Stage 15.6.7.B · Native local SQLite

[Configuration, topology and recovery](../aonida/caching.md#sqlite-on-one-host). The same Awilix App singleton opens one lazy native connection through the binary provider binding. Node 26.13.1 and Bun 1.4.5 both reported SQLite 3.54.1. No fallback addon is needed. The App resolves signing material before constructing scoped keys. A private sidecar preserves the random key between restarts unless an explicit deployment identity is supplied.

The [Open Mercato provider](https://github.com/open-mercato/open-mercato/blob/5352ce24b9fd0fae18d9de21333beee1df5d7e21/packages/cache-provider-sqlite/src/index.ts) uses WAL, NORMAL and indexed expiry. Aonida retains its existing signed generation journals and witnesses instead of reverse tag rows. The strict WITHOUT ROWID table uses (namespace, key) as its primary key, BLOB payload and indexed integer expiration. Initialization publishes a closed, initialized file by exclusive hard link. Open checks application ID, format version 1, 4096-byte pages and schema before enabling WAL. No automatic migration or repair.

One prepared statement reads payload and journal. A miss with an existing journal adds a conditional witness and publication. Insert can reclaim an expired slot. Update requires live byte-for-byte evidence. No write transaction spans a callback. One indexed sweep per four mutation attempts removes up to four expired rows, including abandoned generations. The 16384-page cap bounds the main database. WAL starts automatic checkpoints at 256 pages with a 4 MiB journal size target after reuse. At 16 MiB the writer requests a truncating checkpoint and falls back on contention. These are thresholds, not a filesystem quota. The busy wait is at most 3 ms per lock wait or the configured timeout if smaller. A promise deadline cannot preempt synchronous file I/O. See [SQLite WAL](https://sqlite.org/wal.html) and [PRAGMAs](https://sqlite.org/pragma.html).

### Focused local comparison

Node, loopback PostgreSQL, 100000 synthetic orders. 50 timed operations per cell, milliseconds as median / p95. Warm results were primed. Cold keys used a trivial loader. Mixed invalidated one tag every fifth operation. Disabled executes the original loader. Runs were sequential on a shared host. Small timing differences do not establish a provider ranking.

| Store | Indexed lookup | Order aggregate | Warm trivial | Cold trivial | Tag | Clear | Mixed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| off | 0.507 / 1.001 | 8.394 / 11.001 | 0.004 / 0.082 | 0.004 / 0.019 | 0.004 / 0.080 | 0.000 / 0.004 | 0.007 / 0.070 |
| memory | 0.155 / 0.397 | 0.108 / 0.188 | 0.073 / 0.225 | 0.230 / 0.543 | 0.102 / 0.261 | 0.040 / 0.200 | 0.098 / 0.290 |
| sqlite | 0.075 / 0.252 | 0.128 / 0.210 | 0.069 / 0.153 | 0.524 / 1.027 | 0.129 / 0.452 | 0.270 / 0.572 | 0.270 / 1.092 |
| postgres | 1.180 / 1.607 | 1.001 / 1.336 | 0.773 / 1.253 | 2.767 / 3.648 | 1.570 / 2.311 | 1.506 / 2.515 | 1.055 / 3.199 |
| redis | 0.345 / 0.993 | 0.368 / 0.987 | 0.409 / 0.886 | 1.019 / 2.215 | 0.579 / 1.551 | 0.592 / 1.585 | 0.637 / 1.512 |
| valkey | 0.499 / 0.944 | 0.396 / 0.893 | 0.598 / 1.100 | 0.902 / 1.929 | 0.731 / 1.444 | 0.838 / 1.447 | 0.653 / 1.912 |

Across 50 warm aggregates SQLite avoided all 50 measured PostgreSQL statements and callbacks. Memory, Redis and Valkey also used zero SQL. PostgreSQL cache used 50 provider statements. Eight simultaneous cold requests with a delayed loader made one aggregate per enabled App versus eight when disabled. Independent Node and Bun pairs exercised shared reads, concurrent writes, delayed fills after delete, tag change and clear, shutdown and WAL recovery after killing a writer during an uncommitted delete. No cross-process single-flight guarantee.

For 400 repeated 110-product catalogs, plain / automatic BLOB totals were 6857200 / 213418 bytes. Closed database files used 7090176 / 393216 bytes. Active WAL files were 1104192 / 1067112 bytes. Process CPU was 252 / 187 ms and observed RSS growth 20.2 / 16.6 MB. Median scheduled immediate delay across eight writes was 4.12 / 3.13 ms. Reopen plus first verified read took 0.97 / 0.89 ms median over 40 trials. GC, OS caching and host load affect these observations.

A 240000-byte fixture reached SQLITE_FULL after 276 entries. Reopen, cleanup and one small write after expiry reused space and left 236 free pages without shrinking the file. Reducing the sweep from 32 to four rows lowered this individual observation from 31.2 to 4.1 ms. A pinned reader delayed checkpoints until the WAL pressure guard bypassed writes. Both runtimes resumed after the reader exited and backoff elapsed. Power loss, network filesystems and production contention remain unqualified.

## Stage 15.6.7.A · Signed binary storage

The coordinator uses one internal codec for result envelopes. Memory and Redis advertise a versioned binary opener on their factory function. Direct text stores and decorators retain the string contract. Metadata journals and short-lived fill witnesses remain plain and signed so older writers can still advance generations. PostgreSQL keeps its existing unlogged table and extended-storage text column. No migration or compression setting is required.

The plain layout remains the 43 ASCII bytes of the key-bound HMAC followed by JSON. Binary uses the same signature width over the key and **all** stored body bytes, including a non-UTF-8 discriminator (FF for Zstd, FE for Gzip) and native frame. Compare-and-swap always receives the original stored representation. Redis reads binary ranges in the existing command or paired script. No extra lookup is needed. Memory retains one exactly sized buffer for a compressed value. A reader that cannot verify or inflate a binary result bypasses publication to that slot. The logical admission limit includes the signature and the native output bound subtracts its size. Decoding also requires valid UTF-8. Capability detection probes round trips and rejection of over-limit output once per loaded codec implementation.

### Local observations

Synthetic public catalog of 110 similarly described products, Node 26.13.1 on loopback. Medians in milliseconds for 80 warm reads and 80 distinct cold keys per mode, with an initialized journal. These are local observations with variable CPU and network costs.

| Store | Warm plain / auto | Cold plain / auto | Complete entry bytes plain / auto |
| --- | --- | --- | --- |
| Memory | 0.243 / 0.243 | 0.495 / 0.779 | Same envelope format as Redis |
| Redis 8.0.5 | 0.802 / 0.548 | 1.924 / 1.331 | 17143 / 534 |
| Valkey 9.0.6 | 0.498 / 0.421 | 1.193 / 1.630 | 17143 / 534 |

Redis and Valkey reported 20632 / 792 and 20640 / 800 bytes of server memory per key respectively. Their separate journals were 117 bytes of payload. PostgreSQL stored 17143 bytes of text in 860 column bytes using pglz. Its 117-byte journal stayed uncompressed. These figures exclude indexes and transport framing. Warm application hits still use one paired read and zero SQL for Memory or RESP, one statement for PostgreSQL. A witnessed cold fill adds two conditional writes. Strict Content validation remains separate.

With a 1 MiB Memory budget and 5000 entry ceiling, 1800 distinct catalog writes retained 60 plain or 1652 compressed results plus a journal. Process CPU rose from 652 to 778 ms. Observed GC time rose from 32 to 44 ms. Heap, external allocations and RSS vary with collection timing. Eight back-to-back synchronous native Zstd encodes delayed a scheduled immediate by a median 0.18 ms for 16 KiB inputs and 9.54 ms near 1 MiB. Asynchronous submission measured 0.65 and 5.38 ms respectively. The synchronous path keeps ordinary operations simple and bounded. Profile large bursts separately and consider the opt-out. No production throughput or cloud cost conclusion follows.

## Stage 15.6.7 · Implementation decisions

[Public API, examples and operations](../aonida/caching.md). The paths below are relative to `packages/aonida/src` unless noted.

| Decision | Owner and boundary |
| --- | --- |
| REUSE | `providers/cache/coordinator.ts#createCacheCoordinator` owns admission, provider opening, deadlines, backoff, integrity, exact version comparison, coalescing and disposal. `packages/modules/content/public/cache.ts#readDependencies` retains strict eligibility. PostgreSQL epochs, version stripes, locale evidence and HTTP validators are unchanged. |
| EXTEND | `providers/cache/{memory,postgres,redis}.ts` add payload and journal reads in one operation. PostgreSQL uses the existing result slots. `database/postgres/owned-pool.ts#poolBinding` shares a matching native pool without transferring ownership. Redis and Valkey use the existing lazy client. |
| CONSOLIDATE | `application/app-services.ts#assembleAppServices` uses one Awilix singleton for strict and application work. `application/module-lifecycle.ts#scopedApp` binds a facade by owner, including setup and services. No module registry changes. Management OpenAPI serialization uses one coordinator-owned immutable string. |
| IMPLEMENT | `providers/cache/application.ts#applicationCaching` controls plain JSON admission, scoped tags, TTL, flight identity, conditional publication and diagnostics. `execution/scope.ts`, `execution/transaction.ts` and `database/postgres/orm/index.ts#databaseOf` protect managed scopes and transactions including retained async callbacks. |
| RETAIN SEPARATELY | Snapshot memoization cannot outlive its transaction. Account, role and team evidence, request identity, bounded static grant reuse, session and credential admission retain their existing lifetimes. Dynamic policy checks must run. Media thumbnails are binary, access-checked and locally bounded. Compiled model, localization and search metadata already belong to an App or snapshot. |
| DEFER | Remote caching of cheap lookups, personal Dashboard data and feature or schema decisions lacks a cost or equivalence case. No extra stores, automatic query interception, distributed locks or bulk API. At-rest envelope encryption still requires key management and rotation. Integrity alone provides no confidentiality. |

### Why these boundaries

The supplied Open Mercato study and pinned [service](https://github.com/open-mercato/open-mercato/blob/5352ce24b9fd0fae18d9de21333beee1df5d7e21/packages/cache/src/service.ts), [provider kit](https://github.com/open-mercato/open-mercato/blob/5352ce24b9fd0fae18d9de21333beee1df5d7e21/packages/cache-provider-kit/src/index.ts) and [example](https://github.com/open-mercato/open-mercato/blob/5352ce24b9fd0fae18d9de21333beee1df5d7e21/packages/create-app/template/src/modules/example/lib/todoSummaryCache.ts) informed the common contract, scoped identity, explicit bypass and provider tests. The selected paths still matched at upstream 1f5bffc99c. The measured duplicate COUNT work, late unconditional fills and tag fan-out motivated the following protocol.

1. Read the signed payload and owner journal. A generation combines a random epoch and the highest relevant key or tag sequence. Only matching unexpired payloads qualify. Shared deployment identity uses the namespace and secret. Separate private owners use disjoint keyed digests.
2. Join only a compatible local flight. On an empty or invalid slot a leader first conditionally installs a unique 30-second witness. This also handles a slot becoming empty again after eviction. A witness is never a hit. It does not prevent independent work on another replica. Publish by comparing the exact prior bytes, including a nonce. Losing that comparison discards the write. A completed invalidation also makes any delayed old generation unreadable.
3. For delete or any-tag invalidation advance the bounded signed journal with up to eight conditional attempts. Clear replaces the epoch. Contention, loss or size pressure can reduce reuse. This avoids reverse indexes and scanning the entire store. Shared storage must provide read-after-write visibility. Rotate deployment identity after a rollback or replica promotion that could resurrect an earlier journal.
4. A custom store needs atomic `replace` against the exact prior payload or absence, expiry, bounded reads and safe close. Optional `pair` reads payload before metadata. Otherwise the coordinator performs two reads. Generic publication never falls back to unconditional set. Verify using `packages/aonida/postgres-test/framework-cache.test.ts` and the provider unit suite.

PostgreSQL uses an unlogged disposable table, reducing payload WAL. Large values can still spill to TOAST. Misses write a witness and a result. Identical sets retain the old expiry. Invalidations update one journal, so high write rates can concentrate contention, create dead tuples and consume shared pool slots. Monitor vacuum, table size, expiry cleanup and connection waits. Prefer direct reads for low reuse.

### Local qualification

50 timed samples per cell, loopback, a 100,000-row orders table, warm statement and result paths. Times in ms are median / p95. Cold uses distinct trivial keys after journal initialization. Provider operations count contract calls, not wire packets. SQL counts use PostgreSQL statement statistics. The benchmark exercised the coordinator directly. The App tests exercised pool sharing, isolation and disposal.

| Provider | Indexed lookup | Order summary | Warm trivial | Cold trivial | One tag | Warm SQL / provider calls |
| --- | --- | --- | --- | --- | --- | --- |
| Off | 0.53 / 1.03 | 8.71 / 11.71 | 0.002 / 0.009 | 0.002 / 0.008 | bypass | 1 for database work / 0 |
| Memory | 0.08 / 0.37 | 0.12 / 0.34 | 0.10 / 0.44 | 0.29 / 0.51 | 0.10 / 0.33 | 0 / 1 |
| PostgreSQL | 1.44 / 2.57 | 1.32 / 2.28 | 1.20 / 1.96 | 4.18 / 7.71 | 2.29 / 4.12 | 1 / 1 |
| Redis | 0.60 / 1.67 | 0.51 / 1.21 | 0.36 / 1.04 | 2.07 / 2.88 | 1.02 / 2.90 | 0 / 1 |
| Valkey | 0.94 / 1.70 | 0.64 / 1.52 | 0.94 / 1.58 | 2.67 / 5.88 | 0.83 / 2.71 | 0 / 1 |

Every enabled warm series skipped all 50 callbacks. Cold misses used three provider operations, tag invalidation two. For PostgreSQL each was one statement. Eight simultaneous cold readers with a 25 ms loader delay ran one aggregate per enabled App versus eight with storage off. A second Node process saw and invalidated each shared result. Memory retained about 16.8 kB of keys and values after the series, excluding heap overhead. A refused Redis connection took 3.87 ms once and the following 50 callbacks made zero provider calls during backoff. The build-constant Management JSON was 281,585 bytes. Median rendering took 5.71 ms versus under 0.01 ms for local string reuse before HTTP. These observations exclude production distributions, prolonged outages and failover. Historical F8 and external qualification remain unchanged.

## Stage 15.4 · Published Content cache

## Current implementation through 15.4.7

PostgreSQL reserves a free version stripe without waiting for another cache writer. The transaction advances each affected resource once. A single validation statement checks primary status, layout, trigger coverage, epoch and ordered sums of counters. The [operator procedure](../aonida/caching.md) covers recovery and provider configuration.

Framework coordinates bounded provider access, admission, flights and signed envelopes. Content supplies the canonical query identity, authorization boundary and dependency closure. The physical key stays stable across writes within an epoch. Flights include the exact vector. Live equal entries are reused without refreshing expiry. A stale fill compares the exact prior envelope atomically before replacing it. Unsupported dependencies bypass storage. HTTP validators are generated after authorization and validation. Management edits use a separate locked document revision.

## Historical baseline

Decision for the private baseline `b989b19` (PR #56). [Configuration and operations](../aonida/caching.md) ship with the package. PostgreSQL remains necessary on hits. The primary target is repeated, relatively expensive public collection and count queries.

## Evidence behind the design

Official documentation snapshots consulted 2026-12-19. These are design comparisons. We did not test another framework's transaction isolation or benchmark its runtime.

- [Medusa Redis caching provider](https://docs.medusajs.com/resources/infrastructure-modules/caching/providers/redis) tracks cache tags with Redis versions and supports expiry. Here losing a provider key must never undo a content invalidation. The authoritative generation lives with the write.
- [Open Mercato](https://docs.openmercato.com/architecture/cache-providers) uses a deployment-selected strategy behind a common container service. [Vendure](https://docs.vendure.io/current/core/developer-guide/cache) offers cache plugins and [tag invalidation](https://docs.vendure.io/current/core/reference/typescript-api/cache/cache-strategy). We reuse the App provider configuration and keep deployment identity explicit. No second container or mandatory network service.
- [Laravel 13](https://laravel.com/php/docs/cache/usage) distinguishes request or job memoization, shared stores, failover and store-specific tags. Its [repository](https://github.com/laravel/framework/blob/13.x/src/Illuminate/Cache/Repository.php) also separates the store and retrieval callback. Composite Content already memoizes matching reads within a snapshot. Preserve that boundary.
- PostgreSQL 18 [statement triggers](https://www.postgresql.org/docs/18/trigger-definition.html) share the outer transaction. [NOTIFY](https://www.postgresql.org/docs/18/sql-notify.html) requires listening sessions. [Redis tracking](https://redis.io/docs/latest/develop/clients/client-side-caching/) must handle disconnects. Neither solves missed external database writes. [Valkey SET](https://valkey.io/commands/set/) supports PX. The optional [ioredis](https://github.com/redis/ioredis) client already shipped at 6.1.1. No dependency was added.

## Scope and defaults

Omit `providers.cache` by default. After explicit preparation, `memoryCache()` gives each App a private LRU with 1,024 entries, 16 MiB of keys and retained payloads, 256 KiB per envelope, a 15 minute TTL with up to 10% downward jitter and a 50 ms provider timeout. Closing the App clears the store and timer. The [consumer guide](../aonida/caching.md) includes setup, privileges, shared identity, custom provider lifecycle and recovery. Each provider opens a store with bounded get, expiring set, close and optional usage reporting.

Only anonymous published Content reads qualify. Eligible operations are find, findOne, findById, single and count with supported fields, filters, sorts, projections and page pagination. Empty lists and zero counts can be reused. Null results and exceptions are never stored. Skip drafts, revisions, previews, scoped grants, policy-dependent models, composites, search, cursor pagination, ranking, hierarchy, paths, uploads, structured fields and unsupported dependencies. Local API, editing, sessions and Management responses stay outside this cache. Remote MCP restrictions are unchanged.

## Read and write contract

- `2fc1ed4` provisions a separate registry explicitly, without modifying applied history or the source–target reference design. Installation maps document and localized backing records and direct reference pairs including ordered views to source models. Trash and localization registry changes invalidate all. The read checks layout, model sentinels and registered trigger identities and enablement. Only trusted DDL administrators may change these objects. Provision again with traffic stopped after restore or DDL. Backups and clones can copy version tokens.
- AFTER statement triggers cover inserts, updates, deletes and truncations, regardless of Local API, worker, release, import, restore or SQL origin. Draft-only history is never read. Current-table writes may conservatively invalidate even without a visible change. Each model gets a fresh installation UUID and up to 32 slots keyed by full transaction ID modulo 32. The first change per transaction and model assigns a new random UUID. Savepoints and rollback preserve committed tokens. Compare the entire ordered vector. A single counter would concentrate unrelated writes on one row. A maximum sequence value can miss a late commit. Slots still permit lock collisions and contention. UUID non-reuse is probabilistic. Privileged replication, disabled triggers, custom database policies, divergent replicas and direct registry changes are outside the contract.
- `53f8465` retains planner validation, grants, admission, deadlines, snapshot reads, projection and response limits. Eligible projections and filters contribute referenced models via the public field usage walk. Scalar and direct relationship operations use a canonical plan including operation, identities, fields, access metadata, locale, pagination, order, filters and expansion. Omitted locale depends on the global version. Module routing is bound by the installation layout. `7eb72f2` copies validated membership lists after a regression showed mutation of an input array changed a previously planned filter.
- A hit represents the committed state at validation. A miss reads a later consistent snapshot and verifies the vector again before filling. A concurrent commit can make the original result historical for its caller. The old key cannot address the new generation, even when the provider write completes late. Transaction-bound lookups bypass. Same-generation requests can coalesce inside the existing eight active slots. Followers respect their own deadline and signal. Failed leaders release followers to authoritative reads. Neither failed validation nor an outage serves stale data.
- There is no local freshness window. The last 128 observed dependency groups count changes only. A single batched primary lookup reconciles every eligible request including after restart. Delayed, missing, duplicate or reordered notifications have no effect because none participate. Existing outbox and webhooks retain downstream responsibilities. No new transport, listener, worker or distributed lock.
- `9297cec` supports standalone Redis and Valkey. Versioned HMAC keys include the namespace and a digest of plan and generation. A second HMAC binds payload and expiry to the key. Private memory instances generate independent secrets. Signed data is readable by the operator. Remote reads request at most the entry limit plus one byte. One lazy connection per App, no offline queue or automatic replay. Provider work is bounded and abandoned on timeout. A validation wait is limited to 250 ms and the remaining request budget. A timeout does not cancel already submitted SQL or arbitrary custom provider work. Configure database resource limits and monitor pending work. A cache outage does not change write behavior. Losing database trigger privileges can abort writes.

## Reproduction and measurements

Use a reserved PostgreSQL 18.7 loopback cluster with `pg_stat_statements` preloaded, the disposable admin URL described in [quality gates](../quality-gates.md) and a separate empty Redis via `AONIDA_CACHE_REDIS_URL`. Build first. Run sequentially.

```sh
for size in 1000 10000 100000; do
  for mode in disabled memory redis multi; do
    PROFILE=cache CACHE="$mode" DOCUMENTS="$size" SAMPLES=20 \
      bun packages/aonida/scripts/database-profile.ts > "$mode-$size.jsonl"
  done
done
```

The before series used the public request fixture in `3b406ad` on unmodified Stage 15.3 runtime. `f647a9d` adds modes, paired target writes, validation and refresh samples. Seed 1534, three locales, shared fields, published and working state, ten ordered links, four clients for hot reads. Redis 8.0.5 on loopback. Multi alternates two App instances in one process with separate pools sharing Redis. Each case checks results against the initial response. Warm list with exact total, 25 rows. Cells give median / nearest-rank p95 milliseconds then completed requests per second, including comparison overhead. Twenty samples support only descriptive tails. No p99 or capacity claim.

| Documents | Disabled | Memory | Redis | Multi |
| --- | --- | --- | --- | --- |
| 1,000 | 6.24 / 7.54 · 155 | 1.48 / 2.08 · 633 | 1.70 / 1.91 · 603 | 1.61 / 1.86 · 614 |
| 10,000 | 19.08 / 28.55 · 46 | 1.41 / 1.87 · 701 | 1.85 / 2.33 · 526 | 1.67 / 2.95 · 477 |
| 100,000 | 92.78 / 122.37 · 10 | 1.96 / 2.52 · 504 | 1.79 / 2.04 · 560 | 1.64 / 2.00 · 599 |

At 100,000 documents, median elapsed milliseconds per operation:

| Work | Disabled | Memory | Redis | Multi |
| --- | --- | --- | --- | --- |
| First list, one sample | 125.18 | 118.74 | 75.21 | 75.63 |
| Published ID | 4.68 | 1.68 | 1.71 | 1.60 |
| Exact count | 54.92 | 1.29 | 1.53 | 1.56 |
| Deep page | 117.16 | 1.10 | 1.53 | 1.62 |
| Localized OR | 151.25 | 1.31 | 1.70 | 1.69 |
| Shared slug | 15.60 | 1.08 | 1.38 | 1.55 |
| Single and ordered references | 5.03 | 1.23 | 1.56 | 1.59 |
| Distinct IDs | 3.48 | 5.40 | 5.99 | 5.91 |
| Hot list, four clients | 112.75 | 1.31 | 1.66 | 1.60 |
| Mixed, one edit per five operations | 64.18 | 1.29 | 1.45 | 1.54 |

- One list hit used 1 statement versus 8, counts and IDs 1 versus 7. Twenty warm list hits consumed about 7–9 ms of aggregate measured SQL execution per cached series including sampling overhead. Distinct positive reads rose from 7 to 9 statements. First Redis point took 57 ms versus 16.8 disabled. No cold improvement inferred.
- Memory / Redis / multi averaged 1.02 / 0.98 / 0.98 ms validating, 0.029 / 0.524 / 0.494 ms accessing the provider including connection overhead, 0.916 / 1.270 / 1.167 ms populating including revalidation. Single and two-model median probes took 0.69–0.96 ms in one statement each. A local list JSON round trip took 0.004–0.005 ms. Loopback results cannot predict network tails.
- Of 227 requests per cached mode, memory and multi hit 172 (75.8%). Redis hit 163 and coalesced nine. Each recorded 55 misses and zero provider errors. Memory held 55 entries in 28,153 accounted bytes. Final process RSS in table order was 154.5 / 171.5 / 181.1 / 176.1 MiB, including fixture and runtime, excluding external services. The 15 minute ceiling limits retention of unreachable generations. The short run does not establish optimal TTL or steady-state memory.
- Mixed workload SQL fell from 16.5 to 13.4 per operation but p95 stayed 95–102 ms. Paired 20-write probes before/after provisioning had medians 12.58/11.01, 7.33/7.04 and 6.88/6.77 ms. All used 13 client statements. Noise and warm-up preclude a write speedup claim. A target edit plus immediately verified refreshed expansion took about 21 ms median, including on the peer. Frequent edits defeat reuse. No cross-region or sustained saturation qualification.

## Failure probes

A separate one-author fixture used the PostgreSQL cache test setup, one initial read and 20 sequential reads checked against that response per mode. With the cache omitted, median / p95 was 3.55 / 3.91 ms with five statements per read. A throwing provider factory recorded one error on the initial read. During backoff all 20 requests bypassed at 3.23 / 4.27 ms and five statements. Disabling the authors trigger after a successful memory fill yielded 20 version bypasses, zero hits and six statements per read at 6.20 / 6.60 ms. These short probes ran alongside integration tests. They measure fallback behavior, not outage capacity or timeout tails.

The 100,000-document profiles recorded zero bypasses in each cached mode and 24 / 24 / 28 observed generation changes for memory / Redis / multi. The last figure sums both Apps' counters within one process. Observations can repeat across Apps and omit changes between reads. They do not count database commits.
