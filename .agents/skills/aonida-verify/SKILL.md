---
name: aonida-verify
description: Select and run focused regression or mutation checks for Aonida framework changes in this monorepo. Excludes installed applications and release operations.
---

# Verify a framework change

Start at the repository root with the pinned Bun workspace and Node 26. Inspect the diff, nearest tests, package scripts and [gate matrix](../../../docs/quality-gates.md). Check [security](../../../SECURITY.md) for sensitive changes. If dependencies are missing or changed, use the frozen installation in the matrix.

1. Reproduce the observable failure with the smallest matching test. Record expected vs actual from a public contract or persisted state. Run `node_modules/.bin/vp test path/to/file.test.ts` with the actual test path. Root `bun run test` already supplies broad filters, so appending a path can run unrelated suites.
2. For cross-package source behavior add `--config coverage.config.ts` to that focused invocation. Rebuild before checking compiled declarations or installed packages. Check both resolutions if they differ. Never infer distribution compatibility from aliases.
3. Verify both denial and success for authorization. For persistence use a disposable database and the real transaction boundary. If isolated services are unavailable, record the gap and continue offline checks. Never substitute mocks for rollback evidence.
4. For surviving mutants follow the mutation row in the matrix. Compare original and mutated paths on legal inputs, add a distinguishing assertion and rerun that target. Require a reachability or equivalence argument for each remaining survivor. Separate infrastructure failures.
5. Check adjacent callers and report revision, command, fixtures, result and remaining uncertainty. Escalate shared or uncertain changes to the full graph. Preserve all final integration gates.
