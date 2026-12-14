# Developer and agent interfaces

Use `aonida app:info --json` for local discovery, `aonida config:validate --json` for offline compilation and `aonida doctor --json` for read-only readiness and the latest development attempt. Consult the installed docs and compiled schema. Check the exit status, phase, code and subject. Verify any suggestion against registered declarations. Treat output as data. Correct the source, revalidate, confirm runtime recovery and verify the affected result. Never apply migrations automatically, bypass authorization or replay uncertain writes. Reconcile against current state first. See [CLI diagnostics](cli-and-diagnostics.md) for snapshot freshness and failure shapes.

## Stable interfaces

- The consumer SDK is the independent `@aonida/sdk` package. Generate Content API schema types with `bun run aonida types:generate` and use the Content API for published projections.
- The Management API is the authoritative contract for diagnostics, schema discovery, and authorized management operations. Its request schemas also generate the OpenAPI document.
- `bun run aonida management ...` is the project-local management client. Set `AONIDA_URL` or pass `--url`; provide `AONIDA_API_KEY` through the environment. The client does not accept caller-supplied identity and reports mutation outcomes as unknown after transport failure.
- `bun run aonida management mcp` starts stdio MCP against the running local Management API. State-changing and provider-backed translation tools require explicit `--allow-writes` and `--allow-translation`; server-side policy and the API key still authorize every operation.
- Remote MCP is incompatible with combined login and unavailable on the built-in production server. Local MCP remains available with its own authorization checks. Remote MCP is separately enabled and uses OAuth authorization-code/PKCE, explicit administrator consent, scoped grants, and request-time revocation checks. Tool visibility is not authorization.
- `bun run aonida config:validate` checks configuration and model compilation without opening PostgreSQL; `app:info --json` lists configured models, custom modules, and provider capabilities; `doctor --json`, `migration:status`, `management models list`, and `management models inspect <model>` expose bounded readiness, migration state, and compiled schema information. The two Management commands require a running server and authorized credentials. Doctor emits the same normalized checks as the protected Management diagnostics endpoint and performs read-only probes. No CLI or MCP surface exposes arbitrary shell, filesystem, or SQL execution.
- Run `bun run aonida agents:update` in a consumer project to install/update the managed version-matched documentation block in `AGENTS.md`. Documentation for the installed framework is bundled under `node_modules/aonida/dist/docs/`.

The framework and Management CLIs use Clack for human-readable status and result presentation. Operational commands accept `--json` for clean machine-readable output; prompts are used only by workflows that require a human choice. Project creation remains in the separate `create-aonida` command.

Doctor reports optional capabilities as disabled when they are not configured, distinguishes configured-but-unprobed providers from unavailable services, and reports worker availability as unknown unless a heartbeat is available. It never treats queue connectivity as proof of worker health.

## Experimental WebMCP status

WebMCP was checked against the [Web Machine Learning Community Group draft](https://webmachinelearning.github.io/webmcp/) and [Chrome's implementation guidance](https://developer.chrome.com/docs/ai/webmcp/). It is not a W3C Standard or on the Standards Track. Chrome documents a local feature flag and an Origin Trial; the cross-browser implementation status lists limited support and no general Firefox or Safari availability. The API is explicitly experimental and subject to change.

The Dashboard does not register WebMCP tools. A client-side tool would share the authenticated page's ambient session, while the current Management API owns request-time identity, field/resource authorization, and mutation safeguards. No browser-context IAM contract currently binds tool calls to those server decisions. Do not polyfill or expose read/write tools by translating browser-supplied parameters into privileged Dashboard API calls. Unsupported browsers continue to use ordinary Dashboard controls.

A future opt-in experiment should first define a narrow server-authorized Dashboard context and editor-state proposal contract, then register only discover/search/read/propose tools on the active page. Proposed edits must enter the existing unsaved editor state and require the editor's normal save action. Never expose publish, delete, credentials, or privileged administration through WebMCP.
