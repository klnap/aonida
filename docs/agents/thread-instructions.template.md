# Aonida issue #<number>

Check the assigned Project #3 issue and its existing PR for new reports, replies and CI failures since the checkpoint. Work only on <scope> in this worktree. If nothing changed and no action is due, stop.

Reproduce each new bug with a focused failing test. Fix the cause and rerun that test and `bun run check:fast`. Update the existing PR if one exists. Follow the complete issue checks in `docs/maintenance.md` before opening a PR. Check remote state before retrying any write.

Mark Done only after meeting <acceptance criteria>, passing review and required CI, verifying the merge on main and confirming issue closure. Record concrete blockers and the next check. Keep secrets and raw logs out of the handoff.
