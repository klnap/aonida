# Application and published Content caching

See [encryption and data protection](encryption.md) for protected field, index, cache and migration rules.

Omit `providers.cache` to disable storage. Use `cache` for JSON data that may be briefly stale and is safe for **every** caller in its scope. Eligible published Content queries separately enforce exact PostgreSQL versions. Both paths use the same App coordinator, provider and disposal lifecycle. Neither requires a worker or notifications.

## Example Usage — Serverless application

Choose one provider. Memory works well for repeated public calculations on a warm instance. Cold starts lose it. Use a distinct deployment namespace and secret per application and environment for shared storage. Replicas intentionally share only with matching settings. Change the namespace before restoring a database or changing incompatible result formats.

```ts
import { Config, Module, createApp, memoryCache, postgresCache, redisCache, sqliteCache } from 'aonida'

const database = { url: process.env.DATABASE_URL! }
const shared = { namespace: 'store-production-v2', secret: process.env.CACHE_SECRET! }
const local = Config({ database, providers: { cache: memoryCache({ ttlMs: 60_000 }) } })
const sqlStore = Config({ database, providers: { cache: postgresCache({ ...shared, url: database.url }) } })
const network = Config({ database, providers: {
  cache: redisCache({ ...shared, url: process.env.REDIS_URL!, timeoutMs: 100 }),
} })
const app = await createApp(local)
```

| Provider | Warm application lookup | Invalidation visibility | Setup |
| --- | --- | --- | --- |
| Disabled | Always misses | No storage | Omit provider |
| Memory | Two local LRU keys, zero SQL | One App | No services |
| SQLite | One paired local read, zero PostgreSQL statements | Same local file and identity | Private persistent directory |
| PostgreSQL | One indexed statement | Same writable database | Prepare the result table below |
| Redis or Valkey | One script, zero SQL | Same standalone server and database | Optional ioredis and ACLs below |

Application-only caching needs no Content triggers. Follow the published Content procedure below to enable strict reuse. For PostgreSQL the built-in adapter shares the App pool when the URL matches exactly. A separate URL or standalone provider owns a small pool. Budget connections across all replicas. Call `await app.close()` on shutdown.

## Automatic storage compression

Memory, SQLite and Redis (including Valkey) automatically compress eligible application, module and published Content results. Omit `compression` or set it to `true`. PostgreSQL stores text and delegates compression to TOAST. Custom text providers keep their existing contract. Omit the cache provider to disable caching entirely.

The signed JSON envelope must fit `maxEntryBytes` **before** compression. From 1024 UTF-8 bytes the framework tries native Zstd level 1, falling back to Gzip when the runtime lacks working bounded Zstd support. It keeps plain text if neither works, compression fails or the complete binary entry would save no bytes. The key, expiry, authorization checks, Content version validation and HTTP ETag stay unchanged. Integrity checks run before bounded decompression. Compression offers no confidentiality.

### Example Usage — Large product catalog

Use the featured list example below. Repeated properties and descriptions can substantially shrink the stored list and Redis transfer. The count usually stays plain. Both still respond to the same tag invalidation.

### Example Usage — Content-heavy application

Enable the published Content cache as described below. Repeated rich text nodes and translated fields in eligible public results compress automatically. Continue to request each locale separately. The HTTP response is unchanged.

### Example Usage — Small VPS

Use `memoryCache({ maxBytes: 8 * 1024 * 1024 })` for an 8 MiB key and payload budget. Smaller entries can keep more lists resident until the entry limit applies. Allow extra space for metadata, runtime allocations and temporary decoded data. Check process memory and CPU under representative load.

### Example Usage — Disabling compression

For a CPU-bound service with frequent rewrites or little repetition, compare these configurations with the automatic defaults above.

```ts
const plainLocal = memoryCache({ compression: false })
const plainNetwork = redisCache({ ...shared, url: process.env.REDIS_URL!, compression: false })
```

This changes new writes only. Existing plain and supported compressed entries remain readable. For a rolling upgrade, first deploy all readers with compression disabled, then enable automatic writes. A pre-codec reader misses binary entries and may recompute until expiry. An updated reader without the required codec bypasses that entry without replacing it. Keep the same namespace and secret during a compatible upgrade. No bulk purge is needed.

