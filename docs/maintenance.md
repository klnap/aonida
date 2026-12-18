# Maintainer memory

Use [foundation](architecture/foundation.md) for boundaries, [unified execution](architecture/unified-execution.md) for execution decisions and [access management](architecture/access-management.md) for permissions. Search the [completion ledger](feature-completion.md) by behavior for evidence and limitations. Historical results describe their tested revision. Keep implemented, proposed and unsupported behavior distinct. Update relevant contracts with changes, including Dashboard/backend agreements.

## Resume

Keep a private checkpoint outside the checkout. Record branch, base and HEAD, local commits, tracked and untracked changes, active processes, completed work and commands with results, evidence locations, confirmed defects, limitations, open PRs, pending work and the exact next action. Exclude credentials and raw payloads. Resume with “Read the checkpoint at <location>, verify state and continue within approved scope.” Compare with `git status -sb`, `git rev-parse HEAD`, `git log --oneline origin/main..HEAD`, running processes and hosted PR/CI state before trusting prior evidence. Preserve work across interruptions.

## Private integration

For each stage, establish acceptance criteria, examine the implementation and evidence, then research, implement, test and document as needed. Verify architecture, compatibility, security, data integrity and deterministic execution. Review the actual diff and failure evidence in proportion to risk, using isolated review contexts where available. Include negative tests, runtime evidence and security-oriented review for high-risk changes. Correct material defects and repeat affected checks. Record limitations and evidence in the completion ledger. Reopen accepted work only for a material finding.

For private integration, the owner accepts evidence-backed technical review without a separate manual sign-off wherever governing standards permit. Identify who or what performed the review. Automated verification confers no independent human or external security approval. Preserve enforced reviews, checks and protections. Confirm the exact accepted head and successful hosted CI before merging. Verify the integrated commit and hosted checks on `main`, then synchronize the checkout and record the result.

Continue through explicitly approved stages without routine confirmation. Respect the feature freeze and keep Dashboard UI/UX last. Investigate technical uncertainty first. Escalate unresolved access or infrastructure blockers, mandatory external approvals, destructive or irreversible actions, material scope changes and legal or licensing decisions. Public release and production deployment require separate authorization.


## Naming

- Name things by what they do, not by the product they belong to. Use neutral implementation names and add qualifiers only when context needs them.
- Use package names and intentional presentation to convey product identity. Keep default Dashboard copy neutral and in the Dashboard translation catalog.
- Treat supported APIs, routes, persisted identifiers, protocol values, and installation namespaces as compatibility contracts. Review existing consumers, data, and mixed-version deployments before renaming a contract.
- Keep cohesive files together. A naming cleanup should clarify responsibilities without adding abstractions or reorganizing packages.

## Cross-module navigation

- Graphify is a local navigation aid, not the source of truth. Setup: `bun run graphify:setup` (needs `uv`, pins `graphifyy` 0.9.104). Build: `bun run graphify:build` (`graphify extract . --code-only`, local AST only, no API key, no cloud). Refresh: `bun run graphify:update`. Query: `bun run graphify:query -- "question"`, `graphify:path -- "A" "B"`, `graphify:explain -- "Symbol"`.
- For cross-module work: query the graph, find affected symbols and consumers, read the actual source, then change it. Refresh after coherent architectural changes.
- Treat INFERRED and AMBIGUOUS edges as hints, not proof. Graph communities are not domain boundaries. Do not use the graph alone for cycle detection.
- Scope lives in `.graphifyignore`. Output in `graphify-out/` stays local and Git-ignored. Never connect Graphify Cloud or a hosted MCP.

## Lessons from regression tests

- Check persisted state after rollback, including admitted work whose exception was caught. See [transaction scope](maintainer-framework.md).
- Compare Dashboard actions with actual authorized writes. Exercise out-of-order responses and edits made while a save is pending. A rollback must preserve newer input.
- Verify publication separately for each locale across write and read interfaces. Do not infer fallback from normalization.
- Measure interactions alongside bundle size. Use observable behavior for coverage and keep denominators stable. See [qualification](architecture/behavioral-qualification.md).

## Repository context decision

Accepted for this workspace. Keep vocabulary and lessons on demand, use existing architecture records for decisions and the existing instruction tests for budgets. No extra setup skill or workflow is required. Keep [consumer guidance](../skills/aonida/SKILL.md) separate.

The [Blazity Atlas](https://github.com/Blazity/atlas) 0.6.0 minimal pilot appended a mandatory block after the terminal consumer block and instructed every change to load all memory and vocabulary. Path aliases and disabling planning paths do not change that policy. Reordering alone leaves the reading requirement, and doctor repairs customized text. Avoid a fork or periodic rewrites. Revisit when both entrypoint ownership and selective reading are configurable. No Atlas installation is required.

## Vocabulary

- A [model](aonida/models-modules-providers.md) declares keyed fields. The compiled schema resolves registered declarations. A document is the content exposed through the API. A record is a stored instance, including backing records. A locale selects localized values. A version guards writes against stale state, while a revision captures history.
- A module owns domain behavior. A provider implements a technical capability. An extension contributes at a supported integration point such as a Dashboard view. A [workflow](aonida/workflows.md) coordinates durable steps. A Job is worker-executed work with its own lease.
- The [Local API](aonida/interfaces.md) runs in process. Content API serves public reads. Management API exposes protected administrative operations. Dashboard is the browser administration client. Authentication establishes identity. Authorization checks the actor's grants and applicable policy for each action.
