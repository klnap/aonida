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
