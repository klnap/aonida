# Security

This document records the security boundaries implemented by aonida 0.1.0. It is not a production-readiness claim or a substitute for deployment-specific review.

## Identity and authorization

- Better Auth is the authentication implementation for the native Auth module. PostgreSQL sessions, credential records, revocation, invitation state, user status, and administrator grants are authoritative.
- The initial Super Admin is created only through the protected setup flow using the operator-provisioned setup token. General public signup remains disabled.
- Application APIs accept Actors established by authentication or framework-owned system execution. Caller-supplied identity, permission arrays, role names, audit fields, or missing identity never imply administrator authority.
- Management operations declare access rules and are checked at execution time. Machine keys and delegated OAuth clients retain explicit, scoped grants. Revocation and current grants are rechecked at the server boundary.
- The public Content API exposes only its published projection and configured credential grants. The Dashboard uses the authenticated Admin API. Internal application operations are not automatically exposed as HTTP routes, CLI commands, or MCP tools.

## Authenticated human sessions

The server ends a browser session at the earlier of **60 minutes without accepted activity** and **24 hours from full authentication**. The idle limit reduces exposure on unattended devices. The absolute deadline forces fresh proof even during continuous use. Better Auth verifies the signed cookie against its PostgreSQL session row. Cookie lifetime, client clocks and timers never grant access. Password-change rotation carries forward the original authentication time. An expired session requires a fresh sign-in, including the mailbox code in production.

The Dashboard reports trusted pointer presses, keystrokes, input and wheel events in a visible document at most once per ten seconds. The existing same-origin session read carries an explicit activity header. The server uses receipt time and accepts no client timestamp. Ordinary reads, automatic refresh, presence, polling and background tasks do not renew access. A user gesture is a client signal, not proof of human presence against a client controlling the session. The last accepted interaction may precede the final keystroke. A disconnected browser cannot renew offline.

The Dashboard checks for expiration passively every minute while mounted. Suspended tabs may learn of expiry later. Existing authorized local draft recovery remains limited to eligible documents and the same identity and browser. It is not a backup. Reauthenticate and reconcile server state before repeating an uncertain operation.

Before rollout stop older writers and follow the session and grant cutover below. Pre-policy browser sessions are retired when presented and cannot be renewed. Expect existing users to sign in again. Concurrent sessions have independent deadlines. This policy adds no concurrency limit. Machine credentials and OAuth grants retain their separate expiry and revocation rules.

## Persistence and execution

- PostgreSQL constraints and transactions remain authoritative for structural data integrity. Strong logical references are enforced by authorized Content operations inside the same transaction, coordinated by transaction-scoped PostgreSQL locks, and recorded in the Content-owned reverse-reference projection. Direct SQL writes that alter managed documents or the projection bypass those guarantees and are unsupported. Drain older application writers before applying migrations that remove legacy reference constraints. Application migrations are explicit and reviewed; startup does not apply schema changes. Destructive or owner-retirement changes require an explicit reviewed migration.
- Kysely SQL is parameterized. Database and migration credentials belong to the deployment, not browser code.
- Transactional Outbox records are written with the owning domain transaction. Delivery is at-least-once; webhook receivers and event consumers must be idempotent.
- Job handlers may execute more than once after an uncertain worker interruption. Do not treat job payloads as a secret store. Use idempotency keys for external effects and honor cancellation signals.
- Local stdio MCP uses the authorized Management API boundary. Remote MCP uses Better Auth OAuth grants and is unavailable with mandatory production combined login. Tool discovery does not grant authorization.

## Provider and media boundaries

- Keep credentials in server-only configuration and environment variables. Never include secret values in logs, diagnostics, Dashboard bootstrap data, SDK bundles, or job payloads.
- External translation requires explicit permission and configuration. Translation results are suggestions; they do not save or publish content automatically.
- Asset delivery resolves application asset identity and authorization before storage access. Sanity asset URLs are publicly readable; do not use that delivery mode for confidential media.
- Upload tickets are short-lived and scoped. Storage provider keys and media processing configuration are server-owned. Browser processing is the default; server processing is an explicit opt-in.
- Development Local Storage is not durable production storage unless deployment explicitly configures and verifies a durable filesystem.

## Reporting a vulnerability