Protected diagnostics include shared codec totals under `content-cache`. Check `zstd` and `gzip` (1 for the selected writer), `compressionAttempts`, `compressed`, `belowThreshold`, `ineffective`, `compressionErrors`, `decompressionErrors` and `unsupportedCodec`. Subtract `encodedBytes` from `originalBytes` for cumulative savings across encoding attempts, including lost conditional writes. Memory's `bytes` reports current key and payload occupancy separately.

## Application API

- `get<T>(key)` returns `T | undefined`. The type parameter describes the caller's contract and performs no schema validation. `has` is true even for null, false, zero, empty strings, objects and arrays.
- `set(key, value, options?)`, `delete(key)`, `invalidate({ tags })` and `clear()` return promises of boolean acknowledgement. False includes disabled, bypassed, oversized, unavailable or contested writes. Deleting a missing key can succeed and fence a pending calculation. An identical valid set preserves expiry.
- `remember(key, load)` and `remember(key, options, load)` infer the resolved callback type. Use the same TTL and tags for a logical calculation. Different options force recomputation. `bypass: true` skips reads, sharing and writes. A signal can detach a waiter without cancelling the shared calculation. Loader errors propagate and release the flight. Loaders should be idempotent and enforce their own I/O deadlines.
- Use plain JSON up to 64 levels. Unsupported values including undefined, Date, bigint, cycles, sparse arrays, accessors and non-finite numbers skip admission. A loader still returns its result. Concurrent waiters may share a non-serializable result by reference. Stored values are decoded independently. Keys are nonblank Unicode strings up to 512 UTF-8 bytes. Include every public dimension such as language, site and format version.
- Public `ttl` is an integer from 1 through 86400 **seconds** from publication. Omission uses provider `ttlMs` (default 900000 ms). Expiry can be earlier due to eviction, lost metadata or rotation. Invalid TTL, key and tag inputs reject. Provider errors cause misses and a short backoff. No hidden fallback store is started.
- Up to 32 case-sensitive tags per call, each nonblank and at most 128 UTF-8 bytes before trimming. Duplicates collapse. Any match invalidates. Empty invalidation lists reject. Tags are private to the application or owning module and independent of editorial Native Tags. Clear rotates only that owner's generation. Neither operation scans keys or immediately erases values.
- Each owner uses a signed journal with at most 128 distinct deletion and tag markers. Overflow, journal size pressure or expiry after a day without updates can cause wider misses. Reserve capacity for metadata as well as payloads. Missing metadata fails closed. Expired and unreachable values are reclaimed by provider TTL or eviction.
- Compatible misses share a calculation within an App, with at most 256 tracked flights for up to 30 seconds. Other replicas may compute independently. Invalidation changes the generation even for an empty key. A late writer must still match its original slot, and old generations cannot hit. A caller already reading can finish with the earlier result. A failed invalidation can leave a value readable until expiry.

## Example Usage — E-commerce dashboard

For a store-wide, non-sensitive summary, calculate totals once and invalidate after a successful order commit. Handle unsuccessful invalidation according to the acceptable stale window. Keep user-specific reports outside this cache.

```ts

declare function totals(): Promise<{ orders: number, revenue: number, recentCustomers: number }>
const summary = () => app.cache.remember('dashboard:v1', { ttl: 60, tags: ['orders'] }, totals)
const revenue: number = (await summary()).revenue
const afterOrderCommit = () => app.cache.invalidate({ tags: ['orders'] })
const live = await app.cache.remember('dashboard:v1', { bypass: true }, totals)
```

## Example Usage — Product catalog

Use only public, published English data shared by every caller. Tag both the featured list and count, including empty results. A merchandising change can affect either one.

