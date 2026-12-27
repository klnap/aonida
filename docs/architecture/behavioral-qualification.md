# Stage 15.3.1 qualification

Private Linux x64 review against the integrated Stage 15.3 tree `a545389005272f5696a86346571927ed6f286e9e`. Feature freeze remains active. Production Remote MCP stays disabled. Public release remains blocked. No external security, legal or production approval is implied.

## Authorization and client contracts

The dependency and impact routes carry a model parameter. A cross-model field check inside the branch for routes with no model parameter therefore never ran. A reproduced 200 became a 403 with neither service called. The corrected secret-key path requires complete read grants across the schema and still validates the source model. This deliberately conservative rule does not infer a smaller set from an untrusted request. No new permission or public API was added.

The clean Vite Task build orders modules before framework assembly. Running a single package build can reuse stale module output. Use the root build after a module change. A clean 14-task build at `3787c9b` matched the image archive's compiled management-policy.js byte for byte. The same six suites passed in source and ordinary resolution (56 tests in each run, overlapping). PostgreSQL grant revocation and restoration exercised Management HTTP, CLI and Local MCP. The property checks use reproducible seeds 153101, 153102 and 153103 with 100, 150 and 120 runs respectively. Additional cases cover role projections, publication, invitation digest handling, stale assignments, user-specific layout state and concurrent revision checks.

The original consumer failure was ENOSPC during Yarn extraction after the three other installations. The four isolated homes accumulated on a 3.4 GiB temporary filesystem. A disk-backed TMPDIR passed, then removing each completed home and cache before starting the next manager passed on the original filesystem. Bun, npm, pnpm and Yarn each fetched all three archives through a read-only loopback registry and exercised imports, starter creation, managed instruction updates, CLI help and NodeNext/Bundler compilation. No dependency-age bypass, publication, credentials or new dependencies. The registry fixture uses fresh public third-party resolutions. It does not impose the workspace lock on downstream users.

TypeScript 5.8.3 and 5.9.3 passed the public declaration project. The 5.9.3 language service verified completions, literal hover and typo diagnostics. Qualified environment: Node 26.13.1, Bun 1.4.5, PostgreSQL 18, Redis 7, BullMQ 6.7.13 and optional Sharp 0.35.6. This is a tested configuration, not a support promise for unspecified version ranges. The worker emulator runs separately from the injected-fetch streaming tests. The latter exercise failed claims, incomplete and oversized streams, provider identity mismatches and signed receipts. SMTP adapter tests verify partial acceptance and no automatic retry after uncertain delivery. Real image tests cover transform order, JPEG, WebP, cancellation and reuse. No FFmpeg binary was provisioned for this run.

The OpenAPI self-test reads the repaired document from Git independently of the working candidate. oasdiff 1.45.0 and explicit operation identity checks rejected removal, rename, response, type, requiredness and enum regressions and accepted the optional input addition. Keep schema, reference, runtime and snapshot tests alongside this check.

## Mutation evidence

Use an isolated built copy outside the checkout and the command runner in `tooling/maintainers/stryker.access.json`. The access campaign detected 81/84 (initially 69/84). All 16 field-access and 26 record-access mutations were killed. Of 42 Management mutations, 39 were killed. No timeout, uncovered mutant or runner error. The remaining cases are retained in the denominator.

* At management-policy.ts:190, replacing the empty grant fallback with a string array is invalid for the declared grant type. At runtime the string contributes no path or read/write flags. The map cannot grant a declared field. Missing target grants are explicitly tested.
* At line 194, forcing the media fast path false or replacing the operation literal with an empty string falls through to another complete read check for a registered model. Both are equivalent for valid media collections. For an unknown model the fallback can deny earlier, changing the failure path. The original media service calls checkIdentity and modelFor before reading any document or usage. These are distinguishable invalid-input cases, not globally equivalent mutants. No test mandates admission of a nonexistent collection.

A separate campaign used the same runner with only application-documents.test.mjs and `packages/modules/auth/services/authorization/application-documents.ts:135-141`. Detection improved from 24/42 to 41/42 and then 42/42 after ID filters, invalid sorting, relationship target revocation for list, detail and singleton and an independent permitted scalar edit. No repository-wide mutation score is inferred.

## Supply chain and runtime

The historical Stage 15.2 inventory reproduces SHA-256 `a0031d8fbbf06be4ef1d1c53c9466f888059edfd6c8769e3e9c7f784d5656206`. The newer distribution.tsv changed @tokenizer/token 0.3.0 to 1.0.0, strtok3 10.10.0 to 10.10.1 and token-types 6.2.0 to 6.2.1. The current graph-enabled application BOM remains separate. Two generations compared equal and produced `17e4ff41cf67c7b8fc6a18d8029d3b8676e4f19024ddeb107139ae37a30b8e2b`. The application inventory does not cover Debian or the Node executable.

