# Maintainer quality gates

Use Node 26 and the Bun version in the root `packageManager` field. Run these commands from the repository root in a disposable source copy if the development Dashboard is using local build output.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check:dependencies
bun run check:ci
```

`check:ci` stops at the first failing command. To reproduce a failure, rerun the command printed immediately before it. Run `bun run typecheck` before the architecture, package, and coverage checks on a fresh checkout. It builds the workspace and runs the consumer declarations against the rebuilt public exports. The export checker reads npm's local dry-run pack inventory and does not execute the exported modules.

## Gate matrix

GitHub Actions runs the offline workflow on pushes to `main` and pull requests targeting `main`. All commands fail the job on a nonzero exit. GitHub reports the check result. Enforcement through required checks is controlled by repository settings.

| Guarantee | Command or check | Environment and trigger | Failure and limits |
| --- | --- | --- | --- |
| Frozen dependencies | `bun install --frozen-lockfile --ignore-scripts` | Hosted Ubuntu runner and local reproduction | Rejects an inconsistent lockfile and skips install lifecycle scripts. |
| Build, strict TypeScript and public contract declarations | `bun run typecheck` | Offline job and local `check:ci` | Builds the workspace once, checks consumers against fresh output and rejects type errors. |
| Package export consistency | `bun run check:exports` | Offline job and local `check:ci` after build | Rejects packaged test files and missing exact, wildcard, or executable targets across the three distributions. Build and consumer tests cover resolution and types separately. |
| Business, security and unit regressions | `bun run test:coverage` | Offline job and local `check:ci` after build | Runs the same unit suite as `bun run test`, with coverage. Authentication tests exercise synthetic policies and credentials. |
| Coverage regression | Thresholds in `vite.config.ts` | Same unit run | Names the affected file and metric. Run `bun run test:coverage` and open `coverage/index.html` to locate missed branches. |
| Package ownership, source and browser boundaries | `bun run check:architecture` | Offline job and local `check:ci` after build | Both graphs must pass. Package exports that resolve through built artifacts require the build first. |
| Localization | `bun run i18n:check` | Offline job and local `check:ci` | Flags localization contract errors. Existing informational diagnostics can still appear. |
| Build tooling | `bun run check:tooling` | Offline job and local `check:ci` | Vite+ verifies the tracked build and packaging entry points. |
| Git whitespace | `git diff --check <base> HEAD` | Hosted job before installation. Use the PR base or pushed-from commit locally. | Flags whitespace in changed lines. A new ref with an all-zero previous SHA is checked against an empty tree. |
| Introduced secrets | `gitleaks git --redact=100 --no-banner --log-opts="--diff-merges=first-parent <base>..HEAD"` | Hosted job before installation. Run the same command with Gitleaks 8.24.3 locally. | Flags findings with values redacted. A new ref falls back to scanning history reachable from HEAD. Heuristic detection and a scoped history scan leave residual risk. |
| Known dependency vulnerabilities | `bun run check:dependencies` | Hosted job before installation and local reproduction with registry access | Bun checks the lockfile. High and critical findings and failed advisory requests block the job. Lower severities are outside the blocking threshold. |
| PostgreSQL, migrations, queues and deployment-specific behavior | `bun run test:integration` and `bun run test:migrations` | Explicit infrastructure-backed verification | Separate evidence from disposable environments. Ordinary CI runs only the offline suite. |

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

The workflow pins actions to commit SHAs and verifies the Gitleaks archive against a pinned digest. It uses read-only repository access, disables persisted checkout credentials, and runs pull requests under the ordinary `pull_request` event. A fresh runner builds once and runs unit tests once. Superseded runs are cancelled and execution is bounded to 15 minutes. Coverage files stay in the local or ephemeral runner workspace. See the [GitHub Actions secure use reference](https://docs.github.com/en/actions/reference/security/secure-use) and [Bun audit reference](https://bun.com/docs/pm/cli/audit).
