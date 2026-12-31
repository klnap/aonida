---
name: aonida-verify
description: Select verification levels and run focused checks for Aonida code, documentation and tooling changes in this monorepo. Excludes installed applications and release operations.
---

# Verify a repository change

Before starting or resuming an issue, follow [autonomous recovery](../../../docs/maintenance.md#autonomous-recovery). Verify the combined diff against current main, including adopted edits. Recheck evidence whenever the inputs change.

Before any PR, including drafts, apply the [complete issue checks](../../../docs/maintenance.md#complete-issue-checks). Verify the full original scope through intended entry points and complete independent review and required local checks. Only heavy CI verification may remain pending.

Before creating or moving tests, run `node tooling/maintainers/test-ownership.mjs --guide PATH...` with repository-relative targets. Check the owner, suite and prerequisites. For moves, follow the [discovery comparison](../../../docs/quality-gates.md#test-ownership-and-discovery) before claiming the tests still run.

Follow [parallel development](../../../docs/maintenance.md#parallel-development) and [Nx verification](../../../docs/quality-gates.md#build-once-and-reuse-evidence). Run `bun run check:fast` by default. Optionally inspect its selection with `bun run check:fast --plan --json`; pass explicit repository-relative paths for a focused diagnostic. `check:fast` must remain offline and lightweight. Follow [integration management](../../../docs/maintenance.md#private-integration) through verification on main. Inspect selection for missing business or security guarantees. CI independently verifies the full integration and built packages.

The default selection combines the branch diff against the merge base with tracked edits and untracked files. It runs scoped formatting and lint, TypeScript for changed files and direct importers, focused offline unit tests, and lightweight static checks. It does not start services or run browser, full build, or full architecture suites. Dashboard, Management OpenAPI and instruction changes select their contract checks. Review deletions, transitive callers and changes without matching tests manually. Use explicit paths such as `bun run check:fast packages/modules/media/framing.ts` to investigate a failure. Use `bun run check:affected` only for intentional broad local reproduction; use `bun run check:full` when explicitly requested. GitHub Actions runs heavyweight integration checks. Do not add or run Dashboard UI tests unless explicitly requested.

Use the pinned Bun workspace and Node 26. Use the [engineering verification policy](../../../docs/quality-gates.md) for Level 1 focused local checks, Level 2 hosted PR and main gates, and separately authorized Level 3 qualification. Follow [independent review](../../../docs/maintenance.md#private-integration) for dependency decisions. Never apply development exceptions to release. Recover affected [limitation IDs](../../../docs/architecture/outstanding-qualification.md#engineering-limitations) and check whether their evidence still holds. Inspect the diff, nearest tests, package scripts and valid evidence. Check [security](../../../SECURITY.md) for sensitive changes. If dependencies are missing or changed, use the frozen installation in the matrix.

1. Cover new behavior and relevant failures. Reproduce defects with the smallest matching test when feasible. Record expected vs actual from a public contract or persisted state. Run `node_modules/.bin/vp test path/to/file.test.ts` with the actual test path. Root `bun run test` already supplies broad filters, so appending a path can run unrelated suites.
2. For cross-package source behavior add `--config coverage.config.ts` to that focused invocation. Reuse current staged output or run `bun run build:packages` once for declarations and installed packages. Check both resolutions if they differ. Never infer distribution compatibility from aliases.
3. Verify both denial and success for authorization. For persistence use a disposable database and the real transaction boundary. If isolated services are unavailable, record the gap and continue offline checks. Never substitute mocks for rollback evidence.
4. For surviving mutants follow the mutation row in the matrix. Compare original and mutated paths on legal inputs, add a distinguishing assertion and rerun that target. Require a reachability or equivalence argument for each remaining survivor. Separate infrastructure failures.
5. Record affected guarantees, exact revision, fixtures, result and remaining risk. Monitor PR and integrated main checks while continuing independent work. Inspect failures and rerun invalidated checks. Preserve required gates.
