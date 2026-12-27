# Infrastructure-independent test quality

Baseline checkout `11744f5`. This checkpoint records an offline test and measurement pass. Historical qualification and release dispositions are retained in the [completion ledger](feature-completion.md).

## Verification status

- **VERIFIED** — Root unit tests, including the CLI and Local MCP validation suites. Tests run with infrastructure-backed suites excluded by filename and by the existing root unit-suite boundaries.
- **VERIFIED** — Coverage regression gates at 100% for Dashboard URL canonicalization and deterministic Media framing across statements, branches, functions and lines. Gates run only in coverage mode.
- **VERIFIED** — Both dependency graphs, localization, build tooling, Git whitespace and the delivery-range secret scan. A frozen install and all 14 build tasks passed in an isolated source copy. TypeScript passed for the framework, SDK, modules, BullMQ provider, Playground and consumer declarations against rebuilt exports.
- **PARTIAL** — Critical deterministic behavior. New and strengthened cases exercise delegated access and permission ceilings, expiration and resource scope of draft grants, error classification and redaction, numeric and pagination bounds, translation opt-in, Jobs recurrence inputs and timezone calculation, filter parsing, Rich Text anchors, Media geometry, CLI arguments and MCP loopback target validation. Coverage remains below the 100% objective across the broader critical implementation.
- **NOT VERIFIED** — PostgreSQL-backed lifecycles, migration effects, queue lease and delivery semantics, Better Auth provider behavior, signed OAuth audience and the cross-credential HTTP boundary, Dashboard interactions, Workers runtime and provider interoperability. Retained qualification evidence remains historical.
- **NOT APPLICABLE** — Release, deployment and registry publication.

## Regressions fixed

| Boundary | Deterministic failure | Correction |
| --- | --- | --- |
| Content pagination | Page `Number.MAX_SAFE_INTEGER + 1` was accepted with a size of 1 because the derived offset still fit. | Reject unsafe page numbers at the query validator. Verify the last safe page and offset overflow separately. |
| Exact decimals | A precision-2, scale-2 result of `0.125 → 0.13` was rejected because the rounding branch counted the leading zero as integer capacity. | Apply the same zero-integer rule as the non-rounding branch. Test positive and negative results and a carry that genuinely overflows. |

Both regressions failed before the production edits and passed afterwards. Compile-only cases check operation output inference and mismatches, collection projection nullability, typed Dashboard contributions and SDK composite results and request validation through the installed entry points. Jobs and CLI tests capture only the persistence or output boundary. Fixed test clocks and scoped spies are restored after each scenario.

## Measurement

Vitest V8 5.1.2 was provisioned as optional tooling outside the checkout. The configured include scans JavaScript and TypeScript under packages, apps, examples and scripts, including source files absent from the test import graph. The inventory labels declarations, fixtures, configuration and the standalone Playground `.mts` example separately. Generated distributions, bundled dev output and test inputs are outside the runtime coverage denominator. Some workspace imports resolve through built package exports, so coverage reported for their original sources can be incomplete. A measured zero is retained in the totals.

The maintainer workspace now pins the matching coverage provider. See the [automated gates](quality-gates.md) for the current thresholds and CI commands.

```bash
bun run test --coverage --coverage.reporter=json --coverage.reporter=json-summary --coverage.reportsDirectory=/tmp/aonida-coverage
```

Per-file counts, branch counters, classifications and logs are stored privately under `~/aonida-test-quality/`. See `inventory.csv`, `before/`, `verified-green/` and the mutation reports. The tables count all measured sources, including the frozen reference material and generated type-only input visible to the runner.

## Remaining evidence

| Responsibility | Outstanding paths | Required evidence |
| --- | --- | --- |
| Core, schema, contracts | Registration combinations, uncommon fields, lifecycle failures, additional compile-time generic boundaries | More targeted source and public type tests. Database-backed composition stays a separate suite. |
| Auth, publication, revisions | Uncovered policy branches and publication transitions; provider-signed token, grant and persistence boundaries | Synthetic policy inputs for deterministic branches. Isolated PostgreSQL and issuer fixtures for signed credentials and lifecycle effects. |
| Query, Rich Text, structured fields, references | Additional comparator branches, complex conversions, identity and reference combinations | Targeted compilation and normalization tests. PostgreSQL for SQL projections, reference concurrency and restoration. |
| Jobs, events, localization | Retry and lease handling, dispatch and recovery, transformation and provider result cases | Additional deterministic and contract tests, plus disposable storage and provider integration. |
| Dashboard, Media and external integrations | Uncovered selectors, extension registration, interactive surfaces, provider requests and media processing | Extend pure tests where feasible. Browser, Worker, provider and processor fixtures verify their actual runtime responsibilities. |
| Consumer apps and examples | Runtime paths that only execute in consumer scaffolds or demos | Fixture-specific checks. Build evidence covers compilation. |

