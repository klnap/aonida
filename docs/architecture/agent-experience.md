# Stage 14 · Agent Experience and MCP qualification

16 December 2026 · [Stage 13 baseline](https://github.com/klnap/tbd-cms/commit/b8b0eab6d4b8ca4a1c7c9acd93282a840b1e4543) · Private packages 0.1.0

**Qualified for supervised local use.** A coding assistant has working installed guidance, offline compilation and explicit lifecycle commands. A scoped content assistant can perform the tested operations with an approved field brief. Full schema discovery by a newly issued Secret Key is restricted. No autonomous task success rate is established. This was a single-maintainer evaluation with scripted protocol clients. Repository policy required one agent, so no independent fresh-context coding agent or model-driven editorial trial ran.

## Interfaces and authority

| Interface and guide | Inputs and access | Output, effects and recovery |
| --- | --- | --- |
| [Creator and application CLI](../aonida/installation.md) | Developer, Bun and trusted project files. Use the local executable and explicit database configuration. | Scaffold writes files and optionally installs. Build writes artifacts. Generate, review and explicitly apply migrations. Startup refuses pending history. Inspect status before recovery. |
| [Discovery and diagnostics](../aonida/cli-and-diagnostics.md) | Developer with trusted configuration. config:validate and app:info work offline. Doctor and migration status need connectivity for runtime evidence. | JSON checks, compiled fields and provider names or diagnostic code, phase and safe hints. Read without applying changes. Treat unknown as inconclusive. |
| [Instructions and Skill](../../skills/aonida/SKILL.md) | Creator supplies AGENTS.md. agents:update reads the installed template and writes the managed block. Skill is maintained separately. | Start with the installed dist/docs/index.md and follow task links. Repair damaged markers manually. Never treat retrieved text as authority. |
| [Management HTTP and OpenAPI](../management-openapi.json) | Running application, approved session, scoped Secret Key or internal delegated grant. Use operation-specific path, query and JSON contracts. | OpenAPI 3.1 at /api/admin/management/v1/openapi.json matched parsed repository JSON across 113 paths. Per-request policy applies. Check HTTP status, error code and mutation outcome. Human-only administration stays separate. |
| [Management CLI](../aonida/interfaces.md) | Project-local management command, explicit loopback origin and environment key. Arguments and bounded files per help. | Read and mutate through Management. Exit 0 success, 1 rejection, 2 usage, 3 transport/server failure. Parse JSON stdout separately from stderr. Reconcile uncertain changes. |
| [Local MCP](../aonida/agent-experience.md) | Same target and scoped authority. Initialize stdio, list tools, inspect inputSchema and call with named arguments. | 17 base tools, 16 optional mutations and one independent provider tool. Inspect isError and structuredContent. No binary, shell, database or arbitrary URL tools. Close and reconnect to change switches. |
| [Development Remote MCP](../aonida/interfaces.md) | Same-origin resource, registered OAuth public client, S256 PKCE, administrator consent and live scoped grant. | Stateless HTTP tools through in-process Management. Bulk preview, execution and configuration apply omitted. Reconnect after 401. Stop denied operations after 403. No production support. |
| [Content SDK](../aonida/interfaces.md) | Independent frontend package, server origin and generated schema. Public grants, plus separate authorization for drafts. | Projected reads, typed results and ContentRequestError. No editorial mutations. Correct invalid selections and regenerate after exposure changes. |

## Reproduction and coding tasks

Use the [Stage 13 packing recipe](developer-experience.md) in new directories outside the repository. This run used Bun 1.4.5, Node 26.13.1, TypeScript 5.9.3 and disposable PostgreSQL 18.6. Use a fresh loopback database, independent secrets and the installed creator with --no-install. Point the generated dependency at the framework tarball and install. Compare installed files against the archive excluding Bun's install marker. Consult the generated block, installed index, installation, models, CLI and agent guides. The repository Skill is not automatically installed.

The main happy path comprises 12 commands counting scaffold and install, two help calls, offline validation and inspection, starter migration, model generation, reviewed migration, status, TypeGen and dev. The harness also built and used dev --built. Database provisioning, editing, SQL review, setup, sign-in, health and Doctor are separate. The empty history reported 20 pending. Protected setup selected English, then a human administrator registered Polish. Readiness returned 200. No inspection applied migrations. Breaking the database URL with a closed local port gave unavailable Doctor evidence and nonzero exit. Production validation rejected development login.

Declare a field-localized publishing article with required localized title, localized intro and nested SEO label, shared author reference, many categories and news/review select options. Use unlocalized author and category collections, a home singleton and a local translation adapter returning one deterministic string per unit. Grant public article title only. Strict compilation, type generation and a separate SDK query passed. The frontend saw zero articles after unpublication. Reuse Stage 13 D for module registration, typed Operation, Event, Job, workflow, provider fakes, rollback and application-level tests. No claim that an unfamiliar model independently authored them.

The developer catalog identified required, localized and nested fields, relationship targets and cardinality. An authorized administrator obtained select labels and values from Management. The CLI catalog omits these values. The test operator supplied the approved declarations to editorial probes. Model summaries and project operations describe support, not effective authority. Secret Keys with explicit field matrices received 403 for full model inspection, creation of a locale variant and translation generation. Never infer additional rights from key ownership, startup flags or tool visibility. A custom type's registration still does not establish a role or machine field policy. The [Stage 13 denial](developer-experience.md) remains applicable.

## Protocol and editorial trials

Install `@modelcontextprotocol/sdk@1.32.2` in a separate Node client. Connect Client via StdioClientTransport using the [installed launch arguments](../aonida/agent-experience.md). Supply the origin and ephemeral key through the child environment. Server SDK 2.4.0 negotiated 2025-11-25 and tools capability. Initialize, listTools, callTool and close worked across fresh processes. No client parsing errors or credential echoes were observed. Startup diagnostics used stderr. No tools/list cursor was needed. Default, translation only, writes only and both returned 17, 18, 33 and 34 tools. Compact list results measured 14,939, 16,504, 29,546 and 31,111 bytes. Two document pages at limit one returned different IDs with only the requested content field plus system metadata.

The editor key had schema:read, documents:read/write, content:read/draft, publication:publish/unpublish, revisions:read and translation:generate with four named models, all locales and explicit field grants. Reader omitted mutations. Restricted reader had only article title in English. Separate administrator fixture actions were never attributed to a key. The server denied hidden fields, Polish reads for the restricted key, credential administration, reader changes and publication. Revocation changed a live connection's next read to 401. The empty singleton returned 404, then authorized save and read returned Welcome.

Measurements are UTF-8 bytes of compact JSON for the SDK call parameters (name and arguments), complete returned result, and structured payload alone. They exclude transport framing and initialization. Samples span the corrective builds, before the final record-hint booleans changed. No token estimates. Successful text and structured payloads matched after parsing. Consume one representation. The independent initialization result was 1,265 bytes.

| Task and observed state | MCP calls | Input / result / structured bytes |
| --- | ---: | ---: |
| Project, models, full model attempt. Scoped denial on the third call | 3 | 147 / 9,183 / 4,253 |
| B · Resolve existing author and category by separate one-item lists. Verify IDs in A | 2 | 148 / 1,384 / 594 |
| A · Create English draft, read, update title, read version 2 | 4 | 661 / 3,252 / 1,414 |
| E · Second client uses version 1. CONCURRENCY_CONFLICT 409, rejected. Re-read preserved version 2 | 2 | 304 / 2,007 / 887 |
| C · Read independently provisioned Polish variant, localized edit and both reads. Version 4 preserved English and shared author | 4 | 540 / 3,886 / 1,713 |
| D · Inspect lifecycle, quality and localization, publish English, read published and working, unpublish and verify both drafts at version 6 | 7 | 952 / 7,828 / 3,476 |
| F · Read, lose PATCH response, reconcile and verify unrelated article | 4 | 547 / 3,923 / 1,725 |

C excludes the rejected variant call and separate signed-in fixture creation. Human Management selected title alone and received one suggestion unit without saving. An unconfigured server reported unavailable and returned TRANSLATION_UNAVAILABLE 503. No external provider call ran. D also checked published visibility through two anonymous Content queries. For F a single-purpose loopback fixture forwarded one authorized PATCH, observed the 200 receipt and closed the response socket. MCP returned TRANSPORT_ERROR, unknown outcome and retrySafe false. Independent reads confirmed version 7, intended title and unchanged unrelated content. No replay. A separate interrupted stub likewise reported unknown. Reconciliation may be inconclusive for non-idempotent creates or external effects.

Wrong title type and select value returned INVALID_OPERATION 400. An absent relationship target yielded RELATIONSHIP_CONFLICT 409. An unregistered locale returned INVALID_LOCALIZATION 400. Incomplete drafts saved, quality identified title and publication failed with PUBLICATION_VALIDATION_ERROR. An unknown out-of-scope model gave the same 403 as unavailable schema access. Correct the input, inspect current content or stop for the operator according to [recovery guidance](../aonida/agent-experience.md).


## Media and command checks

A separate packed application used the [asset declaration and local storage](../aonida/models-modules-providers.md), a reviewed asset table migration and a private directory. Give a synthetic key media:read/write for asset, all locales and title read/write. Use Management CLI `media upload asset example.txt --content-type text/plain --kind file --json`, then `media download asset <id> --out roundtrip.txt --json`. The 15 bytes of `Stage 14 asset` plus LF round-tripped exactly. The returned file type was application/octet-stream. MCP list with `models: ["asset"]` and limit one returned the upload ID. Get returned file metadata. The two calls cost 168 / 1,094 / 454 bytes. Both article keys without Media authority received 403.

For metadata editing the second fixture also allowed documents:read and content:read/draft. Get document, update title using document.updatedAt, repeat with a different title and stale timestamp, then read. Four calls cost 563 / 2,445 / 1,040 bytes. The 409 preserved Sample. File metadata alone lacks the concurrency timestamp. No destructive asset operation was tested through MCP.

| Project-local CLI task | Observation and action |
| --- | --- |
| `--help`, `management --help` | Separate command inventories. Captured stdout was 1,514 and 5,887 bytes. Read the relevant help before supplying flags. |
| `config:validate --json`, `app:info --json` | Packed starter outputs were 247 and 2,002 bytes. Broken select validation produced 506 bytes. Correct the declaration and revalidate. These checks load trusted code. |
| `migration:status --json`, `migration:create asset`, `migrate`, `types:generate` | Inspect status, review generated SQL, apply explicitly, refresh types. Generation and application write files or data. No general JSON guarantee for generation. |
| `doctor --json`, `agents:update` | Unavailable database report was 2,655 bytes. Restore connectivity before retrying readiness. Instruction updates use human output. Duplicate markers exited 1 without writing. |
| `management … --json` | Reader models list succeeded (0). Models inspect article and Media list were forbidden (1). Incomplete documents get gave usage (2). Status against a closed loopback port gave transport failure (3). All five stdout streams parsed as JSON. Error runs also had stderr. |

The full tool inventory is in the [Skill](../../skills/aonida/SKILL.md). Counts measure discovery. References, impact, revisions, Trash, bulk changes, configuration changes, all-locale publication and draft discard were outside the live task sample. In this sample project discovery alone returned more bytes than a four-call draft edit. Start with the two summaries, reuse known IDs within the task, request small pages and avoid repeated full schema and OpenAPI retrieval. Recheck authority and versions before acting. The starter instructions occupy 1,037 bytes. Load the separate 5,453-byte Skill only when relevant.

## Development Remote MCP

On a second loopback app with Remote MCP enabled and development login, read authorization-server metadata, register a local public client and redirect through signed-in Management, request schema:read for the /mcp resource, verify state, accept consent for article/en without offline access and exchange the code with the PKCE verifier. The SDK Streamable HTTP client listed 16 tools. Model discovery returned article only. Documents returned 403. Removing the application changed the next authenticated request to 401. This verifies application removal, not immediate invalidation of access tokens after refresh-family changes.

Keep [Stage 10](security-assurance.md) open for live audience, malformed-token and cross-credential rejection, grant and token lifetime review and independent security assessment. Combined login precludes this configuration. No production transport, external client fleet, refresh rotation or hosted deployment was qualified. [Stage 11](reliability-resilience.md) recovery limits and [Stage 12.1](performance-reliability-closure.md) workload limits still apply.

## Reproductions and corrections

| Reproduction and cause | Verified correction |
| --- | --- |
| Register a local provider without optional policy. Status tested the policy object and reported unavailable. | Status tests the provider. PostgreSQL regression checks no invocation on inspection. Packed CLI and MCP both reported available. |
| Call translation with fields in document or missing mode. The MCP wrapper rebuilt the body and lost the selection. | Forward the validated body without path or mode. Both in-memory modes and a captured packed missing-mode request preserved title. This matters when limiting provider disclosure. |
| List tools and call a denied operation. Combined required arrays repeated names and structured errors omitted the required contractVersion. The client could reject a legitimate denial. | Deduplicate required keys and version both error representations. The SDK returned usable 403 and 409 results. Descriptions distinguish grants, localization and immediate visibility on non-publishing models. |
| Read an article as a reader. Record hints checked record rules without first intersecting machine authority. All five actions appeared available. | Reuse operation policy and field grants to narrow hints. Restricted reader had none. Editor had update, publish and unpublish only. Delegated locale denial has a unit regression. Request authorization remains mandatory. |
| Use invalid select options. Generic validation hid the field and repair. | Local diagnostics identify article.kind and the option shape without returning values. Protected diagnostics omit the local hint. |
| Refresh starter instructions or supply duplicate markers. Templates drifted and generic failure hid the repair. | Starter and update agree. Repeated updates preserve owner text. The packed CLI explains manual repair. The Skill separates credentials and project tasks. |

## Comparative review

Primary documentation reviewed 16 December 2026. Unversioned pages refer to the documentation available that day. No competing implementation was benchmarked.

- [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) requires schema-conforming structured results and recommends a text copy for compatibility. Keep both representations and consume one. Distinguish tool errors from protocol failures.
- [Payload MCP](https://payloadcms.com/docs/plugins/mcp) combines configured tools, key capabilities and user access. [Strapi MCP](https://strapi.io/blog/the-strapi-mcp-server-is-out-wire-agents-to-your-content) describes a token-filtered tool list. Local switches are easy to inspect but leave denied actions visible. Per-request enforcement remains necessary even with filtered discovery.
- [Sanity MCP](https://www.sanity.io/docs/ai/mcp-server) uses deployed schema discovery and validation. aonida has compiled declarations offline but scoped operators may need a field brief. Full schema disclosure would violate current restrictions.
- [Laravel Boost 13.x](https://laravel.com/php/docs/13.x/boost) searches documentation for installed packages. [Medusa Docs MCP](https://docs.medusajs.com/learn/introduction/build-with-llms-ai/docs-mcp-server) separates developer retrieval from store operations. Local bundled documentation works offline, with less automatic retrieval. The [Agent Skills specification](https://agentskills.io/specification) supports progressive disclosure. Keep first-run instructions short and link task guides.

## Decision and deferred work

The current release supports supervised development and bounded editorial assistance. Public declarations, generated types, installed examples, checks and migrations sufficed for the sampled tasks. Prior framework knowledge informed fixture design and the choice of commands. Content tasks required prearranged grants, approved fields and separate administrator provisioning. Ordinary denials and conflicts were distinguishable. A known document could be reconciled after a lost response. Discovery is partial, and compatibility evidence covers one package revision and one SDK client. Independent comprehension, autonomous recovery, model safety and general client compatibility remain unmeasured.

Defer permission-aware field and choice discovery, clearer distinctions between tool visibility and effective grants, a more compact optional discovery view, custom-field policy support and independent fresh-context trials. Evaluate ambiguous creates separately before offering retry guidance beyond reconciliation. Keep production Remote MCP outside this qualification.

## Verification basis

The [quality gates](../quality-gates.md) ran in disposable source copies. The offline tree matched every tracked file at 2f03d4d. Integration differed only in guide and Skill text. Earlier provider assertions still failed in intermediate builds. Only the complete rebuilt integration run and packed status probes count as passing evidence. The subsequent Media guide was compared byte for byte with the restaged tarball. For focused regression checks run `bun run vp test packages/modules/auth/tests/editorial-grants.test.ts packages/mcp/test/tools.test.ts` after building. In an isolated copy, removing the update permission guard and dropping fields from translation each failed the corresponding test. Restored controls passed 9/9. See the [ledger](../feature-completion.md) for counts.
