# Agent loops

Copy [instructions](thread-instructions.template.md) and [state](thread-state.template.md) to the worktree root as `thread-instructions.md` and `thread-state.md`. Fill in the placeholders for one task. Keep instructions stable. Replace the checkpoint after each successful check. If a check fails, keep the last successful timestamp and record the blocker.

## T3 thread modes

With the [thread-compaction mod](https://www.agent-native.com/apps/mods/thread-compaction/), right-click a thread and choose **Compaction → Loop** or another mode.

- **Standard** keeps normal conversation history. Use it for everyday coding and watching one PR through CI.
- **Eager** compacts earlier. Use it to finish a long debugging session once the cause and regression test are known.
- **Stateless** starts each turn fresh. Use it for independent checks that need no handoff.
- **Loop** starts each turn fresh with a short, replaceable T3 note. Use it for recurring checks. The note is separate from the worktree files.

For long-running jobs, schedule a fresh session in the same worktree each run. This works without the mod. Use the [two-file handoff](https://www.agent-native.com/articles/the-hidden-cost-of-agentic-loops/) with this prompt.

> Read thread-instructions.md and thread-state.md. Do the job. After a successful check, replace thread-state.md with the latest checkpoint, open work and anything you learned that the next run needs. Keep it under 10 lines. Fetch older details only if you need them.
