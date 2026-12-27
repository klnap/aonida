---
name: aonida-verify
description: Select verification levels and run focused checks for Aonida code, documentation and tooling changes in this monorepo. Excludes installed applications and release operations.
---

# Verify a repository change

Follow [parallel development](../../../docs/maintenance.md#parallel-development) and [efficient sessions](../../../docs/quality-gates.md#efficient-sessions). Run `node tooling/maintainers/resume.mjs --all` and reconcile Git, evidence, live processes and hosted checks. Before expensive work establish which inputs changed, why existing evidence and CI are insufficient and which smaller test would answer the question. Reserve `verifying` for one expensive local check. Keep focused checks in `implementing`.

Start at the repository root with the pinned Bun workspace and Node 26. Use the [engineering verification policy](../../../docs/quality-gates.md) for Level 1 focused local checks, Level 2 hosted PR and main gates, and separately authorized Level 3 qualification. Follow [independent approval](../../../docs/maintenance.md#private-integration) for dependency decisions. Never apply development exceptions to release. Recover affected [limitation IDs](../../../docs/architecture/outstanding-qualification.md#engineering-limitations) and check whether their evidence still holds. Inspect the diff, nearest tests, package scripts and valid evidence. Check [security](../../../SECURITY.md) for sensitive changes. If dependencies are missing or changed, use the frozen installation in the matrix.

1. Cover new behavior and relevant failures. Reproduce defects with the smallest matching test when feasible. Record expected vs actual from a public contract or persisted state. Run `node_modules/.bin/vp test path/to/file.test.ts` with the actual test path. Root `bun run test` already supplies broad filters, so appending a path can run unrelated suites.
2. For cross-package source behavior add `--config coverage.config.ts` to that focused invocation. Reuse current staged output or run `bun run build:packages` once for declarations and installed packages. Check both resolutions if they differ. Never infer distribution compatibility from aliases.
3. Verify both denial and success for authorization. For persistence use a disposable database and the real transaction boundary. If isolated services are unavailable, record the gap and continue offline checks. Never substitute mocks for rollback evidence.
4. For surviving mutants follow the mutation row in the matrix. Compare original and mutated paths on legal inputs, add a distinguishing assertion and rerun that target. Require a reachability or equivalence argument for each remaining survivor. Separate infrastructure failures.
5. Record affected guarantees, exact revision, fixtures, result and remaining risk. Start the [background monitor](../../../docs/maintenance.md#background-checks-and-isolation) on each PR and integrated SHA. Immediately continue eligible work. Inspect failing steps and rerun only invalidated checks. Preserve required gates and [finish cleanup](../../../docs/maintenance.md#managed-worktree-cleanup).
