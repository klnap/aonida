# Stage 10 · Security and authorization assurance

Subsequent evidence and remaining gates are tracked in the [Stage 15.1 register](outstanding-qualification.md). This report retains the original assessment.

2026-12-16 · Private framework qualification on [Stage 09](https://github.com/klnap/tbd-cms/commit/3963b7ce1dc1be4e3dddec763ce4adfc1d9322db). No production target, external identity provider or live delivery service was tested. The implementation agent performed source and evidence review. This provides no independent human approval, certification or release authorization.

## Scope and evidence continuity

The [freeze ledger](../feature-completion.md#final-freeze-reconciliation--2026-12-14) records the historical assessment. All 253 Level 1 and 2 identifiers, levels and descriptions match [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/5cf9b032440be53ce345ab3c130fda46ba1ce7a2) at tag `v5.0.0_release`. The final columns recorded 40 verified, 111 partial, 27 unverified, 35 external, 39 inapplicable and one failed requirement. This checks mapping integrity only. No blanket renewal of those results.

[Stage 06](unified-execution.md) describes the execution boundaries. Stage 07 experiments do not establish production authorization. [Stage 08](native-workflows.md) introduced durable grants and [Stage 09](workflow-qualification.md) qualified settlement and recovery. Their implementation, migrations and worker code are unchanged in this stage. Retain the Stage 09 upgrade, 14 migration cases and installed worker evidence within their original scope. Reassess grant enforcement because the historical freeze predates these paths.

## Selected ASVS 5.0.0 requirements

Each result applies only to the named framework behavior. Consumer-specific rules and combinations outside the fixtures remain unverified. Session tests use server-side PostgreSQL clock fixtures consistent with WSTG v4.2 SESS-07.

| Requirement | Applicability and source | Evidence and limits | Status |
| --- | --- | --- | --- |
| v5.0.0-6.2.4 | Native password enrollment and changes, [password policy](../aonida/password-screening.md) | No ranked policy-matching top 3,000 list ships. Configured exclusions and optional breach checks cannot establish this property. | FAIL |
| v5.0.0-7.3.1 | Human sessions, auth/authentication.ts | authentication-email.integration exercises inactivity, cross-site and passive reads, accepted activity and rejection after 60 minutes idle. | PASS |
| v5.0.0-7.3.2 | Same session path | Password rotation preserves the original 24-hour limit. Concurrent expired requests fail and fresh login resets the clock. | PASS |
| v5.0.0-8.1.1 | Native functions and resources | [Access boundaries](access-management.md) and [workflow authority](../aonida/workflows.md) document grant sources, scope and revocation. | PASS |
| v5.0.0-8.1.2 | Native document and key fields | [Access boundaries](access-management.md) describe field projection, write requirements, dependent reads and legacy keys. | PASS |
| v5.0.0-8.2.1 | Operation dispatch, application/instance.ts and auth/authorization.ts | Actor, additional grant, protected action, job, event and workflow cases below. | PASS |
| v5.0.0-8.2.2 | Record and artifact access, auth/management-policy.ts | Related-record projections, private transfer ownership and current permission checks across runtimes. | PASS |
| v5.0.0-8.2.3 | Scoped fields, auth/authorization.ts and auth/management-policy.ts | Missing read or write grants, computed sources and translation selections. | PASS |
| v5.0.0-8.3.1 | Admin and Local API, api/admin-api.ts and application/instance.ts | Forged actor rejection and server-side revocation with a live session. | PASS |
| v5.0.0-8.4.1 | Single installation | No shared tenant isolation contract. Consumers adding tenancy must qualify their own isolation. | N/A |

Source paths above are relative to `packages/modules` or `packages/aonida/src`. These samples do not establish full application coverage of V8.

## Trust boundaries and runtime evidence

- **Session and account administration.** The auth email suite covers password screening, combined sign-in, delivery failure, console redaction, host cookies, recovery and session rotation. The access-control suite covers invitations, protected administration, concurrent team membership and role grants, assignment provenance and concurrent key rotation. Synthetic delivery cannot qualify a mailbox or operator proofing service.
- **Dashboard, Local and Management APIs.** The Admin API resolves a session before projecting capabilities. Management checks the route and resource. The application-lifecycle test admits an invited reader, rejects a forged administrator, removes the role and verifies that the queued Job and subsequent Event cannot produce the prior authorized effect. Consumers must implement current resource checks in custom handlers.
- **Content and files.** content-api and secret-key-fields cover anonymous defaults, invalid key refusal and nested query projection. content-query checks visibility before pagination. content-http bounds URL and request bytes. public-media validates IDs, metadata and ranges and restricts inline types by inspection. Transfer tests cover private artifacts and current authority. Provider ACLs, malware screening and arbitrary file formats remain outside this evidence.
- **Operations and Workflows.** workflows/execution.ts intersects current roles and permissions with the original user grant, removes administrator bypass and checks again under lock before settlement. native-workflows and workflow-qualification cover revocation races, scoped system starts, expiry, deferred human denial and atomic local effects, Outbox and checkpoints. journal.ts requires lossless JSON with a default 65,536-byte encoding limit. Consumers own input and output schemas, safe receipts, idempotency and reconciliation of external effects.
- **MCP.** Local stdio uses a fixed Management target with separate write and translation switches. Remote MCP is development-only. auth/authentication.ts checks token scope, consent, enabled client, live grant, installation policy and active administrator. api/remote-mcp.ts registers the in-process request. Policy tests exercise audience configuration and synthetic delegated actors. Live incorrect-audience, malformed-token and cross-credential rejection remain **NOT RUN** here. Retain the freeze's limited OAuth evidence, including access surviving refresh-family invalidation until application removal.

### Reproduction

Use the [quality gates](../quality-gates.md) and a disposable loopback PostgreSQL cluster selected by `AONIDA_TEST_POSTGRES_ADMIN_URL`. Build before loading package exports. Run `node_modules/.bin/vp test --maxWorkers=1 --testTimeout=30000` with these paths from the repository root.

- `packages/modules/auth/authentication-email.integration.test.ts`
- `packages/aonida/postgres-test/{access-control,application-lifecycle,content-query,native-workflows,raw-storage,transfer-artifacts,workflow-qualification}.test.ts` (shell brace expansion)
- `tests/integration`

The first five-file selection passed 43 tests. The eight-file extension passed 16 with one shared user-reference case, giving 58 distinct cases. An early extension attempt during rebuilding failed to import the auth package. The completed build resolved it. No Mailpit or browser run is counted.

The 21 authorization unit cases include omitted primary, additional and per-field grants. In an isolated copy StrykerJS used the Vite+ command runner on `packages/modules/auth/authorization.ts:106-125`. Initially 52 of 66 mutations were detected. A synthetic permission literally named `human` distinguished the reserved rule from ordinary membership and detected four more. All ten survivors replace denial messages with empty strings. The assertions cover decisions and leave diagnostic wording unqualified. No timeouts or errors.

## Supply chain and outstanding obligations

The workspace override pins minimatch 11.0.10 for localization tooling. Frozen installation and Bun audits reported no advisories across 846 packages and 608 production packages. This result is time-specific. The read-only Actions workflow pins actions by commit and checks the Gitleaks archive digest. Its redacted range scan does not establish a clean history or validate deployed secrets.

The initial npm dry run included `dist/implementation/cli/arguments.test.js` and its declaration because the CLI emitted all source files. The test imports the development runner. No credential disclosure was observed. Both files triggered the updated export gate before exclusion. The CLI build now excludes tests, and the gate checks all three pack inventories.

The local inventory covered 699 installed package entries. The exif-parser 0.1.12 manifest lacked a license value but its LICENSE states MIT. Retain Apache-2.0 first-party licenses and third-party notices. Before distribution, reconcile actual shipped and optional platform components, including libvips (LGPL), lightningcss and mediabunny (MPL) and caniuse-lite attribution. This inventory does not establish SCVS 1.0 compliance or legal clearance.

**Release remains postponed.** Keep ranked screening explicitly unmet. Do not restore the removed dataset without rights and an approved policy. Rebuild and fingerprint the release archives, verify clean installed consumers, production dependency graphs, notices and secret scans on that candidate, and obtain the outstanding independent security review and owner release decision. Consumers own custom permissions, public projections and provider choices. Each deployment must satisfy the [production admission checklist](../../SECURITY.md#release-and-deployment-boundaries), including ingress, secret rotation, email independence, recovery proof, revocation and replica behavior. No deployment has been qualified here.
