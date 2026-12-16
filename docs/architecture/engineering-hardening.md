# Stage 15.2 · Engineering and security hardening

16 December 2026. Private qualification under feature freeze. Baseline `4eb673b6f072ef4f71746d874447536dfd1465e4` (PR #12). The only framework implementation change is `46a269b0c7d5ec4ef5f1d7e7cf1515dc58a0eef4`. Docker runtime inputs and the mixed driver are in `5d6b083`. Subsequent changes cover tests, inspection, tooling and evidence. See [security and ASVS](security-assurance.md#stage-152--control-reconciliation) and the [existing decision register](outstanding-qualification.md). No publication, external assurance or Stage 16 work.

## Measurement and regression protection

[Raw counters by workspace package and domain](stage-15-2/coverage.tsv) include untouched files. Domain rows subdivide packages. They must not be added to their parent. Dashboard code is grouped separately within both packages. The first four percentages below follow V8's two-decimal truncation.

| Run | Tests | Lines | Statements | Functions | Branches |
|---|---:|---:|---:|---:|---:|
| Integrated base, offline | 428 | 13.61 | 12.23 | 9.44 | 11.54 |
| Base, integrated with default resolution | 613 | 27.07 | 24.55 | 22.66 | 21.67 |
| Base, integrated with source resolution | 613 | 31.55 | 28.63 | 26.02 | 25.43 |
| Final, offline | 441 | 13.99 | 12.62 | 9.85 | 11.92 |
| Final, integrated with source resolution | 626 | 31.84 | 28.93 | 26.34 | 25.74 |

The historical 13.72% preceded the integrated deployment example (353 lines). Its baseline is preserved. The restored offline denominator is 45,349 lines and the final one is 45,435. Additional configuration, example and tooling code accounts for the change. The final source run covers 14,471 lines versus 14,312 at the base. The 4.48 percentage point difference between the two 613-test runs is measurement only. Compiled package imports can reach excluded dist files. One isolated Jobs mutation survived exactly that way.

Use a fresh frozen install, build the workspace, then run `bun run test:coverage` and `node tooling/testing/coverage-report.mjs coverage/coverage-final.json BASE`, substituting the desired Git revision. For integrated coverage set the PostgreSQL admin URL, BullMQ Redis URL and Mailpit variables described below, then run `bun run test:coverage:source` and use `coverage/source/coverage-final.json`. Save reports before rerunning coverage. Source mode resolves exact workspace names through the architecture map. The stale MCP entry now points to the same implementation staged for distribution. Normal package and consumer gates continue using actual exports. Run each report in its measured workspace. Changed-line counts cover executable statement start lines in packages, using the maximum hit count on a shared line. Check source paths against the tested tree. **18/19 changed production lines** ran. The unhit line rethrows an unexpected non-TypeError from the two pure validators. Both validators reject invalid supported input with TypeError.

V8 coverage includes JS and TS under packages, apps, examples and scripts, including unimported source and tracked reference, generated consumer and maintenance code. Existing excludes cover tests, declarations, configs, dependencies and generated build directories. No denominator exclusions were added. Per-package sums agree with V8 for all four counters. Source-mapped assertions and the configuration and Jobs mutation locations were checked. No blanket source-map fidelity claim. Do not merge unrelated reports by adding percentages. The integrated run measures one Vite graph, including PostgreSQL, modules, cross-package, migrations and BullMQ. The Cloudflare environment, Chromium, independently spawned CLIs, packed consumers and Docker processes have separate functional results without V8 credit.

### Risk and effectiveness

| Area | Source lines before → after | Final branches | Residual risk |
|---|---|---|---|
| Authorization decisions | 45/45 → 45/45 | 112/114 | Legacy compatibility and independent grant review still matter |
| Password codec and policy | 16/16 → 22/22 | 33/33 | Data provenance and actual deployment controls |
| Authentication | 438/597 → 441/597 | 481/853 | Provider errors, optional delegated paths and site recovery |
| Management policy | 110/419 → 164/419 | 267/868 | Many route and role permutations, especially compound operations |
| Field access | 161/205 → 171/205 | 216/336 | Complex relationship and projection variants |
| Application lifecycle | 48/52 → 48/52 | 53/69 | Exceptional teardown |
| Database | 977/1068 → 977/1068 | 861/1126 | Adapter errors and rare DDL branches |
| Local Content API | 1389/1848 → 1389/1848 | 1647/3003 | Version, projection and multi-locale combinations |
| Jobs runtime | 193/226 → 193/226 | 212/320 | Cancellation and backend failure interleavings |
| Workflows | 543/562 → 543/562 | 633/693 | External receiver reconciliation |
| SDK | 100/109 → 100/109 | 150/186 | Optional responses and consumer-specific contracts |
| CLI package | 45/208 → 58/208 | 52/208 | Most commands run in separate processes |
| DeepL | 0/15 → 15/15 | 24/25 | Synthetic HTTP boundary only |
| Media processor | 0/228 → 46/228 | 28/350 | Native conversions run in a separate consumer |

The main application and module Dashboard trees account for 16,909 lines. Browser checks cover sign-in, document loading and reload, leaving most interaction states unmeasured. The administrative HTTP adapter alone had 2,985 missed statements at baseline. Its large collection of endpoint branches requires per-operation and role evidence. A projection check cannot establish safe persistence, and one tested resource does not qualify every module. The Public API planner, Media variants, localized content, composition errors, generated CLI routes and transfer formats retain real regression risk. The 90% critical and 80% core objectives are **not generally met**. Preserve these gaps in review. Do not use the aggregate or a passing threshold to infer readiness.

### Mutation trials

Stage 10 targeted a different 66-mutant authorization population, reaching 56 detections with ten diagnostic text changes remaining. Here each single change was applied only in an isolated disposable source copy, with the original restored in a finally block. Use the same focused suites under `bun vp test --config coverage.config.ts --maxWorkers=1 --testTimeout=30000` and verify a changed assertion, then repeat unmodified. Keep synthetic databases separate. No score aggregation across campaigns.

| Disturbed behavior | Detecting suite |
|---|---|
| Digest membership, rolled UTC day | password, config-validation |
| Proxy address and admission reset boundary | authentication-policy |
| Draft authority and upload field grant | authorization, editorial-grants |
| Temporary cleanup and provider classification | local storage |
| Recovery approval, rotation lifetime | authentication-email.integration |
| Individual session revocation | access-control |
| Read-only transaction | transactions |
| Idempotency and persisted completion result | jobs |
| Atomic workflow checkpoint | workflow-checkpoint |
| Incoming reference protection | reference-index |
| Publication error for an unpublished reference | content |

First pass 15/17. The Jobs test loaded the unchanged compiled export. Source resolution exposed the dropped result. The content case had published its reference too early to observe the wrong error. It now checks the error, absence of publication, retained draft and successful retry at the same version once the target is published. Both corrected trials produced assertion failures, giving 17/17 targeted detections. No timeouts credited. This small deliberate sample is not a global mutation score.

## Verification procedure

Use Node 26.13.1 and Bun 1.4.5 on Linux. Start from a clean archive of the reviewed tree. Run these commands in order, preserving outputs outside the checkout. Use disposable PostgreSQL 18, Redis 7 and Mailpit. Set `AONIDA_TEST_POSTGRES_ADMIN_URL`, `AONIDA_JOBS_REDIS_URL`, `MAILPIT_SMTP_HOST`, `MAILPIT_SMTP_PORT` and `MAILPIT_API_URL` in the private shell. Without these the suite can skip service-dependent behavior or target a local development fixture. Reserve the entire test cluster for one suite. The cleanup regression compares the cluster-wide list of generated databases. Two simultaneous runs on one cluster produced 146/147 when a second database appeared between snapshots. It subsequently disappeared. A dedicated cluster passed 147/147 with unchanged assertions.

```bash
set -euo pipefail
bun install --frozen-lockfile --ignore-scripts
bun run check:dependencies
bun audit
bun audit --production
bun run check:ci
bun run test:integration
bun run test:migrations
bun run test:coverage:source
node tooling/testing/coverage-report.mjs coverage/source/coverage-final.json
```

Local gates ran as the root checks and individual integration commands. Build 14/14, public TypeScript contracts, tooling, two architecture checks, localization, exports, offline coverage, modules 85/85, PostgreSQL 147/147, BullMQ 2/2, cross-package 6/6, migrations 17/17 and Cloudflare adapter 4/4 passed. Module results include offline tests and must not be added to the integrated count. For expensive container qualification follow the [private examples](../../examples/production/README.md). CI retains the fast offline job, protected branch policy, full history, read-only contents, unpersisted credentials, pinned actions and digest-checked Gitleaks. JSON coverage, password-policy line/function budgets and archive checks run through existing gates. Stateful infrastructure remains opt-in.

## Distribution and candidate reproduction

The root lock SHA-256 is `7384ce8ff5612232456c09d5800badcb9b2cedc746fcd691f0e39407588261fa`. No dependency or license policy changes. Both revisions have 15 workspace references and 917 external entries with SHA-512 integrity values, including 219 OS/CPU-conditioned entries. Across workspace manifests the distinct dependency, development, peer and optional name counts are 84, 70, 4 and 2, respectively, with overlap. The installed Linux workspace contains lifecycle scripts from SWC, esbuild, msgpackr-extract and workerd. Only esbuild and msgpackr-extract hooks occur in the production fixture. Installation disabled lifecycle scripts. Build commands explicitly compile TypeScript, stage implementations and notices, compile Dashboard styles and bundle the configured application. No confirmed unused dependency justified changing the general package graph.

Bun audit reported zero advisories across 846 checked workspace packages and 608 under the production filter, plus 550 checked for each packed Orders and Docker installation. Counts are audit-tool populations, not installed paths. No inferred coverage of OS, binary or future advisories. The installed [application inventory](stage-15-2/distribution.tsv) covers 497 build paths, including 74 direct framework dependencies, two optional, two consumer and 419 transitive. Runtime retains 285 (46, 2, 2 and 235). Dashboard attribution was regenerated in a network-isolated inspection build with identical assets and 203 name/version matches with license text. Tenants must still review platform package licenses, assets and downstream obligations. See [Stage 15.1 notices](outstanding-qualification.md#distribution-and-verification).

`npm sbom` rejected the local Bun file dependency as invalid. The example instead derives an application CycloneDX 1.6 inventory directly from the installed paths and Dashboard matches. It includes 399 unique component references and validates against the [CycloneDX schema](https://cyclonedx.org/schema/bom-1.6.schema.json). Two runs were byte-identical (SHA-256 `a0031d8fbbf06be4ef1d1c53c9466f888059edfd6c8769e3e9c7f784d5656206`). See also [89 unchanged Debian packages](stage-15-2/debian.tsv). The SBOM is a component list, without a transitive edge graph or legal clearance.

| Local archive | Files | SHA-256 |
|---|---:|---|
| aonida | 1311 | `a2716bd80196631468a9b1c2b8b438a7a325e4e38e8b0bdd0a73510076ff21b5` |
| @aonida/sdk | 6 | `a7bf13d046f8e331e19e645239800b733de2204c248f7d0a945f1a85b4a2b559` |
| create-aonida | 34 | `a402e37246c2298d19e86e47613200a0003b3e795fe2052c8c46b55802c7d3ed` |

For each approved candidate, record Git tree, toolchain and lock hashes. Build in a fresh private directory and run `bun run check:exports`. The gate now compares actual Bun and npm preview manifests and checks operational filenames and redirect MIT content. Negative copies with an empty key file and incomplete notice failed. Pack each of the three packages with `bun pm pack --ignore-scripts --filename ABSOLUTE_PATH` from its package directory. Hash and list each tar, extract into separate clean directories, scan contents with redaction, install the exact local files in fresh consumers and compare installed files to the extracted trees excluding Bun metadata. The three comparisons passed. Gitleaks scanned the extracted framework. The installed SDK loaded without a framework dependency, the creator generated a new starter and the starter built against the local archive. Installed Orders passed type checking, HTTP, shipment, denial, rollback, duplicate rejection, durable delivery, revocation and disposal. Reproduce with the [Orders procedure](../../examples/orders/README.md).

### Runtime composition

Node 26.13.1 on bookworm-slim, Linux x64. Desktop image inspection includes storage accounting beyond uncompressed history, so do not sum the two columns. The clean build used the preserved consumer lock `8dfe2ee6195f65b5bdf8794c16adc8c58c2ac16aa9912e06d4d7256e2679f0f3`. Image ID under load `sha256:23c153cfd21e397bd85b7a36a985fb9cf0432f79ffa7692d8cb3fc53db9ea18b`. A separate uncached build matched the runtime inventory and SHA-256 of every one of 12,988 regular files under /app. This does not establish identical layer metadata or registry provenance.

| Measurement | Before | After |
|---|---:|---:|
| Desktop image bytes | 867,597,769 | 548,848,539 |
| Base image bytes | 348,674,858 | 348,674,858 |
| Approx. uncompressed history MB | 711 | 433 |
| Dependency layer MB | 440 | 162 including retained notices |
| Compiled build / migration layers | 6.88 MB / 143 kB | unchanged sizes |
| /app tar gzip -1 bytes | 91,024,011 | 37,418,891 |
| Repeated file content bytes | 11,989,098 | 3,531,993 |
| Native .node bytes | 35,449,160 | 64,696 |
| Maps / declarations bytes | 57,507,598 / 31,191,954 | 1,179,741 / 0 |
| Other TS-family source bytes | 11,904,326 | 9,493,666 |
| Both targets with lock preparation | 65.736 s | 142.364 s |
| Runtime target incl. prerequisites, uncached / cached | no equivalent isolated measurement | 49.823 / 7.481 s |

Stage 15.1 originally recorded 867,593,673 bytes and 66.105 s, or 21.773 s cached with both targets. The local reconstruction differs by 4,096 bytes. The two-target wall time regressed under concurrent verification, including 53.4 s exporting the builder. Do not infer a clean-build speedup. The compressed application tar is a proxy, not a registry transfer size. The base layers include Debian (~85.3 MB) and Node tooling (~179 MB including a 146,828 KiB executable). The runtime keeps the supported ABI, certificates, migrations, notices and production closure. No separate dev installation, package cache, Bun executable or build workspace is copied. The project image retains full maintenance tooling. The remaining large paths include country flags used by schema validation, Media inspection, formatting and compilation dependencies reachable from the CLI, React rendering, rich text and database libraries. Retaining installed packages avoids hand-trimming dynamically selected assets. Optional Sharp and FFmpeg remain separately provisioned. The packed consumer completed 900 image conversions and 180 audio operations with failure, cancellation and admission checks. At idle there were zero temporary files, 22 descriptors and zero reported active handles.

### Compatibility and timing controls

On internal Docker networks, fresh A/B/C reached healthy listeners in 6.623/7.044/8.637 s measured around the complete serve helper. For C, container start to runtime started was 3.94/3.81 s for the listeners and 4.16/3.70 s for workers. All used UID/GID 1000, read-only roots, writable temporary storage and an initialized Media volume. The one-time builder owns migration and setup. A and B recreated PostgreSQL and HTTP, B also replaced its worker, then read the original data and wrote again. Chromium 159 loaded Dashboard, signed in via captured mail and reloaded the authenticated page successfully.

A separate A fixture ran the previous and optimized images in old/new/new/old order, recreating the application and edge over one populated database and Media volume. From the client run two parallel HTTPS requests to the same content query as soak.mjs every 500 ms. Discard five warm-up pairs then keep 50 pairs per start. Require the exact published title. All 400 reads succeeded. Container start to runtime started was 3.445 and 1.992 s before versus 2.073 and 2.302 s after. Pooled p50/p95/p99 per image were 8.16/14.36/20.40 versus 8.58/15.90/20.83 ms. A 1.54 ms p95 difference on this shared host cannot isolate the effect of image composition. Do not equate these paired reads with the two-replica workload.

In separate C drills, four Redis interruptions (lost, repeated, retained, replacement) each recovered a pending PostgreSQL result of 6084 in one attempt with one recurring schedule. The other listener served 80/80 reads through replacement. Read-only Media failed as a provider error and staged cleanup was reconciled. Logout invalidated both routes. During PostgreSQL interruption each listener returned readiness 503 and liveness 200, then readiness 200 with successful reads and a new write. The paused backup took 9.133 s, the isolated restore and comparison 9.803 s. All 46 populated table hashes and two filesystem entries matched before admission. The pending square returned 6241 in one attempt, 17 jobs and two workflows succeeded, one delivery was accepted. Login, localized published references, Media bytes, subsequent write, upload and removal passed. Preserve the prior uncoordinated 404 counterexample and the [write pause and key escrow procedure](../../examples/production/README.md#verified-recovery-drill-c). No hosted failover or recovery-time guarantee.

## Corrected production runtime

Linux x64 Docker Desktop, Node 26.13.1, profile C, two HTTP processes behind private TLS, two BullMQ workers, PostgreSQL 18, ephemeral Redis 7, Mailpit and shared Media. The [driver](../../examples/production/soak.mjs) started at 19:32:06.568 UTC. Detached client logging, a separate PostgreSQL sampler and 15-second process samples were collected before stopping services. Times are relative to driver start. Process offsets use container start plus the monotonic sample timer, so alignment is approximate.

[Traffic](stage-15-2/traffic.csv) contains one warm-up and 30 complete measured windows over 1,800.440 s, four concurrent HTTPS reads each second split evenly between replicas. **7,200 correct reads at 4.00/s** with zero rejections, transport errors or wrong bodies. Every ten seconds a separate client App used the authenticated actor for a localized draft edit, read the 68-byte asset and requested a local translation suggestion. Each occurred 180 times. These writes are Local API timings. Each minute checked the square result, successful durable workflow and shipment response. Outbox progress was verified independently.

| Median of window percentiles, ms | p50 | p95 | p99 | Worst p95 | Worst p99 | Slowest edit |
|---|---:|---:|---:|---:|---:|---:|
| Stage 15.1 | 11.39 | 26.09 | 39.54 | 66.07 | 101.59 | 407.86 |
| Stage 15.2 | 12.88 | 31.02 | 43.59 | 94.48 | 205.73 | 513.29 |

Tail latency was higher. During minutes 1–18 with concurrent builds, coverage, integration and recovery activity median p95 was 42.05 ms. In minutes 19–30 it was 11.64 ms. This descriptive split and the alternating A trial above suggest sensitivity to host load. Neither isolates a causal change. This workload adds one shipment per window. It does not measure saturation, hosted availability or unlimited stability.

[Resource series](stage-15-2/resources.csv), 120 samples per process during sustained work. MiB medians of first eight and last eight active samples and samples 20–62 s after activity. CPU is process CPU time per wall time as a fraction of one logical CPU. FD counts include sampling. Temporary entries exclude the metrics file.

| Process | RSS first → last → idle | Heap first → last → idle | External first → last → idle | CPU | Active resources | FD active → idle |
|---|---|---|---|---:|---|---|
| HTTP | 163.80 → 127.11 → 127.34 | 75.33 → 72.44 → 70.40 | 9.35 → 10.78 → 9.37 | 1.61% | 7–15 | 24–27 → 23 |
| Peer | 158.20 → 122.30 → 121.38 | 72.01 → 67.50 → 68.75 | 9.29 → 9.60 → 10.44 | 1.52% | 9–15 | 24–27 → 23 |
| Worker | 161.95 → 124.35 → 124.54 | 76.05 → 71.12 → 68.59 | 9.05 → 9.94 → 8.95 | 1.29% | 10 | 23 → 23 |
| Worker 2 | 164.11 → 124.93 → 124.66 | 76.67 → 70.92 → 70.35 | 9.12 → 9.80 → 9.61 | 1.59% | 9–10 | 23 → 23 |

No extra temporary entries. Final active RSS was below Stage 15.1's 138–145 MiB range. Idle RSS stayed higher than that run's longer idle observations. No sustained accumulation was demonstrated. No forced collection in the application. [Database samples](stage-15-2/database.csv) show 8–11 clients, zero queued or failed at sampling instants, up to one running. Sampling can miss transient work. After 60 seconds idle both TLS probes returned the expected body. Both listeners and workers exited zero on termination with zero client sessions remaining. Final SQL after shutdown counted 96 successful squares (31 workload results of 121, one seed and 64 scheduled), 64 workflow job executions, all single attempt, 32 successful workflows, 32 shipped orders and 32 accepted deliveries including seed and warm-up. Article revisions reached 192 including six initial revisions. The last sample preceded the final scheduled completion.

## Stage 15.3 follow-up

The [maintainer matrix](../quality-gates.md#stage-153-maintainer-checks) distinguishes the existing private job from optional local qualification. No hosted job, runtime package, publication path or external analysis service was added.

| Capability at the base | Decision and evidence |
| --- | --- |
| Implemented and verified | Bun frozen install, Vite+ build, strict TypeScript, declaration consumers, Dependency Cruiser graphs, localization, archive export checks and offline tests remain the primary gates. Vite+ type-aware checks cover selected build tooling. They do not lint all framework internals. |
| Existing but incomplete | The Management snapshot matched an invalid generator. Six pointers across 146 operations lacked five response schemas. The correction only adds those schemas. Real authenticated starter requests exercise both profile methods and both directions of team role membership. Branch and browser coverage remain incomplete. |
| Missing and justified | Added direct development dependencies Ajv 8.20.0, OpenAPI schemas 2.1.0 and fast-check 4.3.0 (MIT). Ajv was already transitive. The numeric oracle uses bigint arithmetic and independent half-even tie decisions. No third-party service receives the contract. |
| Existing but incomplete | The root instruction file was 57,111 bytes. The 14,907-byte root now routes maintainers to three private guides. The distributed block stays separate. Graphify remains an optional navigation aid. Confirm its findings against source. |
| Existing but incomplete | The coverage reader now rejects invalid counters, non-workspace files, missing maps and incompatible diffs. The Stage 15.2 replay had a negative implicit-else count in admin-api.ts. Preserve raw V8 totals separately if strict reporting fails. Do not repair counters by clamping. The configuration rethrow has no observed ordinary failure beyond the two validators' documented TypeErrors. |
| Existing but incomplete | The CLI no longer removes a pre-existing sibling .part file or overwrites a concurrent destination. No-force publication requires hard-link support on the target filesystem. Unsupported filesystems fail safely. Two Dashboard header landmarks close the observed axe region findings. |
| Incompatible with the current gate | Enabling noImplicitReturns immediately produced 23 diagnostics. Keep these for individual review. Explicit overrides and switch fallthrough checks passed after four override annotations. |
| Redundant for tested cases | The TypeScript service and real packed consumers cover the selected editor and resolution cases without TSTyche, Attest or API Extractor. A read-only local registry avoids Verdaccio write paths. No second OpenAPI linter, Stryker replacement or component explorer is required for these cases. No equivalent claim is made for broad API diffing, dead exports, advisory databases or visual comparison. |
| Externally blocked | Security assessment, provider evidence, deployment qualification, legal decisions and release approval retain their [existing identifiers](outstanding-qualification.md). |

The local Stryker campaign covered transport.ts lines 139–142, exact-number.ts 16–19 and authorization.ts 125–129. The first run killed 83 of 102, the second 99 and the third 101. One survivor replaced the machine discriminator with true in a secret-kind check. Only machine actors have that kind in the trusted actor union. Reassess equivalence if the union changes. No timeouts or invalid mutants were counted as kills.

In the private image trial the final framework archive SHA-256 was `9460a961b70949b4a0e4f72527c5e54e4f61724c33b41ca43fefa94b2504d3f3`. Image ID `sha256:8ea35e1206b6fe9cc96590ec66ad8b1bf0274f610af03ce971409c95fc972811` measured 548,849,828 bytes. The CycloneDX 1.6 inventory had 399 components, 285 installed packages and 510 edges including application dependencies. CycloneDX CLI 0.33.1 validated it with an explicit 1.6 target. The separate browser record had 203 package/version matches with license text and the OS list had 89 entries. These records establish neither provenance nor redistribution rights. The earlier component-only digest was not reproduced. The CLI file operation, schema and landmark changes did not change the deployment topology, worker lifecycle or sustained workload assumptions.

### Upstream comparisons

Inspected executable workflow paths at [Vendure](https://github.com/vendurehq/vendure/tree/0be0538/.github/workflows), [Medusa](https://github.com/medusajs/medusa/tree/34b0389/.github/workflows), [Open Mercato](https://github.com/open-mercato/open-mercato/tree/ff6455c/.github/workflows), [Laravel](https://github.com/laravel/framework/tree/c2dfbab/.github/workflows) and [Payload](https://github.com/payloadcms/payload/tree/f594c60/.github/workflows). Vendure's conditional publish/install workflow informed the registry trial. Medusa separates framework lint and integration shards. Open Mercato scopes mutation jobs and uses advisory verification. Laravel exercises lower and stable dependency selections with database jobs. Payload runs type tests across compiler targets. Workflow definitions cannot establish branch protection. The local consumer trial exercises current resolutions, without claiming minimum transitive dependency or multi-compiler support.
