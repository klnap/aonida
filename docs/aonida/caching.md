# Published Content cache

Leave the cache disabled (omit `providers.cache`) for low reuse, very frequent edits or cheap, mostly distinct reads. A warm public list needs one PostgreSQL statement. A new cacheable result normally adds two statements to the existing read. No provider changes the Local API, Dashboard editing, Management, authentication, sessions, remote access or frontend caching.

## Enable

Use a matching application build and authoritative writable PostgreSQL primary for every replica. In your existing configuration:

```ts
import { defineConfig, memoryCache } from 'aonida'
import { article } from './src/models/article.many.js'

export default defineConfig({
  database: { url: process.env.DATABASE_URL! },
  models: [article],
  providers: { cache: memoryCache() },
})
```

1. Drain readers, writers and workers. Back up the database. Follow the [migration procedure](migrations.md) first, including owner and model storage reconciliation.
2. Run the following trusted maintenance script once using the DDL role with trigger privileges on the physical sources. Startup never provisions storage.

```ts
import { prepareContentCache } from 'aonida'
import config from './app.config.js'

await prepareContentCache(config)
```

3. Grant the runtime role usage on `aonida_cache`, SELECT on `history` and `sources` and SELECT, INSERT and UPDATE on `versions` there. The trigger runs with writer privileges. Test a write and two identical eligible reads, then inspect protected diagnostics. Resume traffic only with a matching layout.

Repeat preparation after physical, model or owner changes, restores, bulk imports that bypass triggers or any trigger repair. Preparation replaces the registered triggers and rotates the database epoch and resets the version counters inside one transaction. Keep trigger execution enabled on all writers. Never edit version rows, switch to lagged replicas or use a restored database with old shared keys. Rotate the deployment namespace before a restore, fork or incompatible rollout. Replace obsolete cache registrations with the matching configuration before removing tables. Omitting the provider stops caching immediately. Installed triggers still run so other readers remain safe.

For point-in-time recovery, a reset, a clone or failover with possible data loss, fence the former primary and drain all clients before reopening traffic. Run preparation on the new writable primary and verify that `SELECT epoch FROM aonida_cache.history WHERE singleton` returns a fresh UUID. If preparation fails, keep caching disabled until recovery succeeds. For epoch rotation alone, the maintenance role can run `UPDATE aonida_cache.history SET epoch = gen_random_uuid() WHERE singleton RETURNING epoch` under the same barrier on an intact installation. Never reset counters independently. Standbys bypass cache validation.

A delayed fill keeps its original epoch. Retired entries expire without a key scan, at most one configured TTL after the last write. Memory also enforces its entry and byte limits. Keep remote storage bounded with a server memory limit.

## Shared provider

For identical replicas on one database use `redisCache` from `aonida` in place of `memoryCache()`:

```ts
redisCache({
  url: process.env.CONTENT_CACHE_URL!,
  namespace: 'site-production-v1',
  secret: process.env.CONTENT_CACHE_SECRET!,
})
```

Use a dedicated standalone Redis or Valkey endpoint with optional `ioredis` installed. Use `rediss://` across a network, restrict credentials and permissions, configure server memory limits and eviction, and monitor the service. Only an optional database number is supported after the host. Choose a unique namespace per deployment (1–100 ASCII letters, digits, dot, underscore or hyphen) and an independent random secret of at least 32 bytes. Keep both stable across its replicas. The cache uses GETRANGE and atomic EVAL with EXISTS, STRLEN, GET and SET PX plus client connection setup. Entries contain public data in plaintext with a keyed integrity check. Treat the service and backups as sensitive. Invalidating content makes old entries unreachable through the application. Physical erasure may require separate operator action.

Custom `ContentCacheProvider` factories open a `ContentCacheStore` per App. Implement atomic `replace` against the exact prior value (undefined means absent) to enable fills. Bound reads by the supplied size, implement millisecond expiry, release resources on close and avoid internal retries. Without a shared identity each App signs with a private random key.

## Limits and consistency