```ts

type Product = { id: string, title: string }
declare function featured(): Promise<Product[]>
declare function countProducts(): Promise<number>
await app.cache.set('featured:en', await featured(), { ttl: 600, tags: ['products', 'featured'] })
await app.cache.set('count', await countProducts(), { ttl: 600, tags: ['products'] })
const products = await app.cache.get<Product[]>('featured:en')
const known = await app.cache.has('count')
const afterCatalogCommit = () => app.cache.invalidate({ tags: ['products'] })
await app.cache.delete('count')
```

## SQLite on one host

### Example Usage — Small VPS

Use a private local SSD for persistent results when RAM is limited. The default configuration below uses the same `database` as the first example. PostgreSQL remains the primary database. The provider needs no SQLite package, service, worker or PostgreSQL migration.

```ts
const persistent = Config({ database, providers: { cache: sqliteCache() } })
const custom = sqliteCache({ path: './storage/cache.db', compression: false })
const isolated = sqliteCache({ path: './storage/other.db', ...shared })
```

The default file is `./.aonida/cache/cache.db`. Relative paths resolve from the configured application root or the working directory when used directly. Use a dedicated file per application and environment. The App resolves a random 256-bit signing key in `cache.db.key` beside the database. Keep both private and persistent. Alternatively supply **both** a stable namespace and an independent secret of at least 32 bytes as in `isolated`. Processes using the same identity and database intentionally share results. Separate explicit namespaces can share a file and its capacity. Never reuse an authentication secret.

The driver loads on first storage access. Verified on Node 26.13.1 and Bun 1.4.5 with native `node:sqlite`. The directory must support local locking, hard links and shared memory. Run all sharing processes as the same service account. New directories use mode 0700 and files 0600. On POSIX keep files owner-only and the immediate directory owner-controlled without group or other write access. Protect ancestor directories and use equivalent ACLs on other systems. Keep the entire directory outside web roots, asset trees, source control and build artifacts. Ignore custom paths including their key, temporary files, journal, WAL and SHM. Compression and integrity checks provide no encryption.

### Example Usage — Remote PostgreSQL and persistent catalogs

A local hit can avoid a remote aggregate query. Keep only results safe for everyone in the scope. A restarted process can reuse unexpired results with the same file, identity, owner and logical key. Change the key version when the result shape changes.

```ts
const storefront = await createApp(persistent)
try {
  const highlights = await storefront.cache.remember(
    'highlights:en:v1', { ttl: 300, tags: ['catalog'] }, featured,
  )
  const orderSummary = await storefront.cache.remember('orders:v1', { ttl: 60 }, totals)
} finally {
  await storefront.close()
}
```

Invalidate `catalog` after a committed catalog change. A local TTL hit needs no PostgreSQL validation. Published Content still checks authoritative versions. Coalescing covers one App. Independent processes may both compute a miss.

### Example Usage — Docker and multiple local processes

For a container with application root `/srv/app`, provision a local named volume owned by the service account and mount it with `--mount type=volume,source=store-cache,target=/srv/app/.aonida/cache`. Mount the entire directory so all local replicas see the same key, database, `-wal` and `-shm` files. Close Apps before moving the volume. SQLite permits concurrent readers and one writer. Synchronous I/O can delay the event loop. Writer contention can cause a cache bypass or a false mutation result. Check invalidation results and retry after recovery when fresh data matters.

### Example Usage — Choosing a provider

Use Memory for one warm instance and disposable results. SQLite suits local persistence or several processes on a single host. For multiple hosts use PostgreSQL to reuse existing database infrastructure or Redis or Valkey for a dedicated shared cache. Never coordinate SQLite WAL across NFS or network volumes. Ephemeral serverless filesystems may be read-only or disappear between invocations. Prefer Memory or a shared provider there.

### Storage pressure and recovery

The 64 MiB main database ceiling applies to all namespaces together. Allow extra space for WAL, SHM and temporary files. Expiry is enforced on reads. Writes periodically reclaim up to four expired rows through an index. Invalidation changes generations immediately on success. Superseded results can remain until expiry or replacement. Reclaimed pages are reused inside the file. The file need not shrink. Full storage can reject fills until space becomes available. No request runs a full vacuum.

