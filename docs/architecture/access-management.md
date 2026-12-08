# Native Access Management

This document records the current native implementation against the latest local Access Suite source at `/home/klnap/code/packages/payload-access-suite`. That checkout has no Git metadata, so its exact revision is unavailable. The matrix describes observed implementation and known gaps; it is not a completeness claim.

## Access Suite parity matrix

| Access Suite module | Native aonida implementation | Status and remaining gap |
| --- | --- | --- |
| `bootstrap` | Protected first Owner setup, existing-project administrator setup, persisted Owner identity and Owner-only management gate. | Implemented. Existing Owner identity and the project are preserved by setup behavior. |
| `auth` | Better Auth email/password sign-in, optional email OTP sign-in, password recovery, authenticated password change, sign-out and disabled general sign-up. Invitation acceptance is the only non-Owner account-establishment route. | Core flows implemented. OTP depends on a delivering Email adapter. Ordinary users remain denied at the Dashboard gate pending complete server authorization. |
| `invitations` | Digest-only random bearer token, pending/accepted/expired/revoked lifecycle, role assignment, bounded listing, superseding resend, revocation, same-origin acceptance, email delivery and post-acceptance sign-in. Invitation account creation uses Better Auth server-side while public sign-up remains disabled. | Core lifecycle implemented and PostgreSQL-tested. Browser acceptance and transport have type/build evidence; actual browser plus Mailpit acceptance is still required. |
| `users` | Bounded search, status and role filters, pagination, role assignment, first/last-name edits, status changes, effective permission presentation and Owner protections. Active-user lookup exposes only id/name/email and rechecks eligibility. | Partial. Native developer-defined user fields are not yet bound to the Field Engine. User deletion and the full reference account insights are not implemented. |
| `rbac` | Runtime permission registry combines core, model, nested-field and module contributions. Role CRUD, assignment, role-union resolution, grouped searchable permission matrix, group indeterminate state and effective-permission display. | Partial and security-gated. Role permissions are resolved server-side, but ordinary human roles are not yet enforced across document and module operation boundaries. Only the protected Owner may enter the Dashboard. |
| `sessions` | Account session listing/revocation and sign-out-other-sessions use Better Auth. Administrative session listing returns bounded metadata without bearer tokens; individual administrative revocation resolves the session row server-side. Deactivation and reactivation revoke sessions. | Implemented at API/UI level; integrated authenticated browser verification remains outstanding. |
| `api-tokens` | Existing Better Auth API-key credentials are scoped machine principals with one-time secret presentation, expiry, status, last-use metadata, revocation, model/locale scopes and explicit operation rules. | Core implemented. They remain machine identities and do not inherit issuer permissions. Dedicated parity review against every Access Suite API-token action remains outstanding. |
| `account` | Profile identity display, password security, personal sessions, personal machine credentials, connected applications and personal Dashboard layouts. | Partial. Native editable profile fields and all personal preference parity are not complete. Notification preferences remain coordinated with Notifications. |
| Email adapters/templates | Native provider-independent service, server-only React Email rendering, HTML/text output, shared branded/localized templates, typed consumer overrides, safe non-delivering Console Adapter and optional SMTP adapter. | Implemented and committed before this continuation. Invitation, OTP and recovery delivery still require integrated Mailpit/browser acceptance in this worktree. |

## Authorization boundaries

- The permission registry describes available capabilities; it does not itself enforce access.
- Human Dashboard requests remain Owner-only. This is intentionally retained until ordinary-user authorization is complete and verified.
- Machine and delegated principals use the explicit Management operation table, scoped grants, and deny-by-default handling for unclassified operations.
- Public Content API grants remain a separate model from human IAM and machine credentials.
- Generic role permissions are not yet authoritative for human CMS requests. In particular, model/document visibility, field and nested-field projection, locale/shared-value restrictions, relationship expansion, publication/revision/trash/media operations, and independent module operations must be enforced before ordinary roles are admitted.
- No role permission may be projected as caller-supplied identity metadata. Effective roles and permissions must be loaded from current server state so revocation affects active sessions.

## Verification record

The access-control persistence suite runs against a uniquely named disposable PostgreSQL database in the labelled local Playground container. It covers role composition, Owner protection, invitation resend/revoke/acceptance, Better Auth invite-only account establishment, disabled public sign-up, session listing without token exposure, individual and bulk revocation, and role retention while pending invitations reference it. Package builds and the broader PostgreSQL suite are recorded in the implementation handoff; real Mailpit and browser evidence must be added after the remaining integration work.