- The public planner and admission limits run first. Anonymous published single queries support scalar projections, singletons, counts, filters, page pagination and eligible relationship expansion. A missing single result is skipped. Zero totals and empty pages are eligible.
- Drafts, previews, secret keys, restricted locale grants, models with record access rules, search, composites, ranking, hierarchy, cursors, uploads, Media, Rich Text, structured and computed fields bypass caching when involved. Unsupported dependencies and more than 32 models bypass. Existing public field exposure still applies.
- PostgreSQL validates all participating models and global localization and trash state together on every lookup. Each affected transaction changes the version in the same commit, including shared and locale edits, references, publication and withdrawal. Reads overlapping a commit can return the prior snapshot. A subsequent validation sees the commit. No notification delivery or local clock establishes freshness. On uncertainty the application uses the ordinary read, which still requires PostgreSQL.
- Default `ttlMs` is 900000 (maximum 86400000), shortened randomly by up to 10%. Default `maxEntryBytes` is 262144 including the envelope (maximum 1048576). Default `timeoutMs` per provider operation is 50 (maximum 500). Use positive integers. Memory LRU defaults to `maxEntries` 1024 (maximum 100000) and `maxBytes` 16777216 (maximum 1073741824) for UTF-8 keys and values. Allow extra process heap. Expired entries are ignored immediately and swept every 30 seconds. Close the App normally.
- Equal requests share work within one App and generation. No distributed locks or stale fallback. Cache operations share a cap of eight outstanding tasks per App. Failed provider access backs off for one second. Missing configuration on a required writer or damaged trigger infrastructure can abort a write. Repair it before retrying confirmed failures.

Under authorized Management diagnostics (`GET /api/admin/management/v1/diagnostics`), look for the `content-cache` capability in `components.checks` when configured. Its status is `unknown` because reporting process totals does not probe provider health. Per-process totals include hits, misses, bypasses, coalescing, observed generation changes, validations, fills, corrupt and oversized entries, provider errors and cumulative validation, lookup and population milliseconds. Population includes the second validation. Memory reports bytes, entries and capacity evictions. Check version bypasses for missing setup or slow validation. Compare PostgreSQL statements separately. These counters contain no filters, keys or values.

Keep downstream caches independent. Continue using the existing public change events and webhook contracts for external invalidation.

## PostgreSQL result storage

For an optional bounded PostgreSQL store, run `await preparePostgresCache(url)` from `aonida` with the maintenance role on the payload database. Grant the runtime role schema usage and SELECT, INSERT, UPDATE and DELETE on `aonida_cache.results`. Configure `providers.cache` with `postgresCache({ url, namespace, secret, maxEntries: 4096 })`. Keep capacity consistent within a namespace. Use a dedicated namespace and independent secret as for Redis. This disposable unlogged table can be lost on restart or failover. The primary Content database remains the version authority.

Each key maps to one slot. A collision with another live entry skips the fill. The default is 4096 slots per namespace, maximum 100000. Expired slots can be reused immediately. Each open store sweeps up to 128 expired entries every 30 seconds. Remove abandoned namespaces during maintenance after draining clients.

All three providers accept `minUses` (1–16, default 1). Higher values delay population until repeated misses for a key. The coordinator remembers up to 1024 candidates and limits concurrent distinct fills to 256 per App.

Publishable keys are resolved on each request. Only published public projections with unrestricted locale grants qualify. The credential ID, model ceiling, operations and field grants partition both entries and in-flight requests. Changes to effective grants select a different partition. Authorization decisions, sessions, privileged operations and preview grants are never stored. Credentialed HTTP responses remain private and non-storable.

## Conditional requests

For eligible anonymous Content queries, GET and HEAD return a weak ETag after validating the published result. Send it in `If-None-Match` on the same URL. A matching authorized response returns 304 with no body. Keep the matching original response for reuse. The server requires revalidation on every use. The tag covers the query plan, format, database history, exact dependencies and serialized bytes. POST, credentialed requests and reads without sufficient evidence use private no-store responses. The SDK can continue using unconditional queries.

For Management edits, read the working document (draft) and send its strong ETag in `If-Match` on collection PATCH or singleton PUT for the same document and locale. Publishing or revision history must be enabled. Conditional edits require both draft read and write access. The tag covers the projected response and revision. The write checks the revision again under lock. When sending `expectedVersion` too, use the same revision.

A stale, weak or wildcard validator cannot authorize an edit (412). A concurrent relationship operation can return 409 `REFERENCE_BUSY` first. Reload and review before retrying. Create a missing singleton without a precondition. An existing revision cannot authorize creation. Models without revisions emit no edit tag and reject update requests carrying `expectedVersion`. Other Management mutations reject `If-Match` (400). Management responses remain private and non-storable.
