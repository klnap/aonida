# Security

This document records the security boundaries implemented by aonida 0.1.0. It is not a production-readiness claim or a substitute for deployment-specific review.

## Identity and authorization

- Better Auth is the authentication implementation for the native Auth module. PostgreSQL sessions, credential records, revocation, invitation state, user status, and administrator grants are authoritative.
- The initial Super Admin is created only through the protected setup flow using the operator-provisioned setup token. General public signup remains disabled.
- Application APIs accept Actors established by authentication or framework-owned system execution. Caller-supplied identity, permission arrays, role names, audit fields, or missing identity never imply administrator authority.
- Management operations declare access rules and are checked at execution time. Machine keys and delegated OAuth clients retain explicit, scoped grants. Revocation and current grants are rechecked at the server boundary.
- The public Content API exposes only its published projection and configured credential grants. The Dashboard uses the authenticated Admin API. Internal application operations are not automatically exposed as HTTP routes, CLI commands, or MCP tools.

## Persistence and execution

- PostgreSQL constraints and transactions remain authoritative for data integrity. Application migrations are explicit, reviewed, and forward-only; startup does not apply schema changes.
- Kysely SQL is parameterized. Database and migration credentials belong to the deployment, not browser code.
- Transactional Outbox records are written with the owning domain transaction. Delivery is at-least-once; webhook receivers and event consumers must be idempotent.
- Job handlers may execute more than once after an uncertain worker interruption. Do not treat job payloads as a secret store. Use idempotency keys for external effects and honor cancellation signals.
- Local stdio MCP uses the authorized Management API boundary. Remote MCP is opt-in and uses Better Auth OAuth grants. Tool discovery does not grant authorization.

## Provider and media boundaries

- Keep credentials in server-only configuration and environment variables. Never include secret values in logs, diagnostics, Dashboard bootstrap data, SDK bundles, or job payloads.
- External translation requires explicit permission and configuration. Translation results are suggestions; they do not save or publish content automatically.
- Asset delivery resolves application asset identity and authorization before storage access. Sanity asset URLs are publicly readable; do not use that delivery mode for confidential media.
- Upload tickets are short-lived and scoped. Storage provider keys and media processing configuration are server-owned. Browser processing is the default; server processing is an explicit opt-in.
- Development Local Storage is not durable production storage unless deployment explicitly configures and verifies a durable filesystem.

## Reporting a vulnerability

Do not publish secrets, exploit details, or vulnerable production data in a public issue. Contact the project maintainers privately with a concise reproduction, affected version, and impact. The repository currently has no published security response SLA; do not assume a particular response window.