## Before and after

| Metric | Baseline | Final |
| --- | ---: | ---: |
| Statements | 6,420/58,203 (11.03%) | 6,794/58,203 (11.67%) |
| Branches | 6,428/63,106 (10.18%) | 6,895/63,108 (10.92%) |
| Functions | 1,118/13,471 (8.29%) | 1,172/13,471 (8.70%) |
| Lines | 5,480/44,149 (12.41%) | 5,762/44,149 (13.05%) |

The baseline ran 280 tests across 59 files in 29.88 s. The final coverage run passed 391 tests across 70 files in 33.34 s. Both runs measured 644 source files. A total of 497 files have zero executed statements in the final run.

### Selected deterministic boundaries

| Source | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: |
| `application/dashboard-redirect.ts` | 0.00% → 100.00% | 0.00% → 100.00% | 0.00% → 100.00% | 0.00% → 100.00% |
| `models/exact-number.ts` | 0.00% → 89.81% | 0.00% → 81.00% | 0.00% → 100.00% | 0.00% → 98.86% |
| `models/identity.ts` | 70.37% → 70.37% | 100.00% → 100.00% | 38.46% → 38.46% | 69.23% → 69.23% |
| `models/registry.ts` | 38.26% → 38.26% | 31.22% → 31.22% | 38.39% → 38.39% | 47.57% → 47.57% |
| `auth/services/authorization/index.ts` | 51.31% → 73.68% | 52.63% → 78.07% | 80.00% → 90.00% | 62.22% → 75.55% |
| `auth/services/authentication/index.ts` | 20.85% → 20.85% | 15.51% → 15.51% | 23.80% → 23.80% | 24.41% → 24.41% |
| `contracts/filter-expression.ts` | 10.00% → 61.42% | 0.00% → 67.41% | 0.00% → 75.00% | 13.72% → 62.74% |
| `content/query.ts` | 54.66% → 57.33% | 45.34% → 46.55% | 68.75% → 75.00% | 68.51% → 69.44% |
| `content/public/plan.ts` | 39.35% → 39.87% | 35.06% → 35.98% | 50.92% → 52.77% | 47.80% → 48.16% |
| `rich-text/heading-anchors.ts` | 24.75% → 91.08% | 12.14% → 71.96% | 27.77% → 94.44% | 26.82% → 96.34% |
| `localization/translation.ts` | 3.04% → 4.43% | 1.55% → 5.60% | 2.43% → 2.43% | 4.13% → 5.78% |
| `jobs/jobs-runtime.ts` | 12.33% → 20.77% | 7.25% → 15.14% | 14.54% → 21.81% | 15.04% → 23.89% |
| `media/framing.ts` | 25.49% → 100.00% | 16.66% → 100.00% | 42.85% → 100.00% | 34.28% → 100.00% |
| `aonida/src/errors.ts` | 60.17% → 69.02% | 59.55% → 66.91% | 81.25% → 81.25% | 71.62% → 71.62% |

### Package coverage

