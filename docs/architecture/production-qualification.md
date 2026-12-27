# Stage 15 · Production and deployment qualification

Subsequent evidence and remaining gates are tracked in the [Stage 15.1 register](outstanding-qualification.md). This report retains the original assessment.

16 December 2026 · Private 0.1.0 artifacts · [Stage 14 baseline](https://github.com/klnap/tbd-cms/commit/6b9f6ba548cbb91c8e0e397bebaff7f3c7185008)

**Local production qualification passed within the profiles below.** Self-hosting is conditional on a competent operator supplying HTTPS, PostgreSQL, secure enrollment, email and independent proofing, durable storage and recovery procedures. **Release remains postponed.** No site, hosted provider, container image, independent review or production capacity is approved here.

Operators should use the versioned [installation and configuration](../aonida/installation.md#deploy-a-built-application), [worker and storage guidance](../aonida/application.md#operating-an-app), [migration and restore procedure](../aonida/migrations.md) and [diagnostics](../aonida/cli-and-diagnostics.md).

## Infrastructure and profiles

| Dependency | A · small site | B · multilingual publication | C · modular application |
| --- | --- | --- | --- |
| HTTP | One built Bun process. Also restarted on Node | One Bun process, replaced once | Two concurrent Bun processes on distinct ports |
| PostgreSQL | One database, application and native histories | Same plus locales, relationships and Jobs | Same plus Orders owner, Outbox and workflow state |
| Identity and ingress | HTTPS proxy, protected setup, stable secret, password plus email code, independent recovery policy | Same | Same policy and keys across replicas |
| Storage | One durable Media directory | Same across restarts | Shared directory across processes, isolated copy on restore |
| Work | Manual publication, no Jobs worker | One persistent CLI worker for schedules and Jobs | Two custom BullMQ workers sharing Redis and PostgreSQL. HTTP hosts poll the Outbox |
| Complexity | Smallest tested footprint. Still needs secure mail and database operations | Add supervision, retry review and schedule monitoring | Coordinate migrations, queue names, grants, deployment versions, shared objects and external effects |

- **Framework.** Bun builds the server configuration and Dashboard. HTTP serves the SPA and APIs from one origin on loopback. PostgreSQL needs [pg_trgm and unaccent](../../packages/aonida/src/database/postgres/framework-schema.sql). The tested databases also had plpgsql. Hierarchy adds ltree. No separate SQL search service. [Application](../../packages/aonida/src/database/postgres/orm/index.ts) and [authentication](../../packages/modules/auth/services/authentication/index.ts) pools default to five and three connections per App. Budget for both even in CLI workers. The optional BullMQ PostgreSQL backend has separate storage and connection requirements.
- **Optional services.** A and B had no Redis connection settings, BullMQ runner, translation, external search, object service, external dispatcher, separate scheduler or frontend process. The package still ships adapter dependencies. SMTP acceptance is synchronous. Translation requires a configured adapter only when invoked. Online password breach checks and hosted providers introduce outbound dependencies. They were omitted. Machine access does not relax the built-in server's combined-login requirement.
- **Storage.** A–C enabled uploads. Production local storage requires explicit durability, stable IDs and keys. The consumer chose an absolute directory outside the release. A site without uploads can omit that volume by design. Ephemeral storage can leave database references without bytes. The [transfer module](../content-transfer.md) requires private durable storage for background artifacts. Synchronous transfer does not require that store. Allow scratch space for processing, builds and transfer staging. Sharp and FFmpeg depend on requested operations and target platform. No hosted storage, cross-host filesystem semantics or codec capacity claim.
- **Execution.** In-process Events finish with their caller. Durable subscriptions deliver after commit. Jobs own schedules and workflow continuations. CLI workers can scale separately from HTTP. PostgreSQL owns claims and receipts, including when BullMQ provides wakeups. Stable keys and fencing protect recorded outcomes. A crash between an external effect and acknowledgement still requires reconciliation. No exactly-once external delivery guarantee.

## Reproduction and artifact evidence

Linux 6.18 WSL2 x86-64, i3-10105, 7,102,116 KiB RAM. Bun 1.4.5, Node 26.13.1, PostgreSQL 18.6 with 18.7 clients, Mailpit 1.35.1, Redis 8.0.5, BullMQ 6.7.13, Playwright 1.61.1 and Chrome for Testing 160.0.8195.19. Unprivileged OS user, disposable cluster owner (least-privilege database roles untested), synthetic accounts, separate empty databases, loopback listeners and no external delivery. Docker Desktop's engine was unreachable, no local socket or Podman. No project Dockerfile or Compose deployment was found. Image build, size, namespaces, volume drivers, container signals and restart policy remain outstanding.

Export a clean revision into an empty directory outside the checkout. Follow [maintainer gates](../quality-gates.md). Use separate outputs for historical builds. From each built export with `WORK` set to a private absolute scratch path, run

```sh
for p in create-aonida aonida sdk; do
  (cd "packages/$p" && bun pm pack --filename "$WORK/$p.tgz")
done
cd "$WORK"
mkdir creator
(cd creator && echo '{"private":true}' >package.json && bun add --ignore-scripts ../create-aonida.tgz)
creator/node_modules/.bin/create-aonida alpha --no-install
cd alpha
sed -i 's|"aonida": "0.1.0"|"aonida": "file:../aonida.tgz"|' package.json
bun install --ignore-scripts
```

Repeat for bravo and charlie. Substitute the corresponding archive in each manifest. Preserve separate lockfiles. The private file substitution is the only registry shortcut. The following SHA-256 values identify the **observed** framework archives. Repacking on another host need not reproduce their bytes.

| Revision | SHA-256 | Scope |
| --- | --- | --- |
| b8b0eab | `8d04e6faefd3ba54f5914943a12599ca8d3238185f18c8e9249b22af0c140f42` | Stage 13 before Stage 14 grant hints and translation changes, C before upgrade |
| 6b9f6ba | `4d4ffe1aefe415999821b6957692505f6f448196f8ac2dada14b6b51b11c57e6` | A, B, package managers and Orders |
| bdbe70d | `4b111d9309ddff7a92d9196400a400041b97ecb6bf6134a0b7a17ab2fad91e8b` | C upgrade and restore |
| 1ca0acc | `7255f06046931f9a4c3ed64adee10df0297b16bae4b6e5397e8733ea181ffc6f` | Updated guides and diagnostics, final minimal HTTP artifact |

The two code corrections affect failure diagnostics. Neither changes schema, successful admission, sessions, worker logic or saved data. Reused the earlier successful profile runs on that basis. Reproduced both corrections on a freshly packed code build. Rebuilt and compared all installed guides on the final pack.

| Installer | Fresh and locked commands, with scripts disabled | Result |
| --- | --- | --- |
| Bun 1.4.5 | `bun install`, then fresh runtime `bun install --production --frozen-lockfile` | Passed, 489 installed packages |
| npm 11.20.0 | `npm install --no-audit --no-fund`, `npm ci --no-audit --no-fund` | Passed, transitive abort-controller deprecation |
| pnpm 10.18.3 | `pnpm install`, `pnpm install --frozen-lockfile` | Passed outside the Bun workspace |
| Yarn Classic 1.22.22 | `yarn install --registry https://registry.npmjs.org`, repeat with `--frozen-lockfile` | Passed with peer warnings including Tiptap and React types |

Append `--ignore-scripts` to those commands. Each installer produced a working installed CLI and Bun build. The non-Bun trials used the starter, offline validation and a syntactically valid unreachable database URL. Only Bun installs were used to serve the profiles. The isolated SDK installed alone and returned News via `createClient().find` with explicit page pagination on both Bun and Node. Bun application support here comes from the actual production processes.

The final 1,308-file archive measured 1,956,893 bytes. Its installed files matched extraction excluding Bun's install marker. The minimal target had only the manifest, lock, migrations (40,465 bytes), `.aonida/build` (6,719,237 bytes) and production node_modules (297,289,477 bytes). No project TS source or workspace links were needed for HTTP. A production graph can still include Vite, React Email and transitive Node types. Removing declared build-related dependencies manually is unqualified. The worker failed as expected without source. Keep a separate matching project. Searches for fixture passwords, setup values and server secrets found no literal matches in sampled builds, server logs or the final archive. This is a bounded check.

## Executable scenarios and findings

1. **Bootstrap.** Use the [installation sequence](../aonida/installation.md). Install starter history first. Register an unlocalized asset upload model with text alt and a field-localized publishing article with public localized title and localized image cover. B and C add an unlocalized author with name and a shared reference. For C also copy the [Orders example](../../examples/orders/README.md), register its module, owner history and internal Outbox source with no targets. Apply pending owner history before model generation. Generate and review initial SQL and apply it. Build with production environment. Use the private `bun run aonida dev --built` setup host in development with its own loopback origin. Choose English and retire the setup token before production. Configure explicit local durability, combined login, Mailpit SMTP and a callback denying all recovery in the drill. This tests login without granting recovery authority. It does not implement a proofing system.
2. **Negative setup.** The stock starter built but refused production startup. On a database with framework history alone, readiness returned 200 while first setup failed on a missing article table. The original 503 advised retrying the credential. `bdbe70d` now identifies the initialization phase, points to settings and migrations, logs PROJECT_INITIALIZATION_FAILED and withholds the cause. The packed failure left zero users. A focused regression checks subsequent success. Readiness cannot discover migration files that were never generated.
3. **Configuration.** Removing BETTER_AUTH_SECRET yielded APPLICATION_ERROR, missing or insecure AUTH_BASE_URL gave an opaque INVALID_CONFIG. `f2534db` provides exact local configuration messages. The packed negative matrix exited 1 for each, invalid port zero, absent DATABASE_URL and an unreachable database. No listener fallback. Exact allowlist tests reject appended private text and omit the detail outside local inspection. An explicit valid origin and secret overrode conflicting environment values on a replacement process. Server startup and actual login are separate gates from offline validation.
4. **HTTP.** Use a loopback TLS proxy with a locally trusted IP certificate, exact Host, sanitized forwarding headers and a 1 MiB fixed-length body limit. Relay to the built listener. Observed /dashboard/ → 308 → /dashboard → 200, loaded hashed JS, production setup 404, wrong-origin sign-in and Media upload 403. The Dashboard rendered sign-in and authenticated navigation in Chromium. Send the email-verification challenge and sign in with password, same-browser challenge and captured eight-digit code. Cookies included Secure and HttpOnly. Two listeners read the same protected object. Sign-out on one made both return 401. Actual proxy address trust, chunked limits and coordinated failover still require site tests.
5. **Content and Media.** POST a 68-byte PNG at `/api/admin/management/v1/media/asset/upload?filename=test.png`. Compare the authenticated file response. A 1,048,577-byte request returned 413 at the proxy. The Management handler also checks declared lengths, generally 1 MiB, 100 MiB for upload routes and 17 MiB for transfer uploads. A PDF uploaded but was correctly rejected as the image cover. Update alt by version. Create News and in B/C add Polish Wieści with createLocale. Publish all with current version and confirmShared. Verify English with POST /api/content/v1/query and both locales, author ID and cover through authenticated Operations. Restart and recheck. An unreconciled Media index blocked deletion. After reconciliation, referenced deletion still failed and unreferenced deletion succeeded. A restored draft accepted a replacement upload while the published cover retained the original. No in-place object overwrite was assumed.
6. **B.** Register a module Job demo.square with Zod number input returning its square. Enqueue 9 twice with one idempotency key and schedule 12 every 5,000 ms with overlap skip. Without a worker it stayed queued. The CLI worker produced 81 and two 144 results. Pause the schedule. Hold a 77 invocation for three seconds and kill the worker after the running claim. Its replacement returned 5,929 on attempt two after lease expiry. A normal control took one attempt. Replacing the HTTP process preserved the login and published query.
7. **C.** Adapt the [workflow example](../aonida/workflows.md) to create an author named Durable. Ship pending Order 0001 through shipOrder. Stop with the workflow and square queued and one accepted delivery. Upgrade as below. Start two HTTP processes together. Both served the same cookie and content. Two groups of eight POST queries at concurrency four per listener returned 16/16 HTTP 200. Run two independent Apps with `createBullMQRunner({ connection: { host: '127.0.0.1', port: 16365 }, queueName: 'demo15', batchSize: 1, jobs: app.jobs })`. Both logged turns of one workflow. Verify succeeded output by loading its author, shipped order and completed square. Stop disposable Redis, enqueue another 77, observe one queued execution, restart Redis and verify 5,929 on attempt one. Close runners then Apps. The installed Orders harness separately verified shipment activity, rollback after denied writes, duplicate rejection, delivery, Dashboard permissions and revocation. No cross-host throughput or external exactly-once inference.

## Upgrade and paired recovery

The framework boundary above changes public contracts while retaining database history. A separate application change added nullable author.bio. Registration and setup were retained. No starter regeneration or automatic migration occurred. Generating with an added localized article field hit the reference projection guard. That path remains subject to [explicit reconciliation](performance-reliability-closure.md#3-playground-storage--verified-by-design), including the Playground's 111 statements. No historical edits or automatic adoption. A generic generation failure with pending Orders history cleared after reviewing status and applying that owner first.

Hold an ACCESS SHARE lock on author in the disposable database. Cancel the waiting ALTER via PostgreSQL while the installed migrate command runs. It failed with bounded generic output. The column was absent and migration status matched the pre-attempt pending report. Release the lock, rerun the reviewed migration, check histories and repeat generation. One migration applied and the second diff was empty. Cancellation before DDL and the migration suite's interruption after DDL do not settle a lost commit response. No automatic rollback or mixed-version rollout was demonstrated.

Stop every writer before both copies. With PostgreSQL client connection settings pointing to the fixture and the same provider ID in the replacement, the timed core was

```sh
pg_dump -Fc -f paired.dump charlie
cp -a charlie-media paired.objects

createdb recovered
pg_restore --single-transaction --exit-on-error -d recovered paired.dump
cp -a paired.objects recovered-media
diff -qr charlie-media recovered-media
```

One run took **217 ms to back up** and **533 ms to restore** through object copy, excluding verification and service startup. Source database 13,260,479 bytes, one 68-byte PNG plus metadata. Both databases reported two queued executions, one accepted delivery and one administrator. Migration status matched byte-for-byte, including 35 application entries and owner statuses. Doctor reported initialized. Start with matching keys, new database URL and storage root, read-only application tree, writable scratch and no external targets. Readiness succeeded in 1.456 s. Fresh login, published records, relationships, Media bytes, Orders, new upload/delete and two jobs:process batches passed. The restored workflow completed. A separate Stage 13 Orders installation invited a reader through captured mail. The same application migration, upgrade and clean restore retained two users and the invited reader's role membership through Management. Fast-stopping PostgreSQL gave 503 readiness and restarting returned 200 and a successful authenticated check on the same host. These small quiescent samples establish no live snapshot, point-in-time recovery, hosted failover, RPO or RTO.

## Resource observations

One build and one selected lifecycle per row, warm caches, concurrent maintainer checks and no cgroup tuning. Elapsed build from shell time, launch to first successful direct readiness poll at roughly 50 ms intervals, RSS and high-water RSS from Linux process status near shutdown, CPU seconds rounded by ps, shutdown from SIGTERM to process disappearance. RSS includes runtime and application. Excludes PostgreSQL, proxy, Redis, SMTP, temporary test clients and OS. Connection samples exclude the observer. Idle pools shrink.

| Profile | Build s | Ready s | HTTP RSS / peak KiB | Worker RSS / peak KiB | CPU s HTTP / worker | Sampled DB sessions | Stop ms HTTP / worker |
| --- | ---: | ---: | --- | --- | --- | ---: | --- |
| A final minimal | 5.653 original app build | 0.926 | 146796 / 146904 | none | 1 / — | 3 | 49 / — |
| B | 9.875 | 2.684 | 141980 / 143932 | 139576 / 140532 | 4 / 5 | 3 | 30 / 125 |
| C upgraded | 6.948 | 1.909, 1.901 | 143000 / 147572, 141792 / 147920 | 157444 / 158964, 154800 / 156552 | 3 each / 3 each | 14 | 51, 53 / 52, 51 |

A longer A session reached 193,556 KiB on Bun and the Node replacement reached 249,428 KiB. B and C builds occupied 6,719,701 and 6,723,690 bytes. The designated scratch directories had zero residual files at sampling. Persistent C Media used 232 bytes of file content. No peak scratch measurement. Start a sizing rehearsal with 512 MiB per process plus separate database, OS and provider budgets. For C reserve 32 default App connection slots plus operational headroom. These are starting allowances, not measured minima. Size actual upload and processing workloads separately. No image size or sustained capacity result.

The [Stage 11 disposal probe](../../packages/aonida/scripts/measure-resilience.ts) repeated 120 Node App cycles in 21,073 ms with 480/480 workflow results, 24 descriptors, three listeners, zero live timers and zero residual files per sample. RSS ranged from 237,920,256 to 248,340,480 bytes. Cycle 30 saw one other PostgreSQL session after close. The next and all subsequent samples saw zero. A second 120-cycle diagnostic run added session counts immediately after close, after explicit GC and 100 ms later. All three counts were zero throughout. The original observation remains unexplained. No persistent growth in sessions was observed. This bounded development-mode probe supplements the production samples.

## Stage 10 and 11 obligation register

Retain the [Stage 10 ASVS 5.0.0 mapping and evidence](security-assurance.md), [Stage 11 fault matrix](reliability-resilience.md), [workflow settlement evidence](workflow-qualification.md) and [owner's B2 admission policy](../../SECURITY.md#release-and-deployment-boundaries). This register covers outstanding obligations from those reviews. It does not reclassify the historical 253-control assessment. The last column identifies who must supply further evidence and where it gates use. “Site” applies before admitting production traffic. Framework distribution has a separate decision.

| Obligation and original evidence | Current disposition and local evidence | Outstanding dependency / gate |
| --- | --- | --- |
| Common password ranking, ASVS 6.2.4 failed | **OWNER DECISION REQUIRED** · Still unmet. No ranked dataset ships. | Owner policy and rights review before claiming coverage. A blocker for that assurance claim. No automatic exception |
| Context and optional exclusions across five password paths | **VERIFIED** · Auth email integration reran setup, invitations, changes and both recovery paths including legacy verification | Site must verify its actual exclusions and hostname |
| Optional online breach screening | **EXTERNAL REQUIREMENT** · No live lookup. Retain the separate fail-closed policy and outbound disclosure | Site privacy, egress and outage decision if enabled |
| Initial administrator, invitation expiry, revocation and human-only boundaries | **PARTIALLY VERIFIED** · Protected setup, production route closure, invited user persistence, Orders and access suites. Setup failure guidance corrected | Site identity proof, token retirement, actual recipient lifecycle and credential inventory |
| Combined sign-in and independent mailbox | **PARTIALLY VERIFIED** · Password alone denied in auth suite, challenge binding and replay controls, Mailpit and fresh HTTPS login. Console delivery insufficient | Site delivery, independent mailbox recovery and reassignment. No phishing resistance or AAL2 claim |
| Account-bound operator recovery, session revocation | **PARTIALLY VERIFIED** · Suite exercises denial, wrong account, unavailable proof, approval and sign-in. Profile callback denies. No real approval service | Site must demonstrate enrollment-equivalent proof, atomic consumption under concurrency, expiry, interruption and audit |
| Human inactivity, absolute expiry and rotation, ASVS 7.3 | **VERIFIED** · Controlled-clock session suite, fresh sign-in and cross-process logout 401 | Site clock synchronization, secret rotation and cutover rejection of superseded credentials |
| Resource, field, key and workflow authority, ASVS 8 | **VERIFIED** · Offline grants, PostgreSQL and Orders tests retain denial, rollback, record filtering and current authority checks | Site custom roles, projections, extensions and tenant isolation require application review |
| OAuth, Remote MCP, delegated and offline authority | **DEFERRED** · Development-only evidence in [Stage 14](agent-experience.md). Combined production mode excludes it. Local stdio unchanged | No production Remote MCP. Owner and separate security review before changing this restriction. Revoke old grants independently |
| Public routing, trusted proxy, request limits and replicas | **PARTIALLY VERIFIED** · Local TLS, cookies, origin rejection, two-process reads and revocation. Forwarding policy belongs to ingress | Site must test listener isolation, abuse limits, client address, clock, TLS, log suppression and rolling replacement |
| Startup diagnostics and configuration | **CORRECTED AND VERIFIED** · Missing model initialization and production prerequisites reproduced, bounded diagnostics and installed retests above | Site still verifies actual secret storage, delivery and provider behavior |
| Dependency graph, archive hygiene and provenance | **PARTIALLY VERIFIED** · Frozen builds, two audits, installed file comparison, export checks and redacted diff scan | Repeat on exact release bytes and optional binaries. No claim about historical secrets, signatures or SCVS compliance |
| Licenses and notices | **RELEASE BLOCKER** · Stage 10 inventory remains applicable. Include libvips, MPL components, caniuse-lite and exif-parser license evidence | Human legal/owner clearance on shipped platform variants before distribution |
| Independent security review and release authorization | **RELEASE BLOCKER** · Single-agent technical review and automated checks only | Independent reviewer and explicit owner decision required. No package publication or deployment |
| App startup, shutdown, transaction, contention and dependency faults | **VERIFIED** · Lifecycle, pool, locking, rollback and transaction cases plus real fast database restart, worker replacement and Redis interruption | Site deadlines, provider cleanup and multi-host failover still require operational testing |
| Outbox, job leases, workflow settlement and uncertain effects | **PARTIALLY VERIFIED** · Stage 11 injected loss and replay tests plus current durable results, interruption and restored continuation | Site handlers need stable receipt storage and downstream reconciliation. No proof for arbitrary providers |
| Local objects, translation, email and media failure handling | **PARTIALLY VERIFIED** · Upload adapter suite, managed deletion and replacement, existing cancellation and failure tests, SMTP capture | Site storage durability, platform processors, provider reachability and real delivery |
| Migrations, database and matching storage recovery | **VERIFIED** · Explicit history checks, blocked migration cancellation and paired restore. Stage 12.1 reconciliation remains mandatory | Site backup encryption, permission model, reconciliation, restore drill and cutover authorization |
| Live consistency, PITR, RPO/RTO and hosted recovery | **EXTERNAL REQUIREMENT** · Only paused local copies verified | Site needs representative backup infrastructure, failover exercise and recovery objectives |
| Long-running stability and operational visibility | **PARTIALLY VERIFIED** · Bounded process samples and repeated disposal checks. Doctor, readiness, heartbeat and durable results are complementary | Site soak, monitoring, alerts, queue progress and capacity limits. No leak-free lifetime claim |

## Operational comparison

Documentation comparison only, consulted 16 December 2026. These systems solve different deployment problems. No competitor benchmark or equivalent security claim.

| System | Documented deployment choices | Consequence for aonida |
| --- | --- | --- |
| [Payload](https://payloadcms.com/docs/production/deployment) | Next.js build and hosting, database adapters including PostgreSQL and MongoDB, persistent uploads or storage adapters, explicit [migrations](https://payloadcms.com/docs/database/migrations) and [Jobs](https://payloadcms.com/docs/jobs-queue/overview) runners | A separate frontend and Next.js are optional here. Document who actually runs scheduled work and transfers assets |
| [Directus](https://directus.com/docs/self-hosting/deploying) | Published Docker image, database and persistent files. [Redis coordination](https://directus.com/docs/configuration/synchronization) for multiple instances and shared features | Aonida's native claims work on PostgreSQL alone. Its loopback listener and missing image recipe leave more packaging work to operators |
| [Strapi](https://docs.strapi.io/cms/deployment) | Node application and admin build, database choices including SQLite, [Docker recipes](https://docs.strapi.io/cms/installation/docker), [application cron](https://docs.strapi.io/cms/configurations/cron) and [migrations before schema sync](https://docs.strapi.io/cms/database-migrations) | PostgreSQL and explicit reviewed migrations impose a higher entry cost. Keep scheduler ownership and shared uploads explicit across replicas |
| [Medusa](https://docs.medusajs.com/learn/deployment/general) | Production guide separates server and worker modes, builds a deployment directory, migrates and synchronizes links, and configures PostgreSQL, Redis-backed services and file storage | C can adopt workers independently. Redis remains optional for native execution. Requiring a second source layout for maintenance is an operational disadvantage |

**Decision and backlog.** A supports ordinary editing with proportionate compute, though secure email, proofing and PostgreSQL are real fixed costs. B adds native scheduling without queue infrastructure. C demonstrates useful coordination within one host. Keep the freeze. Revisit a single built maintenance/worker artifact, leaner runtime dependency closure, a tested non-root image recipe and proxy topology, clearer pending-owner and projection diagnostics, model-drift evidence, independent runner progress and delivery alerts, and longer soak and multi-host testing. The comparison gives no reason to add mandatory infrastructure.

## Verification basis

From isolated frozen exports use [quality gates](../quality-gates.md) plus `bun audit --production`. Set `AONIDA_TEST_POSTGRES_ADMIN_URL` to an isolated loopback admin database, `AONIDA_JOBS_REDIS_URL` to disposable Redis and `MAILPIT_SMTP_HOST`, `MAILPIT_SMTP_PORT`, `MAILPIT_API_URL` to the capture service. Run the integration commands below sequentially against stable output. Never rebuild a package while running its test readers.

```sh
bun run --filter @aonida/modules test:integration
bun run --filter aonida test:postgres
bun run --filter @aonida/jobs-bullmq test
bun vp test --maxWorkers=1 tests/integration
bun run --filter @aonida/cloudflare-upload test
bun run test:migrations
node --expose-gc packages/aonida/scripts/measure-resilience.ts
```

All 14 build tasks, public TypeScript, tooling, architecture, i18n, exports and coverage thresholds passed. 426 offline tests. V8 aggregate line coverage 13.71% excludes integration coverage. Both audits reported zero advisories (846 full, 608 production). Integration counts are 76 module, 147 framework PostgreSQL, two BullMQ, six cross-package, four upload adapter and 17 migration tests. [Orders harness](../../examples/orders/README.md#maintainer-verification) used installed packages and Chromium. MCP regression coverage came from the offline suite. No changed protocol or production remote access. Removing the exact missing-origin template in an isolated copy failed the new diagnostic test. The restored control passed 14/14. The setup test failed on the old generic advice and the corrected auth email suite passed 11/11.

The delivery pull request records exact hosted checks and integration. Same-agent source, diff, authorization and evidence review. No independent human approval.