| Local image scan | All matches / unique advisories | High or critical matches / unique | Matches with fix, all / high or critical |
| --- | ---: | ---: | ---: |
| Trivy Debian before | 273 / 136 | 28 / 13 | 53 / 18 |
| Trivy Debian updated | 220 / 122 | 10 / 7 | 0 / 0 |
| Grype Debian before | 257 / 121 | 57 / 23 | 53 / 25 |
| Grype Debian updated | 204 / 107 | 32 / 17 | 0 / 0 |
| Each scanner, Node packages before | 46 / 46 | 28 / 28 | 46 / 28 |
| Each scanner, Node packages after npm removal | 0 / 0 | 0 / 0 | 0 / 0 |

Counts use the scanner's severity and advisory ID per artifact category. The initial and npm-free Debian counts agreed within each tool. The two tools disagree on severity and coverage. Trivy 0.77.0 database updated 2026-12-16 19:08 UTC, Grype 0.122.1 database built 06:19 UTC that day. Both rescanned the saved corrected archive locally with updates disabled. All remaining reported matches had no advertised fix in these databases. No inference about unrecognized artifacts, exploitability or future fixes.

Trivy reported no matches on the separate Bun production and development-inclusive inventories (504 and 924) or the 399-component application BOM. OSV-Scanner 2.7.1 read 935 entries and returned no results with the local npm database. Bun audit checked 849 and 608 packages. Syft 1.58.0 catalogued 666 lock artifacts and 1,065 original image artifacts. These tools count different things. Retain the graph BOM and Bun gates. Use local image scanning for OS visibility, Grype for independent comparison and Syft for inventory diagnostics. OSV added no actionable match here. No new mandatory CI job or service. The standalone tools use Apache-2.0 upstream licenses, including [Grype](https://github.com/anchore/grype/blob/v0.122.1/LICENSE) and [Syft](https://github.com/anchore/syft/blob/v1.58.0/LICENSE). This review does not clear binary redistribution.

Knip's initial inventory reported 135 files, 112 exports, 400 types, 27 dependencies, two development dependencies and three unlisted imports. It counted the explicitly invoked coverage config as unused, traversed generated router declarations, flagged a frozen reference application's Vite types and missed the optional Sharp peer owned by the assembled framework. Distribution dependencies include separately compiled module implementations. Public exports and starter inputs cannot be deleted on internal reachability evidence. Keep this inventory advisory until entry points, generated paths and ownership have been reconciled. No dependency removed.

The reviewed Dockerfile SHA-256 is `3eea20d6744e221f568c0f4fbacbbc41656a819105459eaccecf3ed021b84785` (committed as `5aa2723`). The recovered package archive is `f44918f89eca0e0465f9bd9f7a49317fc3895cd19e6032fe2c0ad2febd366336`.

Repacking the clean workspace at `3787c9b` and `fa1176d` reproduced the entire archive byte for byte. Later changes are tests, suite selection, classification and documentation. The original build did not record an exact Git HEAD inside the image. The artifact comparison and Dockerfile hash establish the tested inputs. The official node:26.13.1-bookworm-slim tag still pointed at the build's digest `sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9`. Re-pulling it would not replace the affected packages. Switching libc families or copying selected system libraries would require separate compatibility and notice review.

The historical and fresh unpatched images measured 548,849,828 bytes. Removing npm and npx in a child layer produced 548,870,691 bytes. Their lower-layer bytes remain but the runtime filesystem check found neither executable nor the npm tree. The signed targeted upgrade added a 29.5 MB uncompressed history layer and increased Desktop's reported total to 588,744,355 bytes (+39,873,664 vs npm-free). These measures use different accounting. All 18 package versions changed with no package added or removed, including libc6 2.36-9+deb12u15. Runtime package inventory stayed identical, Node exposed 118 bundled roots and the builder reproduced Dashboard assets with 203 license texts. Use a fresh no-cache rebuild for future advisory reviews and record the actual resulting digest. Do not infer bit reproducibility of a moving Debian mirror.

## Runtime

Profile C used image `sha256:d01f6d0f1480e7636767f8af3910f77150fa02690404317af87ffb1253430a40` on both servers, both workers and the client. The private HTTPS seed and check covered Dashboard assets, authenticated access, rejected uploads, publication, localization, shared media, Jobs and Workflows. The driver started at 22:25:25 UTC on 2026-12-16. After one warm-up window, 22:26:25.322–22:56:25.674 UTC yielded 30 complete windows (1,800.352 seconds). All 7,200 HTTPS queries returned the expected published value. There were 180 editorial writes, 180 media reads, 180 translation suggestions and 30 each of shipment, job and workflow checks. Both listeners passed after one idle minute.

Median window p50/p95/p99 were 10.71/23.26/34.42 ms. Worst window p99 was 343.98 ms and maximum write time was 832.44 ms. These are window statistics, not pooled percentiles. Local builds and tests shared the host. This workload does not establish site capacity.

| Process | RSS first / last / idle MiB | Heap first / last / idle MiB | CPU % of one core | Last / idle descriptors |
| --- | --- | --- | ---: | --- |
| cms | 157.45 / 141.03 / 140.41 | 74.19 / 70.28 / 71.05 | 1.43 | 24 / 23 |
| peer | 161.40 / 147.41 / 146.97 | 71.64 / 68.24 / 70.23 | 1.38 | 25 / 23 |
| worker | 187.30 / 143.59 / 143.75 | 76.17 / 70.36 / 68.51 | 1.17 | 23 / 23 |
| worker2 | 165.81 / 150.90 / 150.46 | 76.22 / 70.44 / 68.48 | 1.39 | 23 / 23 |

Each process had 120 active samples. Columns use medians of first eight, last eight and three idle samples after 15 seconds. CPU is the delta of process user plus system time divided by the observed sampling interval. Peak worker RSS was 218.06 MiB. No additional temporary entries were observed. Database connections peaked at 11 and fell to six after idle. The short series cannot rule out longer-term leaks.

After idle, four Redis interruption trials (lost, repeated, retained, replacement) each recovered a queued square with result 6084 in one attempt. A read-only media mount returned the bounded provider error and left one staged reservation. Reconciliation cleared it without adding stored files. Logout, login, upload and deletion passed.

Admission and workers stopped before a paired PostgreSQL and Media backup. The source had no remaining database clients. Restore into new volumes verified checksums and compared 48 populated table or file fingerprint rows before service startup. All migration histories had zero pending changes. Doctor reported unknown worker state while workers were stopped. After restart the pending square returned 6241 in one attempt. Login, publication reads, references, write, reconciliation, upload and delete passed. Final counts were 175 successful jobs, 33 successful workflows and 32 accepted deliveries. Both servers and workers exited zero with no remaining database clients. Retain the protected backup outside Git.

## Coverage and open work

The clean `fa1176d` build and local CI passed with 582 offline tests. The integrated run passed 755 tests across 140 files, including disposable database, module, provider, migration and cross-interface tests. Do not sum those counts. The separate Worker emulator passed four cases. Browser evidence covers nine representative states with no axe violations, not WCAG conformance.

| One invocation per revision | Global lines | Behavioral lines |
| --- | ---: | ---: |
| Stage 15.3 | 14,764 / 45,496 | 14,764 / 45,471 |
| Recovered fa68029 | 14,875 / 45,492 | 14,875 / 45,467 |
| Final fa1176d | 15,300 / 45,492 | 15,300 / 45,463 |

Global V8 lines 33.63%, statements 18,338/59,867, branches 17,824/64,338, functions 3,797/13,773. Behavioral lines 33.65%. Global includes all 667 files. Four additional reviewed wrappers removed only four uncovered lines from the secondary denominator (12 files, 29 lines total). Replaying the same recovered counters confirms no additional hits from reclassification. The authentication fix changed the source denominator. All four changed executable lines mapped to management-policy.ts and were hit. V8 truncation and the secondary report's rounding can differ by 0.01 percentage points.

See [package and domain totals](stage-15-3-1/coverage.tsv). The 90% critical and 80% core objectives remain unmet. Coverage is not a security guarantee. Rebuild the per-location inventory with the [gate matrix](../quality-gates.md#global-and-behavioral-coverage). Prioritize these remaining risks.

| Location | Covered lines | Remaining behavior |
| --- | ---: | --- |
| modules/auth/services/authorization/index.ts, record-access.ts | 45/45, 57/57 | Full line hits do not imply every permission combination. |
| modules/auth/services/authorization/management-policy.ts:35,45,100 | 334/415 | High risk, compound human role and request policies. |
| modules/auth/services/authentication/index.ts:175–190 | 445/597 | High risk, delegated scopes and malformed persisted grants. Production Remote MCP stays disabled. |
| modules/auth/services/authorization/application-documents.ts:160 | 74/75 | A prior complete-read check rejects partial localization before this projection. Resolve the intended contract before changing authority. |
| modules/auth/services/authorization/field-access.ts:83–100 | 194/205 | Cross-model computed dependencies. |
| modules/content/local-api.ts:55–61 | 1,389/1,848 | High risk, automatic redirects and transaction preconditions. |
| modules/media/api.ts:90–94 | 214/590 | Asset and rendition lifecycle, storage failures and cleanup. |
| providers/media/processing/index.ts:53–55,123 onward | 98/228 | Administrator-provisioned video and audio tooling, output limits and aborts. |
| aonida/src/dashboard/models/components/draft-recovery.ts:30 onward | 26/84 | Browser IndexedDB upgrade, quota and storage recovery. |
| aonida/src/dashboard/models/components/editorial-clipboard.ts:71–76 | 65/74 | Rich text identities and block reconstruction. |

Paths are relative to packages. Keep mixed components, custom hooks, accessibility decisions, generated files and unimported sources in scope. Pure presentation changes return to measurement when their digest changes.