| Package | Files | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| `apps/medusa-reference` | 22 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `apps/playground` | 65 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `apps/web` | 16 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `examples/orders` | 8 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/aonida` | 244 | 10.33% → 10.99% | 9.43% → 10.30% | 6.69% → 7.06% | 11.49% → 12.15% |
| `packages/cli` | 1 | 0.00% → 19.86% | 0.00% → 15.87% | 0.00% → 7.61% | 0.00% → 21.63% |
| `packages/create-aonida` | 24 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/mcp` | 3 | 32.53% → 36.33% | 27.91% → 33.22% | 11.01% → 12.84% | 38.86% → 43.13% |
| `packages/modules` | 241 | 12.36% → 12.90% | 10.42% → 10.99% | 10.02% → 10.38% | 14.32% → 14.84% |
| `packages/providers/email/smtp` | 2 | 17.86% → 17.86% | 31.76% → 31.76% | 16.67% → 16.67% | 18.60% → 18.60% |
| `packages/providers/jobs/bullmq` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/media/processing` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/storage/local` | 2 | 67.20% → 67.20% | 75.00% → 75.00% | 67.86% → 67.86% | 74.81% → 74.81% |
| `packages/providers/storage/sanity` | 1 | 59.43% → 59.43% | 62.42% → 62.42% | 78.26% → 78.26% | 71.43% → 71.43% |
| `packages/providers/translation/deepl` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/upload/cloudflare` | 3 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/sdk` | 5 | 88.57% → 88.57% | 80.65% → 80.65% | 72.41% → 72.41% | 91.74% → 91.74% |
| `scripts` | 4 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |

### Module coverage

| Module | Files | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: | ---: |
| `apps/medusa-reference` | 22 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `apps/playground` | 65 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `apps/web` | 16 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `examples/orders` | 8 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/aonida` | 15 | 9.35% → 10.20% | 16.14% → 17.41% | 13.38% → 13.38% | 9.27% → 9.27% |
| `packages/aonida/src/api` | 10 | 14.62% → 14.62% | 8.90% → 8.90% | 10.14% → 10.14% | 16.57% → 16.57% |
| `packages/aonida/src/application` | 14 | 19.21% → 19.58% | 16.73% → 17.52% | 8.90% → 9.20% | 21.57% → 21.94% |
| `packages/aonida/src/contracts` | 19 | 22.92% → 32.29% | 21.63% → 33.53% | 17.57% → 29.73% | 24.63% → 33.96% |
| `packages/aonida/src/dashboard` | 146 | 1.42% → 1.42% | 1.47% → 1.47% | 1.40% → 1.40% | 1.56% → 1.56% |
| `packages/aonida/src/database` | 17 | 15.52% → 15.52% | 15.27% → 15.27% | 10.32% → 10.32% | 17.54% → 17.54% |
| `packages/aonida/src/execution` | 4 | 57.92% → 57.92% | 61.29% → 61.29% | 57.14% → 57.14% | 62.41% → 62.41% |
| `packages/aonida/src/models` | 10 | 40.06% → 45.89% | 34.99% → 40.47% | 42.59% → 46.77% | 46.59% → 53.65% |
| `packages/aonida/src/providers` | 5 | 68.18% → 68.18% | 62.37% → 62.37% | 76.92% → 76.92% | 77.36% → 77.36% |
| `packages/aonida/src/testing` | 3 | 44.50% → 44.50% | 36.08% → 36.08% | 49.12% → 49.12% | 45.83% → 45.83% |
| `packages/aonida/src/typegen` | 1 | 0.00% → 0.00% | — → — | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/cli` | 1 | 0.00% → 19.86% | 0.00% → 15.87% | 0.00% → 7.61% | 0.00% → 21.63% |
| `packages/create-aonida` | 24 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/mcp` | 3 | 32.53% → 36.33% | 27.91% → 33.22% | 11.01% → 12.84% | 38.86% → 43.13% |
| `packages/modules/auth` | 32 | 14.14% → 14.54% | 13.53% → 14.14% | 14.30% → 14.40% | 16.46% → 16.66% |
| `packages/modules/browser.ts` | 1 | — → — | — → — | — → — | — → — |
| `packages/modules/comments` | 9 | 1.86% → 1.86% | 0.00% → 0.00% | 0.00% → 0.00% | 2.39% → 2.39% |
| `packages/modules/content` | 84 | 13.97% → 14.49% | 11.13% → 11.57% | 10.78% → 11.28% | 16.56% → 17.13% |
| `packages/modules/content-transfer` | 8 | 29.74% → 29.74% | 25.78% → 25.78% | 26.94% → 26.94% | 32.68% → 32.68% |
| `packages/modules/jobs` | 9 | 9.23% → 13.59% | 6.86% → 10.82% | 8.05% → 10.74% | 11.06% → 15.49% |
| `packages/modules/localization` | 17 | 2.41% → 2.71% | 0.88% → 1.84% | 1.35% → 1.35% | 3.23% → 3.57% |
| `packages/modules/media` | 42 | 3.45% → 4.58% | 2.43% → 3.70% | 2.77% → 3.32% | 4.23% → 5.14% |
| `packages/modules/notifications` | 10 | 23.04% → 23.04% | 21.37% → 21.37% | 23.08% → 23.08% | 26.30% → 26.30% |
| `packages/modules/ordering` | 8 | 2.48% → 2.48% | 0.00% → 0.00% | 0.65% → 0.65% | 3.19% → 3.19% |
| `packages/modules/redirects` | 6 | 43.00% → 43.00% | 34.94% → 34.94% | 29.65% → 29.65% | 52.17% → 52.17% |
| `packages/modules/taxonomy` | 15 | 0.22% → 0.22% | 0.00% → 0.00% | 0.30% → 0.30% | 0.30% → 0.30% |
| `packages/providers/email/smtp` | 2 | 17.86% → 17.86% | 31.76% → 31.76% | 16.67% → 16.67% | 18.60% → 18.60% |
| `packages/providers/jobs/bullmq` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/media/processing` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/storage/local` | 2 | 67.20% → 67.20% | 75.00% → 75.00% | 67.86% → 67.86% | 74.81% → 74.81% |
| `packages/providers/storage/sanity` | 1 | 59.43% → 59.43% | 62.42% → 62.42% | 78.26% → 78.26% | 71.43% → 71.43% |
| `packages/providers/translation/deepl` | 1 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/providers/upload/cloudflare` | 3 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |
| `packages/sdk` | 5 | 88.57% → 88.57% | 80.65% → 80.65% | 72.41% → 72.41% | 91.74% → 91.74% |
| `scripts` | 4 | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% | 0.00% → 0.00% |