Invalid options fail configuration. A missing driver, busy writer, unsupported schema, read-only path or full disk can trigger ordinary cache fallback and provider backoff. Check protected provider error counters. A missing key for an existing database or an invalid key disables storage for that App lifetime. Repair permissions and restart. Never restore an old cache over newer data.

For a disposable reset, stop **every** process using the file, verify ownership, then move the dedicated directory including sidecars and key to private quarantine. Restart with an empty private directory to rebuild. Preserve unknown databases for investigation. For explicit credentials keep them consistent across replicas. Follow the separate Content recovery procedure below after restoring PostgreSQL.

## Example Usage — Custom inventory module

Framework supplies an owner-bound App view in module setup, services and API factories. Another module using the same key has a different journal. Keep reservations inside an authoritative database transaction.

```ts
import { cache } from 'aonida'

declare function availableUnits(): Promise<number>
const inventory = Module({
  name: 'inventory',
  api: () => ({
    summary: () => cache.remember('summary', { ttl: 30, tags: ['stock'] }, availableUnits),
    changed: () => cache.invalidate({ tags: ['stock'] }),
  }),
})
const shop = await createApp(Config({ database, modules: [inventory], providers: { cache: memoryCache() } }))
const units: number = await shop.services.inventory.summary()
await shop.close()
```

## Example Usage — External API

Cache a validated public response across callers. Exclude credentials, headers, session data and personal information from keys, values and tags.

```ts

declare function fetchPublicRates(): Promise<Record<string, number>>
const rates = await app.cache.remember('public-rates:EUR:v1', fetchPublicRates)
```

## Example Usage — Cache disabled

The same loader runs on every call when the provider is omitted.

```ts
const uncached = await createApp(Config({ database }))
await uncached.cache.remember('public-rates:EUR:v1', fetchPublicRates)
await uncached.close()
await app.close()
```

## Transactions and authorization

Managed execution scopes (including actor-bound operations and jobs) and built-in transaction callbacks, including nested savepoints, conservatively bypass application caching. Reads miss, mutations return false and loaders run directly. Schedule explicit invalidation **after** successful commit outside those scopes. A rollback publishes nothing from those callbacks. External transactions and caller-captured data are invisible to the framework. Never pass an uncommitted result to a loader outside its transaction. A database commit and remote invalidation have a gap. Use authoritative reads for any decision that cannot tolerate it.

Module boundaries prevent accidental key collisions. They do not sandbox trusted application code. Outside managed execution there is no automatic tenant, user or permission partition. Authorize every request independently. Session state, account activation, API key admission, current role evidence and dynamic policies stay on their authoritative paths.

Protected diagnostics separate `application-cache` totals (TTL hits, misses, bypasses, coalescing, pending and aborted fills, rejected or damaged data, observed expiry, invalidation, rotation and static representation bytes and hits) from `content-cache` and shared provider totals. Provider expiry can appear as a miss. No raw keys or values appear. A configured coordinator can retain one build-constant Management OpenAPI JSON string up to 512 KiB locally until close. Headers and authorization are evaluated per request.

## Published Content cache

Leave the cache disabled (omit `providers.cache`) for low reuse, very frequent edits or cheap, mostly distinct reads. A warm eligible public list with Memory needs one PostgreSQL validation statement. A new cacheable result normally adds two statements to the existing read. No provider changes the Local API, Dashboard editing, authentication, sessions, remote access or frontend caching.

| Request | Reuse rule |
| --- | --- |
| Anonymous published record or list | Match the public projection, filters, pagination and current model versions. |
| Related fields | Validate the projected dependencies too. A committed author change invalidates a cached article with that author. |
| Localized result | Match the requested locale and fallback configuration. |
| Draft, preview or restricted result | Bypass shared public entries and apply the request's grants. |

### Enable strict validation

Use a matching application build and authoritative writable PostgreSQL primary for every replica. In your existing configuration:

