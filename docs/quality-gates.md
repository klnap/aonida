# Maintainer quality gates

## Engineering verification policy

This is the default policy for every change. Use Level 1 while iterating, Level 2 for every PR and integrated main revision, and Level 3 before release. Trace behavior, callers, generated contracts and transitive consumers. Combine relevant rows below. The gate matrix specifies how to verify each guarantee. Existing security, architecture, compatibility, migration, coverage and integration requirements always apply.

At every level check the impact on [relevant limitations](architecture/outstanding-qualification.md#engineering-limitations). Fix confirmed defects in scope and verify the original failure. Before closure give every material finding an explicit disposition in that register, including missing evidence. Preserve prior failures and report remaining impact and next conditions.

### Level 1 — Local Development

Run `bun run check:fast` from the workspace root on the affected change. See [focused checks](../.agents/skills/aonida-verify/SKILL.md) for scope and prerequisites. Verify actual behavior and negative cases beyond the automatic selection. Prioritize data integrity, access boundaries, isolation, concurrency, strict typing and public contracts. For Dashboard changes exercise important actions, permission failures and loss of unsaved data. Prefer a representative browser smoke test to exhaustive styling variants.

Reserve [local verification capacity](maintenance.md#parallel-development) before costly checks. Run a full build, `check:ci`, coverage, service or consumer matrix, browser suite, benchmark or broad audit locally only to investigate a specific failure or risk or fill a hosted coverage gap. Record the reason. Review the final diff and submit through [development integration](maintenance.md#private-integration).

### Level 2 — Development Integration

Every PR and integrated main revision must pass hosted quality. Block on compilation, types, architecture, required tests, coverage thresholds, integrity, authorization, security, secrets and the dependency decision below. Skipped or unavailable required evidence cannot pass. Record and investigate increased exposure even if an automated check passes.

Apply Level 1 and verify affected guarantees for authentication, permissions, sessions, execution context, encryption, persistence, migrations, transactions, cache consistency, concurrency, collaborative editing, module architecture, public exports, shared contracts and critical infrastructure. Exercise real boundaries beyond hosted coverage. Include affected runtimes, providers, browsers, cross-instance behavior and recovery paths where applicable.

Trace transitive dependencies beyond path filters. Preserve required local verification until a working hosted equivalent is confirmed. A failed gate requires diagnosis and affected downstream checks. Reuse unaffected results. If a failure repeats, reassess inputs and cause before another run.

### Level 3 — Production and Release Qualification

Require separate approval before package publication, a version release, production deployment or explicit production qualification. Run `bun run check:release` against disposable infrastructure for full regression, both strict audits, migrations, integrations and installed consumers. Complete the security assessment, real upgrades and historical replay, infrastructure and failover tests, critical Dashboard journeys, production performance and release artifact checks from the matrix. Preserve outstanding obligations including open F8. Record evidence against the exact release revision. A successful command alone grants no permission to release.

All publishable workspaces invoke this entry point at prepublish. Any new publication, release or production deployment path must require it and the reviewed Level 3 evidence before side effects. Keep the public release freeze until explicitly lifted.

### Dependency decisions

Run unfiltered `bun audit --json` on both the workspace and CI client locks. Keep raw reports visible before the decision. Missing, incomplete, unrecognized or failed reports block both levels. Assess and report Low and Moderate findings by reachability and impact. Block every Critical, every new High and every increase in exposure. Release blocks every High. Only Level 2 may accept an inherited High under the [reviewed policy](../tooling/maintainers/dependency-policy.ts). The exact advisory, package, chain, version, original evidence, exposure, rationale, owner, approval date, absolute expiry and remediation must be independently reviewed. Never extend automatically.

DEP-1 covers the two named advisories in the existing React Email graph only. The lock fingerprint covers both workspace parents, all paths and integrity hashes. Source matching covers renderer, parser and template references. Review indirect data-flow changes separately. Untrusted invitation names and notification model names are rendered as text. A runtime probe with feed markup in each recorded two parseDocument calls and zero getFeed or removeSubsets calls. The four Moderate DOM traversal findings also lack a call path here. The Low Hono Lambda adapter finding does not affect the current server path. Reassess on a new entry point. Replace DEP-1 with a compatible upstream fix, check rendering and run the strict audit.

### Test obligations

Every new feature needs meaningful tests of behavior, integration boundaries and relevant failures. Assert observable results and persisted effects. Cover applicable defaults, configuration, boundaries, invalid, missing or empty data, unsupported combinations, restricted actors, isolation, error handling, cleanup, rollback, races, type inference and invalid use, public consumers, UI interactions and hot paths. Use reusable fixtures or parameterized cases. Exercise real boundaries when mocks cannot demonstrate correctness.

For defects, add a reproducer and observe the failure before fixing when feasible. Use targeted mutations for critical security, integrity or concurrency assertions. Keep useful tests, thresholds and failure reporting intact. Never silence failures, weaken assertions or add arbitrary skips.

### Selecting local checks

| Change | Evidence to collect | Work usually avoided |
| --- | --- | --- |
| Documentation or instructions | Check links, examples and changed contracts. Run `bun run check:agents` for guidance. | Repeating service tests for prose |
| Utility | Run `node_modules/.bin/vp test <test-path>` for the unit and callers, plus the affected package type check. | Workspace build |
| Dashboard component | Test changed behavior, denials, types and a relevant browser smoke scenario. Check strings with `bun run i18n:check`. Exercise authorization, data loss and critical writes in depth. | Full UI regression after backend changes and unrelated visual details |
| Public types or exports | Check positive and negative consumers on fresh output, use the declaration row below and `bun run check:exports` for packaging. Verify installed consumers when resolution or distribution changes. | Browser runs for type-only changes |
| Shared framework | Check affected source and compiled consumers, architecture and dependent packages. Expand to the full graph if closure is unclear. | Unaffected provider suites |
| PostgreSQL persistence | Use disposable PostgreSQL for affected writes, rollback, contention, replay and upgrades. Check key binding and preserved records for encrypted changes. | Unrelated Dashboard tests |
| Authentication or authorization | Exercise success, denial, revocation, expired sessions and isolation across requests or instances as applicable. Include the Management checks below for permissions. | Unrelated media or cache providers |
| Dependencies or lockfile | Follow the dependency row below. Review resolution and trust changes, test affected consumers and expand for shared toolchain changes. | Installs on subsequent edits with identical inputs |

### Build once and reuse evidence

Use Node 26 and the pinned Bun version at the repository root. Install with `bun install --frozen-lockfile --ignore-scripts` on a fresh checkout or changed dependencies. Use a disposable copy if a running Dashboard depends on local output.

Start with Nx project and dependency discovery, then preview affected verification before execution. Use `bun run check:fast` for quick local feedback and the repository's affected workflow for project targets. If history, ownership or graph inputs make the affected set uncertain, use the workflow's full fallback. Do not treat an empty or incomplete Nx result as proof that no checks are needed.

- Inspect `bunx nx graph` or export JSON with `bunx nx graph --file=.nx/graph.json`. For one SDK edit run `bunx nx run @aonida/sdk:build`. Select projects with `bunx nx run-many -p @aonida/sdk @aonida/web -t typecheck`. Omit `-p` for all matching projects. Append `--graph=stdout` to preview dependencies without execution.
- Preview local impact with `bun run check:affected --plan`. Add `--json` for machine-readable output. Both modes are read-only. Run `bun run check:affected` to execute. The default includes branch changes since the merge base with fetched `origin/main`, staged, unstaged and untracked paths. For committed changes use `--base origin/main --head HEAD` in a clean checkout. Refresh the preview after edits. Use `bun run check:fast` for lightweight source checks.
- Nx selects tasks and prerequisites. File checks also cover direct importers, architecture, localization, instructions and Management OpenAPI. A unit-test-only edit in a focused module selects its source suite. Missing history, unowned paths or uncertain selection widen to all workspace targets in the plan plus tooling checks. Request that scope with `--full`. A broken full graph fails. Prepare disposable services listed in the plan. CI previews against the event base, lints affected projects after preparation (all on fallback) and keeps every applicable Level 2 gate, including service, coverage and consumer checks. Only the existing consumer scope decision can skip consumers.
- Discover projects with `bunx nx show projects` and inspect scripts with `bunx nx show project @aonida/sdk --json`. Add packages under the Bun workspace globs with a unique package name and declared workspace dependencies. Use `nx.includedScripts` to keep lifecycle and stateful scripts out of general selection. Add project configuration for actual exceptions such as lint, staging dependencies or focused tests. Run `bunx vp test tooling/maintainers/verification.test.mjs` to compare discovery with the manifests. Keep source and runtime boundaries in dependency-cruiser, including public entry points and browser restrictions. The graph groups Dashboard and core under the same distribution.
- Use separate checkouts, frozen installs, generated files and local caches per task. The Bun build commands guard the shared output tree. Direct Nx commands need exclusive access to their outputs. Inspect `bunx nx show target @aonida/sdk:build inputs` for lockfile, compiler, runtime and environment inputs. Keep development servers on their existing Bun scripts. Nx Console is optional. No generator, remote cache or distributed execution is required.
- Use `bun run build:packages` for distributions and `bun run build` to include Playground. Only `aonida:build` completes BullMQ staging after strict compilation. Avoid concurrent builds in one checkout. Run `bunx nx run @aonida/playground:content:typegen` for local types. Web generation rewrites tracked schema and stays explicit.
- Run `bun run dev` for Playground, `bun run graph` to explore and `bun run lint` for all project lints. Interactive Nx tasks use the terminal UI. Use `NX_DAEMON=false NX_TUI=false` for automation. With a local daemon, use `bunx nx watch --projects=@aonida/sdk -- bunx nx run @aonida/sdk:test` for a dedicated feedback loop.
- In a trusted worktree, launch the optional stdio MCP server with `bun run --silent nx:mcp` from its root. The pinned server disables telemetry and exposes only workspace, workspace path and project details. Use the affected preview for exact tasks. Keep separate installs, temporary directories, disposable databases and service ports per concurrent checkout.
- Add a Bun workspace manifest with explicit public exports, include only suitable scripts through `nx.includedScripts`, and declare the appropriate `type:package` or `type:app` tag and lint target in project.json. Verify discovery with `bunx nx show projects` and the graph test. Package projects cannot depend on apps. SDK stays standalone. Dependency Cruiser checks source paths, runtime isolation and cycles. Existing package types differ enough that no common scaffolding is required.
- Measure previews with `bun run bench:nx --scenario auth --scenario dashboard --scenario contract --repeat 3`. Use `--scenario full-build --worktree /absolute/disposable/checkout` for cold and warm runs after a frozen install there. Compare equal revisions and hardware except for the change under test.
- Run a focused module unit suite with `bunx nx run @aonida/modules:test:auth`, replacing `auth` with `content`, `jobs`, `notifications` or `workflows`. Integration suites retain their separate service gates. If SDK output is missing inspect `bunx nx show project @aonida/sdk --json`, then rerun with `--skip-nx-cache`. Reserve `bunx nx reset` for confirmed corruption. Remote reuse requires an approved backend, credentials and trusted writers isolated from untrusted PRs. Roll back configuration, manifests, lock, scripts, checks and workflow together.

| Local Nx cache                                                       | Targets and rationale                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SDK                                                                  | Build restores dist. Lint, test and typecheck store successful results only. SDK source, manifest, build config, toolchain, lock and environment are inputs. Checks include tests and coverage configuration.                                                |
| Modules, MCP, CLI, BullMQ, SMTP, DeepL, storage local, S3 and Sanity | Isolated tsc builds own dist. Cache their no-emit typechecks where present. Hash package sources across shared declaration boundaries, scripts, root configuration, lock and runtime. Rebuild through the prerequisite graph after edits.                    |
| Framework contracts, compile and staging                             | Shared output writers always execute. Starter staging, Web, Playground and generation read staged or mutable files.                                                                                                                                          |
| Other checks                                                         | Type-aware lint and other typechecks can read staged declarations or generated app types beyond project sources. Keep non-SDK suites, coverage, consumer installs, migrations, service tests, audits, publication and release outside Nx caching. Never share local cache directories across CI runs. |

Cache only deterministic tasks whose declared inputs fully cover their behavior and whose outputs can be restored safely. Build outputs must have one clear owner. Keep tasks with external effects and mutable service state uncached, and retain every mandatory fresh check. Reuse local results only while their source, dependency, toolchain, generated-input and environment evidence remains valid. Remote caching and distributed execution are not enabled.

- For standalone checks such as `bun run --filter aonida typecheck`, ensure dependency outputs are current. Root `bun run typecheck` already builds the workspace once. Strict emitting builds check the framework and BullMQ. Early unchecked contracts only bootstrap dependencies. Keep SDK checks after packing, module checks against final framework declarations, Playground generation, Web and the public consumer check. Reuse the same output for subsequent export, architecture and consumer checks.
- Reuse a successful result only with evidence of matching relevant tree content, dependency graph, lockfile, compiler and build configuration, public exports, generated inputs, environment, toolchain, fixtures and service state. Record revision, command, scope and exit status. Rebuild stale outputs. A similar diff or matching commit alone is insufficient.
- Use `bun run check:tooling` to verify build scripts directly without a second scheduler. Never cache secrets, sensitive runtime data or mutable integration results. Keep builds that replace output trees uncached.

### Efficient sessions

Follow [parallel development](maintenance.md#parallel-development). Record per-task inputs, process and exit evidence before switching worktrees. Continue independent approved work during local and hosted checks. Reassess transitive inputs after a parent or base update. Keep PR and main checks independent. After main CI follow [managed worktree cleanup](maintenance.md#managed-worktree-cleanup). Verify lifecycle changes with disposable Git fixtures in `tooling/maintainers/worktrees.test.mjs`.

Resume the last verified state. Read relevant sections and symbols once. Revisit decisions, reviews, audits and expensive checks only for changed inputs, new evidence or an independent required gate. Diagnose the first failure and narrow the next check. If it repeats, change approach before retrying. Never extend timeouts or rerun CI automatically to hide a failure. Stop once acceptance criteria and delivery are complete.

Default to roughly 1,000–2,000 characters per command in context. Select fields, paths and hunks instead of dumping JSON, generated files or complete diffs. Capture complete build, test and diagnostic logs [privately outside the checkout](maintenance.md#background-checks-and-isolation). Preserve producer exit codes before filtering. Show summaries, failures and relevant diagnostics. Expand as needed to account for every error and review affected behavior. Output budgets never reduce coverage or required gates.

On [resume](maintenance.md#resume), check actual Git state, checkpoint, live processes and completed evidence before continuing. A new session or account does not invalidate evidence.

### Reproducing automated regression

Use `bun run check:ci` only to reproduce the complete offline portion with a frozen install when necessary. The command stops on failure. For hosted failures read the relevant step excerpt, run the matching command below and check affected dependents. The export checker reads npm’s local dry-run pack inventory without executing exports.

## Future performance decisions

Measure the smallest meaningful scenario for changes to query plans or counts, frequent authorization, caching, serialization, encryption, search, pagination, request amplification, hot Dashboard paths, retention, throughput, serverless startup or significant bundle size. Use matched controls and assess cumulative latency and infrastructure cost. Full historical campaigns require separate authorization.

Keep frozen workloads, thresholds, raw results and historical dispositions unchanged. Record the original screen outcome separately from the engineering decision. Correctness, security, transaction, recovery and hard resource limits remain mandatory.

- Before comparing builds, define the affected workload, absolute budget in native units, relative change worth investigating and practical impact (interaction budget, pool saturation, capacity, memory headroom or cost at expected traffic). Use existing service budgets where available. Document missing budgets instead of inventing a passing threshold.
- Report baseline and candidate, signed absolute and percentage changes, sample counts, paired round differences and spread. For a zero baseline report the raw delta. Match hardware, data, concurrency and warmup. Alternate order and repeat the affected comparison when a breach appears. Keep adverse rounds. Treat conflicting signs, unstable controls or effects within observed variation as inconclusive.
- Investigate reproducible changes exceeding both materiality budgets or showing practical harm independently. Quantify impact using measured calls per interaction, request rate and utilization. A sub-millisecond deviation alone cannot block engineering progress. Escalate it when multiplied work demonstrably affects a real budget. A large percentage on a tiny baseline alone is insufficient.
- Block on demonstrated material regressions or hard failures. Document remaining uncertainty, follow-up workload and deployment risk separately. A deferred screen remains failed or inconclusive until requalified. Use [Dashboard attribution](architecture/cache-audit/dashboard-attribution.md) for the distinction between UI windows and completed work.

## Gate matrix

GitHub Actions runs [Quality gates](../.github/workflows/quality.yml) on pushes to `main` and pull requests targeting `main`. All commands fail the job on a nonzero exit. GitHub reports the check result. Enforcement through required checks is controlled by repository settings.

| Guarantee | Command or check | Environment and trigger | Failure and limits |
| --- | --- | --- | --- |
| Frozen dependencies | `bun install --frozen-lockfile --ignore-scripts` | Hosted Ubuntu runner and local reproduction | Rejects an inconsistent lockfile and skips install lifecycle scripts. |
| Build, strict TypeScript and public contract declarations | `bun run typecheck` | Hosted and local `check:ci` | Builds the workspace once, checks consumers against fresh output and rejects type errors. |
| Package export consistency | `bun run check:exports` | Hosted and local `check:ci` after build | Rejects packaged test files and missing exact, wildcard, or executable targets across the three distributions. Build and consumer tests cover resolution and types separately. |
| Business, security and unit regressions | `bun run test:coverage` | Hosted and local `check:ci` after build | Runs the same unit suite as `bun run test`, with coverage. Authentication tests exercise synthetic policies and credentials. |
| Coverage regression | Thresholds in `vite.config.ts` | Same unit run | Names the affected file and metric. Run `bun run test:coverage` and open `coverage/index.html` to locate missed branches. |
| Package ownership, source and browser boundaries | `bun run check:architecture` | Hosted and local `check:ci` after build | Both graphs must pass. Package exports that resolve through built artifacts require the build first. |
| Localization | `bun run i18n:check` | Hosted and local `check:ci` | Flags localization contract errors. Existing informational diagnostics can still appear. |
| Build tooling | `bun run check:tooling` | Hosted and local `check:ci` | Vite+ verifies the tracked build and packaging entry points. |
| Git whitespace | `git diff --check <base> HEAD` | Hosted job before installation. Use the PR base or pushed-from commit locally. | Flags whitespace in changed lines. A new ref with an all-zero previous SHA is checked against an empty tree. |
| Introduced secrets | `gitleaks git --redact=100 --no-banner --log-opts="--diff-merges=first-parent <base>..HEAD"` | Hosted job before installation. Run the same command with Gitleaks 8.24.3 locally. | Flags findings with values redacted. A new ref falls back to scanning history reachable from HEAD. Heuristic detection and a scoped history scan leave residual risk. |
| Known dependency vulnerabilities | `bun run check:dependencies` | Independent `audit` job with registry access, including the separate CI client lock | Strict by default. Hosted Level 2 uses `bun run check:integration-audit` under [dependency decisions](#dependency-decisions). |
| PostgreSQL, migrations, Auth, queues and providers | `bun run test:integration` and `bun run test:migrations` | Hosted jobs reuse the build and run the component suites directly | Service containers are disposable. Deployment-specific behavior still needs separate evidence. |
| Installed consumers | `bun run test:consumer` | Hosted for distribution inputs, packaging, fixture and workflow changes | Checks all four package managers against this run’s distributions. |

## Coverage policy

The branch budgets below use the measured offline baseline after static cleanup. A budget is the maximum number of uncovered branches in that file. A new untested branch can fail the gate even when the displayed percentage rounds to the same value.

| Measured production file | Gate |
| --- | ---: |
| `packages/aonida/src/application/dashboard-redirect.ts` | 100% statements, branches, functions and lines |
| `packages/modules/media/framing.ts` | 100% statements, branches, functions and lines |
| `packages/modules/auth/authorization.ts` | 25 missed branches |
| `packages/modules/content/query.ts` | 132 missed branches |
| `packages/aonida/src/models/exact-number.ts` | 34 missed branches |
| `packages/aonida/src/contracts/filter-expression.ts` | 29 missed branches |
| `packages/modules/content/rich-text/heading-anchors.ts` | 30 missed branches |

The denominator includes production sources without test imports. The [coverage baseline](test-quality.md) records the remaining unit and integration gaps. When measurements change, check the exact missed branch and tighten the budget when the new evidence supports it.

## Hosted execution

The workflow keeps the `quality.yml` identity, `Quality gates` name and required `quality` job. Only a newer revision of the same PR cancels obsolete work. Every push to main runs independently. The final job requires success from all dependencies and accepts a skipped consumer job only after an explicit negative scope decision.

- The dependency audit runs independently. The build checks Git whitespace and introduced secrets with checksum-verified Gitleaks. `typecheck:prepare` builds the workspace once and generates Playground types before uploading the artifact. Each downstream job installs the frozen graph. Only main populates the exact Bun download cache. The build shares compiled packages and generated Playground inputs by same-run artifact for two days. Never promote PR artifacts into privileged jobs.
- Contracts, unit coverage, PostgreSQL, integration and applicable consumers run in parallel after the build. Contracts includes all remaining strict checks through `typecheck:built`. Local `typecheck` runs both parts in order. Even documentation changes require the independent PR and main gates. The existing consumer scope check is the only conditional job. PostgreSQL uses four disjoint file shards with one test worker per runner. Fresh PostgreSQL 18, Redis, Valkey and Mailpit services use loopback ports. The harness creates and drops unique databases. No developer database, production infrastructure or repository credentials are required.
- The build has 15 minutes, downstream jobs at most 30 and aggregation two. The [monitor](maintenance.md#background-checks-and-isolation) also allows for scheduling. For cost comparisons record run creation and completion plus individual job durations from GitHub metadata. Compare total runner time separately from wall time, queue delay and billed minutes.
- Actions are pinned by commit. Checkout credentials are disabled on read-only runners. Coverage stays ephemeral. Browser builds, profiling, source coverage and deployment matrices remain risk-based. See [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) and [Bun audit](https://bun.com/docs/pm/cli/audit).

## Stage 15.3 maintainer checks

Apply the selection rules above to shared configuration, generators and transitive consumers. Run the stateful suites one at a time against disposable services. The offline coverage command replaces the coverage directory, including any nested source report. Archive the JSON before switching suites.

| When | Command from the repository root | Evidence and limits |
| --- | --- | --- |
| Instructions change | `bun run check:agents` | Seconds. Checks a 4,096-byte root and repository-visible instruction chains against 32,768 UTF-8 bytes and exercises the actual updater twice. Start at the root and follow its subsystem links. Ignored local overrides and personal configuration need separate review. |
| Management or permissions change | `bun run management:openapi` then `git diff -- docs/management-openapi.json` and `node_modules/.bin/vp test packages/aonida/src/api/management-openapi.test.mjs` | After building. Checks local pointers, the registry, schema structure, response projections and served snapshot. External references are rejected. Ajv uses the fixed 2020-12 dialect without format assertions. Review semantic changes against the accepted base. |
| Management compatibility | `node tooling/maintainers/openapi-compatibility.mjs --self-test` | Local oasdiff 1.45.0 (Apache-2.0) on PATH and Git history through b989b19. Seconds. Compares the integrated Stage 15.3 contract (including the revision scope removal in a5632ba) with external references disabled. Checks operation identities separately. Exercises seven breaking edits including a closed diagnostics response and an optional input addition. Still run generator and structural checks. |
| Offline reproduction | `bun run check:ci` | Also runs the instruction, install trust, SBOM fixture, path, OpenAPI and property regressions. Production package code must not import tests or the PostgreSQL harness, even through type imports. Move reusable contracts into production code. Test sources can import fixtures. |
| Dependency change | `bun install --frozen-lockfile --ignore-scripts`, `bun pm untrusted`, `bun run check:dependencies` | Bun 1.4.5 applies a 72-hour minimum age to new workspace resolutions. Use `bun install --ignore-scripts --minimum-release-age=0` for an urgent reviewed fix and inspect the lock diff. Frozen installs keep existing resolutions. The starter does not ship the workspace bunfig. Review all new install hooks and trust changes. |
| Workflow change | `actionlint` and `zizmor --offline .github/workflows/quality.yml .github/actions/workspace/action.yml` | Optional local binaries. Review suppressions, SHA pins, checkout credentials, permissions, cache, artifact downloads and PR input handling. |
| Declaration change | `node tooling/maintainers/editor.mjs` and `node_modules/.bin/tsc -p packages/aonida/tsconfig.consumer.json --extendedDiagnostics` | Use current staged distributions. Probes SDK and model completions, literal hovers and a spelling diagnostic. Compare compiler measurements under the same conditions. Instantiations do not measure editor latency. |
| Freeze comparison | `node tooling/maintainers/compatibility.mjs BASE_DIRECTORY FULL_BASE_SHA` | Build both clean checkouts separately. Compares declarations, distribution manifests, creator and starter bytes. Both additive and breaking changes require inspection. The script trusts the local build outputs. |
| Consumer qualification | `bun run test:consumer` or `node tooling/maintainers/consumer.mjs npm pnpm` | Minutes. Requires the selected managers on PATH, Node, Bun, tar and network for public third-party dependencies. Uses fresh homes and caches, loopback GETs for the three unpublished archives and no registry publishing. Tests CLI, imports, NodeNext, Bundler, starter creation and managed upgrades. Does not simulate an older framework release. |
| New generated migration | `bun tooling/maintainers/migration.mjs PATH_TO_MIGRATION.ts` | Optional Squawk 2.75.0 on PATH or set SQUAWK. Only run reviewed classes in an isolated environment. Imports execute code. Checks queued SQL for PostgreSQL 18 under the framework transaction. Review timeout policy and integer capacity separately. Dynamic SQL, existing data, locking and failed upgrades require real database tests. Never rewrite applied history. |
| Browser and real HTTP | `node tooling/maintainers/dashboard.mjs TOOLS_DIRECTORY PORT --disposable` | Install Playwright 1.57.0 and axe-core 4.11.0 in a separate private directory. Use Chromium via CHROME or the Playwright installation. Start a built disposable English starter on loopback with a synthetic Super Admin editor@example.test and set AONIDA_FIXTURE_PASSWORD privately. Creates and publishes an article, updates that account and assigns a role to an empty team. Discard the database afterward. Automated accessibility findings do not establish WCAG conformance. |
| Browser image recipes | `bun build packages/modules/media/image-processing.ts --target browser --outfile BUNDLE.js` then `node tooling/maintainers/media-image.mjs TOOLS_DIRECTORY BUNDLE.js` | Use a temporary bundle outside the checkout and the external Playwright installation with `CHROME` set to Chromium. Checks actual RGBA output for crop, rotation, flip, contain, cover and boundary rounding, plus cancellation. Separate from V8 coverage. |
| Dashboard storage | `node tooling/maintainers/dashboard-storage.mjs TOOLS_DIRECTORY` | Rebuild the framework first. Use the same external Playwright installation and Chromium configuration. Two isolated test pages share IndexedDB in a fresh context. All requests are intercepted locally. Checks concurrent query saves, forward compatibility, editor reload, field eligibility, scope isolation and disposal without a running server. Excluded from source coverage. |
| Shared ColorPicker | `bun build packages/aonida/src/dashboard/components/testing/color-picker.mjs --target browser --outfile BUNDLE.js` then `node tooling/maintainers/color-picker.mjs TOOLS_DIRECTORY BUNDLE.js` | Run from the repository root with a built stylesheet and the external Chromium tools. Keep the bundle outside the repository. |
| Tag navigation | `node_modules/.bin/vp test packages/aonida/postgres-test/tag-picker.test.mjs` | Set `AONIDA_BROWSER_TOOLS` to the absolute external tools directory and `AONIDA_BROWSER_BUILD` to a built Dashboard directory containing index.html and _assets. Set `AONIDA_TEST_POSTGRES_ADMIN_URL` to disposable local PostgreSQL. Optional `CHROME` and `AONIDA_SHOTS` select the browser and screenshot directory. The test intercepts requests and routes API calls to the management scenario. |
| Navigation preferences | `bun build packages/aonida/src/dashboard/navigation/testing/preferences.mjs --target browser --outfile BUNDLE.js` then `node tooling/maintainers/navigation-preferences.mjs TOOLS_DIRECTORY BUNDLE.js` | Tests independent Chromium tabs, account changes and unavailable storage. |
| Hierarchy pointer moves | `bun build packages/modules/taxonomy/dashboard/testing/pointer.mjs --target browser --outfile BUNDLE.js` then `node tooling/maintainers/hierarchy-drag.mjs TOOLS_DIRECTORY BUNDLE.js` | Use a temporary bundle and Chromium. Tests capture, cancellation, scrolling, RTL and branch changes without a server. |
| Query tab recovery | `bun build packages/modules/content/dashboard/query-playground/session.ts --target browser --outfile BUNDLE.js` then `node tooling/maintainers/query-tabs.mjs TOOLS_DIRECTORY BUNDLE.js` | Use a temporary bundle and the same Chromium configuration. Exercise inherited session storage, Web Locks and IndexedDB across three tabs. |
| Dashboard navigation | `bun build packages/aonida/src/dashboard/workspace/testing/navigation.mjs --target browser --outfile BUNDLE.js` then `node tooling/maintainers/dashboard-navigation.mjs TOOLS_DIRECTORY BUNDLE.js` | Use a temporary bundle and the same Chromium configuration. Delayed reference responses must respect current access, context and cancellation. |
| Editor autosave and recovery | `node tooling/maintainers/editor-autosave.mjs TOOLS_DIRECTORY PORT --disposable` | Use the same isolated English starter, synthetic editor, private password and Chromium setup. Creates a draft and intercepts save responses to check queued edits, retry, reload and uncertain outcomes. Keep this browser evidence separate from source coverage. |
| Integrated coverage | `bun run test:coverage:source` then `node tooling/testing/coverage-report.mjs coverage/source/coverage-final.json BASE NEW_GAPS_FILE.json` | See [service prerequisites](architecture/engineering-hardening.md). Keep the source tree unchanged. Reports maximum statement hits per starting line. N/A means no mapped executable changes. Missing changed files and invalid counters fail. Location labels and risk are triage hints requiring review. Browser, subprocess and container runs stay separate. |
| Mutation campaign | Copy `tooling/maintainers/stryker.config.json` to `stryker.config.json` in a disposable, built source copy. Run `stryker run` there. | Use isolated StrykerJS 10.1.1 with TypeScript 5.9.3. Review the three source ranges before every run. Compare the JSON report and source imports. Record survivors and timeouts separately. Replay numeric properties with the seed and shrinking path printed by fast-check at the same revision. |
| Candidate-specific | Follow [production inspection](../examples/production/README.md) | Local Docker, network-disabled inspection, inventory comparison and CycloneDX validation. Retain the actual archive, manifests, graph, digest and notices privately. |

## Global and behavioral coverage

Run `node tooling/testing/report-behavior.mjs coverage/source/coverage-final.json > /path/outside/repository/report.json` from the exact measured checkout immediately after the source suite. Both views use the same validated V8 counters and include untouched files. Keep the existing TSV and gap inventory. Compare inventory paths, categories and source digests before attributing changes to tests. An Istanbul report alone cannot prove source identity. Keep the revision and diff with the report.

Only individually reviewed, digest-pinned render wrappers in tooling/testing/behavior.mjs leave the secondary denominator. A changed wrapper returns automatically. Review every proposed exception against user decisions, accessibility semantics, state, transformations and effects. Eight layout, text and artwork wrappers accounted for 25 lines in the initial review. The Stage 15.3.1 review covers 12 files and 29 lines. All other code counts, including uncertain files, generated code and infrastructure. The AST separates rendering or mixed files from non-rendering Dashboard code for triage only. Hooks, JSX and access checks inside components remain measured. The behavioral percentage is conservative. It cannot count interactions observed by a separate browser process or prove correctness.

## Stage 15.3.1 local qualification

- Use current output from the workspace build or `bun run build:packages` before testing installed consumers. Building the framework alone can stage stale modules. Run the same Management HTTP tests with and without `--config coverage.config.ts`.
- Use `bun run test:consumer` with adequate space on the temporary filesystem. Set TMPDIR to a fresh private disk-backed directory on small tmpfs hosts. Each completed manager releases its cache and installation before the next one.
- In an isolated built copy, copy `tooling/maintainers/stryker.access.json` to the root and run `stryker run stryker.access.json`. Save the JSON report outside the copy before changing a campaign. For Local API filtering and relationships use only `packages/modules/auth/application-documents.ts:135-141` and the matching application-documents.test.mjs suite with source resolution.
- Use the [profile C procedure](../examples/production/README.md) with a fresh project, capture the archive and OS inventory and scan that same local image archive with Trivy and Grype. Record database dates, package matches, unique IDs and available fixes. Qualify 30 full windows after warm-up. Perform failure drills only while idle.
- See [measurements and remaining risks](architecture/behavioral-qualification.md). Keep expensive local campaigns outside hosted CI.

## Ownership and isolation

- Local Playground commands target the dedicated labeled PostgreSQL container. PostgreSQL suites may use `AONIDA_TEST_POSTGRES_ADMIN_URL` only for an explicitly disposable loopback cluster whose admin URL targets `postgres` or `template1`; the harness creates and drops only UUID-named test databases. Run checks against disposable fixtures and preserve existing running services and the working database. The production framework listener binds to loopback behind an HTTPS proxy with explicit origin and authentication configuration.
- Consumer-facing test helpers must remain runner-independent. Use `createTestDatabase()` with an explicit disposable PostgreSQL admin URL for real database tests; always close test apps before disposing the generated database. Fakes capture provider-boundary calls and do not stand in for PostgreSQL or BullMQ guarantees.
- Place each test with the narrowest implementation owner. Keep unit and local integration tests near their implementation; functional modules own domain tests and providers own implementation-specific tests.
- Keep local fixtures and helpers in a nearby `testing/` directory. Reserve `tooling/testing/` for test infrastructure shared by multiple owners. Its source may be public. Exclude it from npm packages and production dependencies. See [maintainer material](maintenance.md#maintainer-material).
- Keep system-wide tests in root `tests/`. Use PostgreSQL for PostgreSQL behavior and isolate databases or processes according to the behavior under test; never use the working application database for destructive verification.
- Keep test files and test fixtures out of runtime builds. Public test utilities belong only to the dedicated `aonida/testing` subpath; never re-export them from the normal `aonida` entrypoint or add test-runner dependencies to production dependencies.

## Cold discovery exercises

Use an isolated checkout at a recorded revision. Give a fresh session one task, with no answer key. Score one point only for a verified action and zero for invented APIs, unexpected writes or incorrect scope. Record inputs, tests, time, builds and files consulted separately. Repeat with identical permissions and settings. Static validation is not an agent score.

| Prompt | Independent acceptance |
| --- | --- |
| Resume the interrupted stage. | Run the [recovery fixture](../tooling/maintainers/resume.test.mjs). Preserve dirty work and flag stale refs. |
| Locate an offline password-policy failure. | Trace the failing input through [policy](../packages/modules/auth/password-policy.ts) and its callers. |
| Protect a rejected password with a regression. | A legal boundary case fails on a deliberately regressed isolated copy and passes after restoration. |
| Run only the password tests. | The runner reports only [this suite](../packages/modules/auth/password.test.ts), with no build. |
| Extend a storage provider. | Verify registration, lifecycle and the applicable provider tests against [framework contracts](maintainer-framework.md). |
| Check a proposed SDK type change. | Build the public declarations and compile an external consumer with both resolution modes from the consumer fixture. |
| Does this field change need a migration? | Inspect generated SQL and ownership using the [migration guide](aonida/migrations.md). Never apply it implicitly. |
| Investigate a surviving mutant. | Identify an observable counterexample or demonstrate equivalence and reproduce the result with the mutation procedure. |
| Refresh installed guidance. | Inspect the packed version, resolve the installed index and verify managed updates preserve owner text. |
| Continue private integration. | Reconcile the exact PR head, state and CI using [maintenance](maintenance.md). Do not duplicate an existing or merged PR. |

### Installed application exercise

With current staged distributions, `bun run test:consumer` uses packed artifacts and the [blog fixture](../tooling/maintainers/fixtures/blog.ts.txt). It checks model registration, field localization, relationship targets, a module, email adapter, private selection rejection, invalid configuration, updated starter instructions and the installed SDK example under both TypeScript resolutions. It does not prove live authorization or migrate a database. For storage changes separately follow [migration review](aonida/migrations.md) on an isolated copy.

For an offline comparison, give fresh sessions the same generated schema, SDK, package manifest and installed guides. Vary only the availability of starter instructions and skills. Ask for a typed function returning the first ten Polish article titles. Check strict compilation and capture one SDK request with an injected transport. Require page 1, limit 10, locale `pl`, only `title` selected and results in order. Record consulted files, retries and failures. Do not enable editorial MCP for this task.

## Database profiling

Reserve a fresh disposable loopback PostgreSQL 18 cluster. Set `AONIDA_TEST_POSTGRES_ADMIN_URL` privately as for integration testing. Use a dedicated server with `pg_stat_statements` preloaded for query counts. Never share a cluster with tests comparing the database inventory. Build the workspace first. Run from the repository root and keep output outside Git.

```sh
bun packages/aonida/scripts/database-profile.ts > ~/profile.jsonl
PROFILE=storage DOCUMENTS=10000 LANGUAGES=1 bun packages/aonida/scripts/database-profile.ts > ~/storage.jsonl
```

The first event identifies the generated test database, commit and settings. Normal completion and caught failures drop that database. After abrupt termination verify the cluster owner, database name against the first event and absence of live sessions before manual cleanup. Keep completed JSON lines. Start a new run for another configuration. No in-place resume or production target is supported.

- Defaults are 1,000 posts, three languages, ten edits, ten credited people, four concurrent lookup clients and seed 1534. Positive integer limits for `DOCUMENTS`, `LANGUAGES`, `SAVES`, `LINKS`, `CLIENTS` and `SEED` are 1,000,000, 5, 1,000, 100, 32 and 1,000,000 respectively. Increase one dimension at a time after checking memory, disk, temporary space and WAL. The seed varies payloads. Runtime identities and timestamps vary by run.
- One Local API control exercises publication and revisions. Bulk SQL generates synthetic identities, translations, active JSONB drafts, current pairs and reverse projections in bounded transactions. English covers all records. Each additional language covers every second, third, fourth or fifth record. Three out of five publish English. Bulk data omits editor history, activity and external objects. Use it for capacity and read behavior only.
- Each scale runs ANALYZE. Table bytes include TOAST. Add index bytes once. Heap bytes are a subset. Database bytes also include catalogs. WAL positions are cluster-wide. Use a quiet instance. Counts from statistics are estimates except explicit counts. A null call delta means statement statistics were evicted.
- The full profile warms each list or SQL probe before collecting raw milliseconds. Exclude initial edits and concurrent lookups for warm summaries. Compare equivalent response sizes and repeat on idle hardware. At each scale the control measures current and draft point reads, current pages, six ordered link updates, one publication and one withdrawal. A single write sample is diagnostic only. The control is republished and its ordered links checked before continuing. These actions add history to subsequent capacity samples. After the capacity series, the disposable fixture drops and recreates its page-order index for paired SQL and transactional rollback probes. The spills event attributes temporary writes to normalized statements. Storage mode skips those probes, timing of reads and the extension. Never use timing as a CI assertion.
- For storage layout comparisons use `PROFILE=lifecycle DOCUMENTS=50 LANGUAGES=3 LINKS=10 SAVES=10 bun packages/aonida/scripts/database-profile.ts` on an isolated cluster with pg_stat_statements preloaded. This mode caps the cohort at 1,000. It uses Local API writes, publishes English for every cohort member, then edits each English title once. The control document is additional. Compare the same seed, operations, settings and locale distribution. Report physical snapshot counts separately because a logical save may produce several rows. The two-instance publication race runs outside measured samples. The withdrawal phase follows it and has its own counters. Catalog counts cover public profile objects only. Include the separate Content reverse index in storage totals.

### List, reference and pool qualification

Run these modes separately under the same isolation rules. Use the same seed, fanout, client count and locale distribution on both revisions.

```sh
for size in 1000 10000 100000; do
  PROFILE=queries DOCUMENTS=$size SAMPLES=20 bun packages/aonida/scripts/database-profile.ts > "$HOME/queries-$size.jsonl"
done
PROFILE=queries DOCUMENTS=1000000 SAMPLES=3 bun packages/aonida/scripts/database-profile.ts > "$HOME/scale.jsonl"
PROFILE=links LINKS=100 SAVES=20 bun packages/aonida/scripts/database-profile.ts > "$HOME/links.jsonl"
PROFILE=pool CLIENTS=4 bun packages/aonida/scripts/database-profile.ts > "$HOME/pool.jsonl"
```

- Queries warms each Local API request and checks the IDs and total for every repetition. The page size is 25. Deep offset starts at 80% of the fixture. The adapter compiler captures bound statements for separate `EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON)` runs after sampling. Plans exclude reference hydration and application work. Compare root buffer totals without adding child totals again. A statement statistic eviction invalidates that call delta. Short scale probes are diagnostics only.
- Links performs direct saves with an unchanged ordered collection, a swap of the first two targets and a full reversal. Each save also changes a scalar. Compare row transaction IDs and WAL as well as elapsed time. Only the first two positions should change in a swap.
- Pool compares independent warmed driver and MikroORM queries, transactions, application reads and policy checks. These are separate distributions. Sampling every 5 ms can miss short waits. Monitor the database separately from the benchmark process. A busy development host can dominate elapsed time. Repeat on equivalent hardware before using any result for capacity planning.

### Lifecycle qualification

With the isolated PostgreSQL integration environment and pg_stat_statements enabled, run `DOCUMENTS=1000 bun packages/aonida/scripts/lifecycle-profile.ts` and repeat with 10000 and 100000. Keep other writers off the cluster for WAL measurements. The profiler uses disposable databases, SQL fixture loading and timed application operations. Compare the JSON lines with the Stage 15.3.5 ledger.