## Bounded mutation testing

**VERIFIED for the selected mutations.** StrykerJS 10.1.1 ran the Vite+ 1.10.0 command runner with coverage analysis off, one mutation worker and an isolated source copy. No repository dependency was added. The initial wider dry run failed because Stryker's in-place backup directory appeared in test discovery and copied package declarations were still building. The rerun excluded the backup directory from discovery and used completed local build outputs. Mutation instrumentation ran on production source ranges.

| Campaign | Killed | Survived initially | Outcome |
| --- | ---: | ---: | --- |
| Filter cardinality, error classification, delegated shared writes | 18/21 | 3 | Added relationship-conflict and document-scope cases. The next campaign killed all 21. |
| Recheck with Jobs cron length | 22/24 | 2 | Added positive 120-character and negative 121-character and blank cases. The supplement killed all 3 cron mutants. |
| Identity, registration, pagination, draft grant expiration and cron recheck | 32/37 | 5 | Replayed all five exact survivors after strengthening assertions. Each failed a focused assertion. |

The five final replays cover object coercion, a trailing suffix, a valid one-letter prefix, duplicate operation diagnostics and unsafe pagination offset diagnostics. No equivalent mutants were observed among these survivors. Wider mutation operators and unselected ranges have no result. There were no timeouts or invalid mutants in the successful campaigns. The raw reports and replay logs are kept privately under `~/aonida-test-quality/`.

## Implementation and evidence fingerprints

Implementation manifest SHA-256 `bed5de0f86d4c4ecb77644610cb6dec6a1bed4b3ac8e54b77c61a7bd4ebe918d`. The manifest is the output of `git ls-tree -r HEAD -- AGENTS.md package.json bun.lock vite.config.ts packages apps examples scripts`. The offline build used `def962f`. Later changes within the manifest affect only existing test fixtures. The 391-test run used `c452887`.

| Evidence | SHA-256 |
| --- | --- |
| Baseline coverage summary | `ac2a9a912ee558e874809a61b718e03f39c3d4fa18ec07a2ec121997758bf552` |
| Final coverage summary | `d15d5c5a58c0a9446c015a2b9bab08258eeeeb6712af0302fd797f29b8708b07` |
| First mutation campaign | `1f168de80f64f4eca4aebba68d60d4f3e9ecd068f92aca12bece3c1e7eae3932` |
| Second mutation campaign | `c4a5220fef320e4fab1c615ded8bfbf2d7660ec692cb99a762081fec03284301` |
| Mutation supplement | `28069f812453e6f6474c3e1bbc03a48843eec65bab0da468b8feecfb1840b3d7` |
| Survivor replay log | `e5dca1638d8730992878f0e272b75b63fc1d8992476eea7906f8740b8478947d` |