```ts
import { Config, memoryCache } from 'aonida'
import article from './src/models/article.many.js'

export default Config({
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

### Changing public read access

A content version describes stored data. It cannot tell you that another deployment removed a field from public responses. Before tightening or reopening access to a model, field or related projection, stop routing requests to the old policy. Drain its workers and in-flight requests. In a rolling deployment, isolate the replacement pool with a new cache namespace and keep it out of service until the previous pool has drained. A namespace alone cannot prevent an old instance from authorizing a request.

Use the preparation procedure above against the new configuration, even when the data has not changed. Preparation rotates the database epoch. A delayed write under the previous epoch cannot supply a new response. A layout mismatch can temporarily force unrelated reads to bypass the cache, so confirm a miss and then a hit on an unchanged public query after preparation. Compare anonymous list and detail results with caching disabled, including related fields. Do not rely on expiration to revoke access.

Resolve the current principal and grants on every request. Revoked credentials and changed memberships must take effect at authorization time. Never reuse an earlier authorization decision. Protected queries, transactions, uploads and unsupported query shapes keep their existing bypass rules.

These steps cover application response caching. Purge any separately cached CDN responses, review browser cache directives and revoke independent storage access or signed links as appropriate. A server cannot recall copies already downloaded by a client.

### Restores and maintenance

Repeat preparation after physical, model or owner changes, restores, bulk imports that bypass triggers or any trigger repair. Preparation replaces the registered triggers and rotates the database epoch and resets the version counters inside one transaction. Keep trigger execution enabled on all writers. Never edit version rows, switch to lagged replicas or use a restored database with old shared keys. Rotate the deployment namespace before a restore, fork or incompatible rollout. Replace obsolete cache registrations with the matching configuration before removing tables. Omitting the provider stops caching immediately. Installed triggers still run so other readers remain safe.

For point-in-time recovery, a reset, a clone or failover with possible data loss, fence the former primary and drain all clients before reopening traffic. Run preparation on the new writable primary and verify that `SELECT epoch FROM public.aonida_cache_history WHERE singleton` returns a fresh UUID. If preparation fails, keep caching disabled until recovery succeeds. For epoch rotation alone, the maintenance role can run `UPDATE public.aonida_cache_history SET epoch = gen_random_uuid() WHERE singleton RETURNING epoch` under the same barrier on an intact installation. Never reset counters independently. Standbys bypass cache validation.

For logical backups, preserve trigger comments. PostgreSQL restores trigger IDs differently from the plain OIDs in cache registrations. Preparation recognizes restored triggers by their registered relation, name, function and ownership comment. Before taking a new backup of a legacy installation, rerun preparation on the drained source to install the marker. If an old backup lacks it and preparation reports a conflicting trigger, keep caching off and verify ownership before repair.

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

Use a dedicated standalone Redis or Valkey endpoint with optional `ioredis` installed. Use `rediss://` across a network, restrict credentials and permissions, configure server memory limits and eviction, and monitor the service. Only an optional database number is supported after the host. Choose a unique namespace per deployment (1–100 ASCII letters, digits, dot, underscore or hyphen) and an independent random secret of at least 32 bytes. Keep both stable across its replicas. The cache uses GETRANGE and atomic EVAL with EXISTS, STRLEN, GET and SET PX plus client connection setup. Entries contain unencrypted public data with a keyed integrity check. Treat the service and backups as sensitive. Invalidating content makes old entries unreachable through the application. Physical erasure may require separate operator action.

Custom `ContentCacheProvider` factories open a `ContentCacheStore` per App. Implement atomic `replace` against the exact prior value (undefined means absent) to enable fills. Bound reads by the supplied size, implement millisecond expiry, release resources on close and avoid internal retries. Without a shared identity each App signs with a private random key.

## Limits and consistency

