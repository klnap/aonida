# Offline password screening

Setup, invitation enrollment, password change, email recovery and operator recovery enforce the same local checks on new passwords. Use 15–128 UTF-16 code units. The server rejects values containing `aonida` or host labels of at least five characters containing a letter. This comparison uses NFKC normalization and lowercase. Password verification preserves the exact input.

To exclude additional values, set `authentication.blockedPasswordSha256` to an array of lowercase SHA-256 hex strings computed over the exact UTF-8 values. Keep the list server-side. The digests are membership checks, separate from credential hashing. No list or external service is required. Optional `authentication.checkBreachedPasswords: true` enables an outbound breach check. If that check fails, the new password is rejected.

No ranked password data ships with the framework. Previously screened values can now pass unless another check rejects them. Existing hashes are unchanged. [OWASP ASVS 5.0.0 V6.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv) remains unmet by default. A deployment claiming that control must independently demonstrate screening against at least the 3,000 most common passwords eligible under its policy. A breach lookup alone does not establish that ranking.

## Credential upgrade

New passwords use Argon2id v19 with 19 MiB, two passes, one lane, independent 16-byte salts and 32-byte output. The input is Base64 of the exact UTF-16LE code units. Store the complete PHC string. Include the matching `@node-rs/argon2` native binary for the operating system, CPU and libc in the final Bun or Node deployment. Each loaded module admits two jobs and sixteen waiting callers. Budget at least 38 MiB for two active jobs plus runtime overhead. Saturation can make sign-in temporarily unavailable.

The schema keeps existing identities, relationships and credential columns. Stop previous writers and make a protected backup. Existing sessions require a fresh sign-in. Retire outstanding old challenges and request new ones. For old scrypt credentials, arrange [operator resets](cli-and-diagnostics.md#local-account-recovery) or set `authentication.legacyPasswordUntil` to a fixed UTC ISO deadline no more than 30 days ahead. With no deadline, both old formats are disabled. Before the cutoff require users to change their passwords. Sign-in alone does not rewrite a password. Check the remaining count without selecting hashes. Do not roll back to an older verifier after new passwords have been written.

## Deployment evidence

Keep three [ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0_release) decisions separate.

- **6.2.4** requires independently evidenced popularity ranking after filtering for the installation's password rules. An operator can supply the resulting digest set through the existing option. Record the approved source, rights, ranking date, eligibility rules, distinct eligible count, digest of the protected configuration and rollout revision on every replica. Length alone cannot establish provenance or coverage.
- **6.2.11** covers the documented context words above. Verify the configured public hostname, case and normalization with synthetic values. Exact digest membership does not add substring rules for custom vocabulary.
- **6.2.12** requires breached-password screening. Document a maintained offline set with breach provenance or explicitly enable and qualify the range service. A ranked list alone gives no such assurance. Verify service outage behavior before deployment. Review egress and privacy with the operator.

Run the installed CLI's `config:validate --json` with the intended configuration before rollout. A missing option or empty array adds no exclusions. Null, scalar and malformed entries are invalid. Validate a synthetic excluded value and a distinct permitted control in an isolated installation at setup, invitation, password change, email reset where enabled and operator recovery. Keep production combined login and its separate recovery proof intact. Confirm denial preserves the previous credential and account state. Do not retain passwords, membership digests, tokens or email contents in results.

### Example usage during an upgrade

Apply the normal reviewed migration history. This transition adds no schema migration. Keep existing ownership, audit, invitation, role, team and API key records. Count historical credentials privately before the deadline and arrange recovery for any remaining accounts.

```sql
SELECT count(*) FROM auth.account
WHERE "providerId" = 'credential'
  AND password ~ '^(exact-v1:)?[0-9a-f]{32}:[0-9a-f]{128}$';
```

Remove the temporary deadline after the transition. Aonida uses the runtime scrypt implementation only during that window. Online screening uses a padded range request with a five-second timeout and a 256 KiB response limit. A failed or malformed response prevents enrollment or replacement.
