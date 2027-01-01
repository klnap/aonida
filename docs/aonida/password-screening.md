# Offline password screening

Setup, invitation enrollment, password change, email recovery and operator recovery enforce the same local checks on new passwords. Use 15–128 UTF-16 code units. The server rejects values containing `aonida` or host labels of at least five characters containing a letter. This comparison uses NFKC normalization and lowercase. Password verification preserves the exact input.

Screening runs offline without configuration. Aonida checks every new password against 5,404 distinct eligible entries from the [PWDB top million](https://github.com/ignis-sec/Pwdb-Public/tree/9b53917431ed5cd57cd6cbec8c3a19cf9a5cd8dd) snapshot dated 2020-07-01. The installed package contains only unordered SHA-256 membership data and the MIT notice in `dist/third-party/pwdb-MIT.txt`. Existing credentials continue to verify. This historical ranking does not establish current breach coverage.

## Operator controls

- Add exclusions with `authentication.blockedPasswordSha256`. An empty array keeps the defaults.
- Supply a replacement with `authentication.passwordBlocklistSha256`. Every bundled entry must be present. A list of the right size with different entries fails validation. Configure additional exclusions separately to keep them across replacements.
- Both settings take arrays of lowercase SHA-256 hex strings over the exact UTF-8 input. Keep deployment-specific values server-side. Membership checks are separate from credential hashing. Review replacement coverage before upgrading and roll out the same revision to every replica.
- Optional `authentication.checkBreachedPasswords: true` enables an outbound breach check. If that check fails, the new password is rejected.

## Baseline maintenance

Aonida maintainers review the ranking quarterly and before each release. Record the source revision, licensing, snapshot date and coverage before updating. The pinned source file is `wordlists/ignis-1M.txt` with SHA-256 `e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8`. Interpret UTF-8 lines without trimming whitespace, exclude undecodable input, enforce 15–128 UTF-16 code units and exclude the product context word. Keep all distinct eligible entries so the offline check covers the first 3,000 even after typical host-specific exclusions. For a new snapshot, verify membership against the source, update the aggregate integrity test and packaged notice, and rerun enrollment and recovery tests. Never log individual values or membership digests.

## Credential upgrade

New passwords use Argon2id v19 with 19 MiB, two passes, one lane, independent 16-byte salts and 32-byte output. The input is Base64 of the exact UTF-16LE code units. Store the complete PHC string. Include the matching `@node-rs/argon2` native binary for the operating system, CPU and libc in the final Bun or Node deployment. Each loaded module admits two jobs and sixteen waiting callers. Budget at least 38 MiB for two active jobs plus runtime overhead. Saturation can make sign-in temporarily unavailable.

The schema keeps existing identities, relationships and credential columns. Stop previous writers and make a protected backup. Existing sessions require a fresh sign-in. Retire outstanding old challenges and request new ones. For old scrypt credentials, arrange [operator resets](cli-and-diagnostics.md#local-account-recovery) or set `authentication.legacyPasswordUntil` to a fixed UTC ISO deadline no more than 30 days ahead. With no deadline, both old formats are disabled. Before the cutoff require users to change their passwords. Sign-in alone does not rewrite a password. Check the remaining count without selecting hashes. Do not roll back to an older verifier after new passwords have been written.

## Deployment evidence

Keep three [ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0_release) decisions separate.

- **6.2.4** requires independently evidenced popularity ranking after filtering for the installation's password rules. Recheck the ranked source against local context words and any additional policy restrictions. If fewer than 3,000 eligible entries remain, extend coverage before making a claim. Record the approved source, rights, ranking date, eligibility rules, distinct eligible count, digest of the protected configuration and rollout revision on every replica. Length alone cannot establish provenance or coverage.
- **6.2.11** covers the documented context words above. Verify the configured public hostname, case and normalization with synthetic values. Exact digest membership does not add substring rules for custom vocabulary.
- **6.2.12** requires breached-password screening. Document a maintained offline set with breach provenance or explicitly enable and qualify the range service. A ranked list alone gives no such assurance. Verify service outage behavior before deployment. Review egress and privacy with the operator.

The installed screening test packs and installs the candidate with Bun. It checks all five paths against a disposable database, including reuse of a valid reset proof after a refused password and preservation of an existing session. It also checks that a same-size synthetic replacement lacking baseline membership fails configuration validation. A passing test alone cannot establish ranking or qualify a deployment. Missing source evidence, an unranked set or fewer than 3,000 eligible entries leaves V6.2.4 unmet.

Run the installed CLI's `config:validate --json` with the intended configuration before rollout. A missing option or empty array adds no exclusions. Null, scalar and malformed entries are invalid. Validate a synthetic excluded value and a distinct permitted control in an isolated installation at setup, invitation, password change, email reset where enabled and operator recovery. Keep production combined login and its separate recovery proof intact. Confirm denial preserves the previous credential and account state. Do not retain passwords, membership digests, tokens or email contents in results.

### Example usage during an upgrade

Apply the normal reviewed migration history. This transition adds no schema migration. Keep existing ownership, audit, invitation, role, team and API key records. Count historical credentials privately before the deadline and arrange recovery for any remaining accounts.

```sql
SELECT count(*) FROM auth.account
WHERE "providerId" = 'credential'
  AND password ~ '^(exact-v1:)?[0-9a-f]{32}:[0-9a-f]{128}$';
```

Remove the temporary deadline after the transition. Aonida uses the runtime scrypt implementation only during that window. Online screening uses a padded range request with a five-second timeout and a 256 KiB response limit. A failed or malformed response prevents enrollment or replacement.