- The public planner and admission limits run first. Anonymous published single queries support scalar projections, singletons, counts, filters, page pagination and eligible relationship expansion. A missing single result is skipped. Zero totals and empty pages are eligible.
- Drafts, previews, secret keys, restricted locale grants, models with record access rules, search, composites, ranking, hierarchy, cursors, uploads, Media, Rich Text, structured and computed fields bypass caching when involved. Unsupported dependencies and more than 32 models bypass. Existing public field exposure still applies.
- PostgreSQL validates all participating models and global localization and trash state together on every lookup. Each affected transaction changes the version in the same commit, including shared and locale edits, references, publication and withdrawal. Reads overlapping a commit can return the prior snapshot. A subsequent validation sees the commit. No notification delivery or local clock establishes freshness. On uncertainty the application uses the ordinary read, which still requires PostgreSQL.
- Default `ttlMs` is 900000 (maximum 86400000), shortened randomly by up to 10%. Default `maxEntryBytes` is 262144 including the envelope (maximum 1048576). Default `timeoutMs` per provider operation is 50 (maximum 500). Use positive integers. Memory LRU defaults to `maxEntries` 1024 (maximum 100000) and `maxBytes` 16777216 (maximum 1073741824) for UTF-8 keys and retained text or binary payloads. Allow extra process heap. Expired entries are ignored immediately and swept every 30 seconds. Close the App normally.
- Equal requests share work within one App and generation. No distributed locks or stale fallback. Cache operations share a cap of eight outstanding tasks per App. Failed provider access backs off for one second. Missing configuration on a required writer or damaged trigger infrastructure can abort a write. Repair it before retrying confirmed failures.

Under authorized Management diagnostics (`GET /api/admin/management/v1/diagnostics`), look for the `content-cache` capability in `components.checks` when configured. Its status is `unknown` because reporting process totals does not probe provider health. Per-process totals include hits, misses, bypasses, coalescing, observed generation changes, validations, fills, corrupt and oversized entries, provider errors and cumulative validation, lookup and population milliseconds. Population includes the second validation. Memory reports bytes, entries and capacity evictions. Check version bypasses for missing setup or slow validation. Compare PostgreSQL statements separately. These counters contain no filters, keys or values.

Keep downstream caches independent. Continue using the existing public change events and webhook contracts for external invalidation.

## PostgreSQL result storage

For an optional bounded PostgreSQL store, run `await preparePostgresCache(url)` from `aonida` with the maintenance role on the payload database. Grant the runtime role schema usage and SELECT, INSERT, UPDATE and DELETE on `public.aonida_cache_results`. Configure `providers.cache` with `postgresCache({ url, namespace, secret, maxEntries: 4096 })`. Keep capacity consistent within a namespace. Use a dedicated namespace and independent secret as for Redis. This disposable unlogged table can be lost on restart or failover. The primary Content database remains the version authority.

Each key maps to one slot. A collision with another live entry skips the fill. The default is 4096 slots per namespace, maximum 100000. Expired slots can be reused immediately. Each open store sweeps up to 128 expired entries every 30 seconds. Remove abandoned namespaces during maintenance after draining clients.

All three providers accept `minUses` (1–16, default 1). Higher values delay population until repeated misses for a key. The coordinator remembers up to 1024 candidates and limits concurrent distinct fills to 256 per App.

Publishable keys are resolved on each request. Only published public projections with unrestricted locale grants qualify. The credential ID, model ceiling, operations and field grants partition both entries and in-flight requests. Changes to effective grants select a different partition. Authorization decisions, sessions, privileged operations and preview grants are never stored. Credentialed HTTP responses remain private and non-storable.

## Conditional requests

For eligible anonymous Content queries, GET and HEAD return a weak ETag after validating the published result. Send it in `If-None-Match` on the same URL. A matching authorized response returns 304 with no body. Keep the matching original response for reuse. The server requires revalidation on every use. The tag covers the query plan, format, database history, exact dependencies and serialized bytes. POST, credentialed requests and reads without sufficient evidence use private no-store responses. The SDK can continue using unconditional queries.

For Management edits, read the working document (draft) and send its strong ETag in `If-Match` on collection PATCH or singleton PUT for the same document and locale. Plain models also carry a parent version. Conditional edits require both draft read and write access. The tag covers the projected response and parent version. The write checks that version again under lock. A direct edit without a tag requires `expectedVersion`. If both are supplied they must agree.

A stale, weak or wildcard validator cannot authorize an edit (412). A concurrent relationship operation can return 409 `REFERENCE_BUSY` first. Reload and review before retrying. Create a missing singleton without a precondition. An existing revision cannot authorize creation. Other Management mutations reject `If-Match` (400). Management responses remain private and non-storable.
