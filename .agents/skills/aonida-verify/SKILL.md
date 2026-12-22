---
name: aonida-verify
description: Select verification levels and run focused checks for Aonida code, documentation and tooling changes in this monorepo. Excludes installed applications and release operations.
---

# Verify a repository change

Apply [efficient sessions](../../../docs/quality-gates.md#efficient-sessions) throughout verification. Follow [parallel development](../../../docs/maintenance.md#parallel-development). Run `node tooling/maintainers/resume.mjs --all`, reconcile each task and check capacity, approval and conflicts. Save progress before long checks. Continue eligible work in isolated checkouts while CI runs. Serialize integration through green main. Archive evidence and [finish cleanup](../../../docs/maintenance.md#managed-worktree-cleanup). Reconcile pending cleanup on recovery.

Start at the repository root with the pinned Bun workspace and Node 26. Use the [engineering verification policy](../../../docs/quality-gates.md) to select the level and applicable gates. Recover affected [limitation IDs](../../../docs/architecture/outstanding-qualification.md#engineering-limitations) and check whether their evidence still holds. Inspect the diff, nearest tests, package scripts and valid evidence. Check [security](../../../SECURITY.md) for sensitive changes. If dependencies are missing or changed, use the frozen installation in the matrix.

1. Cover new behavior and relevant failures. Reproduce defects with the smallest matching test when feasible. Record expected vs actual from a public contract or persisted state. Run `node_modules/.bin/vp test path/to/file.test.ts` with the actual test path. Root `bun run test` already supplies broad filters, so appending a path can run unrelated suites.
2. For cross-package source behavior add `--config coverage.config.ts` to that focused invocation. Reuse current staged output or run `bun run build:packages` once for declarations and installed packages. Check both resolutions if they differ. Never infer distribution compatibility from aliases.
3. Verify both denial and success for authorization. For persistence use a disposable database and the real transaction boundary. If isolated services are unavailable, record the gap and continue offline checks. Never substitute mocks for rollback evidence.
4. For surviving mutants follow the mutation row in the matrix. Compare original and mutated paths on legal inputs, add a distinguishing assertion and rerun that target. Require a reachability or equivalence argument for each remaining survivor. Separate infrastructure failures.
5. Check adjacent callers and report revision, command, fixtures, result and remaining uncertainty. Trace shared inputs and broaden checks when impact is uncertain. Check dispositions against the register and report open material items with their next conditions. Preserve all final integration gates.