Do not publish secrets, exploit details, or vulnerable production data in a public issue. Contact the project maintainers privately with a concise reproduction, affected version, and impact. The repository currently has no published security response SLA; do not assume a particular response window.

## Authentication rollout and password policy

Production uses a Secure, HttpOnly, SameSite=Lax session cookie named `__Host-tbd.session_token` with Path=/ and no Domain. Deploy the server and Dashboard together over HTTPS. Users with the previous cookie must sign in again. Existing database sessions remain listable until revoked or expired. Development over HTTP uses the unprefixed cookie. Self-service session revocation requires the current password with each request. Signing out of the current browser is still available without that confirmation.

Use 15–128 characters. Setup, invitation enrollment, password changes, recovery and operator resets reject the word `aonida` and hostname labels containing a letter and at least five characters. This substring check ignores case and compatibility variants. Verification of new credentials preserves the exact input through a versioned encoding before Better Auth scrypt. Unmarked hashes are disabled by default. Before upgrading an existing deployment, verify recovery delivery or operator assistance. For a planned transition set `authentication.legacyPasswordUntil` to a fixed UTC ISO timestamp at most 30 days ahead. During that window only, the old NFKC verifier remains available. Require a user-chosen password change or supported reset. The deadline is evaluated on each verification, including after restarts. Never compute a moving deadline at startup. Verify remaining credential counts before cutoff. A missed deadline requires recovery. Session expiry is separate, so revoke remaining legacy sessions during cutover. Older servers cannot verify the new format, so avoid mixed-version writers and retain a compatible verifier on rollback.

No ranked password list is bundled. The framework alone does not meet OWASP ASVS 5.0.0 V6.2.4. Context checks and optional exclusions do not demonstrate coverage of the 3,000 most common policy-eligible passwords. See [password screening](docs/aonida/password-screening.md) for deployment options and limits.

**Production login requirement.** The built-in production HTTP server refuses single-factor configuration before opening a listener. The unmodified starter is for development. Configure `authentication.requireEmailCode: true`, a delivering `providers.email` adapter and a server-only `authentication.authorizePasswordRecovery` callback that consumes fresh independent approval for the specific account. Combined mode excludes passwordless email OTP, email-only recovery and Remote MCP. Do not expose the development server as a fallback.

Set `NODE_ENV=production` on all production processes including maintenance commands. Run `bun run aonida config:validate --json` with that environment before cutover. Verify delivery, independent mailbox protection, trusted ingress, enrollment and recovery proofing. Stop old writers and revoke old sessions and grants before admitting users. Configuration validation cannot verify those operational controls.

In development, email OTP is optional single-factor access. First successful verification of a previously unverified address can remove the prior credential and sessions under Better Auth's account protection. Use password recovery to establish a password before password-confirmed operations. Provision a working recovery channel before enabling OTP. OTP alone does not establish MFA. No assurance exception has been approved.

For combined authentication use `authentication.requireEmailCode: true` with a delivering mail provider and a server-only `authentication.authorizePasswordRecovery` callback. Existing combined installations must configure the callback before upgrading. Do not combine this setting with passwordless OTP, email-only recovery or Remote MCP. Better Auth verifies the password and consumes an eight-digit mailbox verification code before session creation. The address belongs to the account, with no alternate factor enrollment via the browser. The Dashboard submits the code in the x-aonida-login-code header. Redact that header and authentication bodies. Codes expire in five minutes. Keep the mailbox independently protected. This combination is not phishing-resistant or suitable where email is prohibited. It is not a TOTP or hardware factor.

Both mailbox flows require the same browser cookie jar from code request to sign-in. Better Auth stores a hash covering a random 128-bit browser challenge and the eight digits. The challenge cookie is HttpOnly, SameSite=Lax, host-only and Secure in production. A new request replaces the browser challenge, including across tabs. Request a fresh code after an upgrade or a browser change. Drain older authentication servers before rollout. Existing session keys do not change in this upgrade. Redact cookies and never log verification messages or codes. Database-backed limits include three guesses per code, five password sign-ins per minute per client address and three OTP sends per minute. Set `authentication.trustedProxyHeader` only behind an ingress that strips untrusted values and supplies the client address. Otherwise rely on the socket address. Apply adaptive throttling and alert on distributed failures at ingress. Never permanently lock an account based on unauthenticated failures. The attempt cap expires with the code and a fresh request replaces it. Limit abusive resends upstream to prevent repeated invalidation. Users behind shared addresses can experience temporary throttling.

