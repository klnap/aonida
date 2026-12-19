# Stage 15.4 · Published Content cache

## Current implementation through 15.4.7

PostgreSQL reserves a free version stripe without waiting for another cache writer. The transaction advances each affected resource once. A single validation statement checks primary status, layout, trigger coverage, epoch and ordered sums of counters. The [operator procedure](../aonida/caching.md) covers recovery and provider configuration.

Core coordinates bounded provider access, admission, flights and signed envelopes. Content supplies the canonical query identity, authorization boundary and dependency closure. The physical key stays stable across writes within an epoch. Flights include the exact vector. Live equal entries are reused without refreshing expiry. A stale fill compares the exact prior envelope atomically before replacing it. Unsupported dependencies bypass storage. HTTP validators are generated after authorization and validation. Management edits use a separate locked document revision.

## Historical baseline

Decision for the private baseline `b989b19` (PR #56). [Configuration and operations](../aonida/caching.md) ship with the package. PostgreSQL remains necessary on hits. The primary target is repeated, relatively expensive public collection and count queries.

## Evidence behind the design

Official documentation snapshots consulted 2026-12-19. These are design comparisons. We did not test another framework's transaction isolation or benchmark its runtime.

- [Medusa Redis caching provider](https://docs.medusajs.com/resources/infrastructure-modules/caching/providers/redis) tracks cache tags with Redis versions and supports expiry. Here losing a provider key must never undo a content invalidation. The authoritative generation lives with the write.
- [Open Mercato](https://docs.openmercato.com/architecture/cache-providers) uses a deployment-selected strategy behind a common container service. [Vendure](https://docs.vendure.io/current/core/developer-guide/cache) offers cache plugins and [tag invalidation](https://docs.vendure.io/current/core/reference/typescript-api/cache/cache-strategy). We reuse the App provider configuration and keep deployment identity explicit. No second container or mandatory network service.
- [Laravel 13](https://laravel.com/php/docs/cache/usage) distinguishes request or job memoization, shared stores, failover and store-specific tags. Its [repository](https://github.com/laravel/framework/blob/13.x/src/Illuminate/Cache/Repository.php) also separates the store and retrieval callback. Composite Content already memoizes matching reads within a snapshot. Preserve that boundary.
- PostgreSQL 18 [statement triggers](https://www.postgresql.org/docs/18/trigger-definition.html) share the outer transaction. [NOTIFY](https://www.postgresql.org/docs/18/sql-notify.html) requires listening sessions. [Redis tracking](https://redis.io/docs/latest/develop/clients/client-side-caching/) must handle disconnects. Neither solves missed external database writes. [Valkey SET](https://valkey.io/commands/set/) supports PX. The optional [ioredis](https://github.com/redis/ioredis) client already shipped at 6.1.1. No dependency was added.

## Scope and defaults

Omit `providers.cache` by default. After explicit preparation, `memoryCache()` gives each App a private LRU with 1,024 entries, 16 MiB of UTF-8 keys and values, 256 KiB per envelope, a 15 minute TTL with up to 10% downward jitter and a 50 ms provider timeout. Closing the App clears the store and timer. The [consumer guide](../aonida/caching.md) includes setup, privileges, shared identity, custom provider lifecycle and recovery. Each provider opens a store with bounded get, expiring set, close and optional usage reporting.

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