Operator recovery calls `authorizePasswordRecovery({ userId, email })` with the stored account before any session or credential mutation. The server callback must atomically consume a fresh, single-use, independently approved recovery decision scoped to that user, address, installation and action. Return a Promise resolving to true only after proof at the original enrollment assurance. Deny missing, expired, mismatched and previously consumed decisions. Keep evidence, operator identity and audit records in the trusted proofing system. Never authorize from a CLI flag, email possession alone or a constant. Failure leaves the existing login intact before mutation. After approval, an interruption requires new approval and retry with traffic paused. See [operator recovery](docs/aonida/cli-and-diagnostics.md#local-account-recovery).

The deployment owns the quality of identity proof at initial enrollment and recovery, including separate mailbox restoration. Verify that mailbox access does not depend on the CMS password. Email cannot meet a policy requiring phishing resistance or NIST AAL2. A single password or passwordless mailbox sign-in remains available in ordinary mode and does not satisfy a mandatory combined-login policy. Protect setup and invitations separately. Rotate the server secret and revoke outstanding sessions and delegated grants when switching policies, including rollback. Reissue authorized machine integrations separately. Configuration is deployment-wide, with no user-controlled downgrade.

For optional online breach checks set `authentication.checkBreachedPasswords: true`. Better Auth uses the [Pwned Passwords range API](https://haveibeenpwned.com/API/v3#PwnedPasswords) with padding and only the first five hexadecimal characters of the SHA-1 digest. Screening errors prevent credential creation or replacement. This adds an outbound request and availability dependency. The service sees the prefix, timing and server IP. It does not supply a length-filtered frequency ranking. Local exclusions still apply. No external lookup occurs by default.

Recovery mail uses a URL fragment. The Dashboard removes it from history and submits the credential in the POST body. Preserve fragments in delivery adapters and disable link tracking. Older query links remain readable for their original lifetime of up to one hour. Their first request can still reach proxy logs. Suppress query logging before rollout. The reset API rejects query parameters.

### Release and deployment boundaries

**Framework authentication assurance (B2).** The owner evaluates distribution against enforced native controls, documented deployment obligations and applicable qualification evidence. The absence of a representative live site does not by itself block framework distribution. This policy does not excuse implementation defects, qualify any site or establish ASVS compliance. The 0.1.0 release is postponed.

**Production admission.** Each self-hosted deployment must pass every check below. Record the deployment and build identities, reviewer, date, configuration and redacted results. Never retain credentials, codes, cookies or recovery links as evidence.

- Run production configuration validation and `bun run aonida doctor --json`. Verify readiness and confirm a controlled copy refuses startup without combined authentication.
- Demonstrate real delivery and independent mailbox access, recovery and reassignment controls. A CMS password alone must not grant or recover mailbox access.
- Verify HTTPS, trusted origins and Host preservation. Block direct listener access. Strip untrusted forwarding headers at ingress, replace them authoritatively and verify rate limits and recovery windows across replicas.
- Proof the initial administrator, retire the setup token and verify expired or revoked invitations cannot enroll accounts. Confirm no session before both checks, same-browser code completion and rejection of expired or reused codes.
- Require enrollment-equivalent recovery proof and a fresh account-bound approval. Test denial for absent, wrong-account, stale and repeated approvals, including concurrent use. Verify prior sessions terminate and full sign-in is required again.
- Inventory alternate paths and service credentials. Confirm there is no weaker sign-in route, exposed development service or machine access to human-only approvals.
- Stop old writers and listeners, reconcile retained keys, retire superseded sessions, credentials and grants, and verify rejection across every replica. Check clock synchronization, idle expiry, absolute expiry and successful fresh sign-in.
- Verify context exclusions and any configured password exclusions across all five password-setting paths. Assess ranked coverage and breach screening separately.

Authorized Local MCP remains supported. Machine credentials and delegated grants have separate lifetimes and authorization checks. Remote MCP remains development-only. A consented offline grant can survive browser expiry. Refresh requires the original authentication time within the configured refresh lifetime (14 days by default), even after rotation. Missing or expired anchors require new authorization. Access tokens have separate expiry and live grant checks. Retire old applications before policy changes. Existing grants carry no proof of combined authentication and the provider does not require fresh combined login for every authorization.
