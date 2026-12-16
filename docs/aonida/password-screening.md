# Offline password screening

Setup, invitation enrollment, password change, email recovery and operator recovery enforce the same local checks on new passwords. Use 15–128 UTF-16 code units. The server rejects values containing `aonida` or host labels of at least five characters containing a letter. This comparison uses NFKC normalization and lowercase. Password verification preserves the exact input.

To exclude additional values, set `authentication.blockedPasswordSha256` to an array of lowercase SHA-256 hex strings computed over the exact UTF-8 values. Keep the list server-side. The digests are membership checks, separate from credential hashing. No list or external service is required. Optional `authentication.checkBreachedPasswords: true` enables an outbound breach check. If that check fails, the new password is rejected.

No ranked password data ships with the framework. Previously screened values can now pass unless another check rejects them. Existing hashes are unchanged. [OWASP ASVS 5.0.0 V6.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv) remains unmet by default. A deployment claiming that control must independently demonstrate screening against at least the 3,000 most common passwords eligible under its policy. A breach lookup alone does not establish that ranking.

## Deployment evidence

Keep three [ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0_release) decisions separate.

- **6.2.4** requires independently evidenced popularity ranking after filtering for the installation's password rules. An operator can supply the resulting digest set through the existing option. Record the approved source, rights, ranking date, eligibility rules, distinct eligible count, digest of the protected configuration and rollout revision on every replica. Length alone cannot establish provenance or coverage.
- **6.2.11** covers the documented context words above. Verify the configured public hostname, case and normalization with synthetic values. Exact digest membership does not add substring rules for custom vocabulary.
- **6.2.12** requires breached-password screening. Document a maintained offline set with breach provenance or explicitly enable and qualify the range service. A ranked list alone gives no such assurance. Verify service outage behavior before deployment. Review egress and privacy with the operator.

Run the installed CLI's `config:validate --json` with the intended configuration before rollout. A missing option or empty array adds no exclusions. Null, scalar and malformed entries are invalid. Validate a synthetic excluded value and a distinct permitted control in an isolated installation at setup, invitation, password change, email reset where enabled and operator recovery. Keep production combined login and its separate recovery proof intact. Confirm denial preserves the previous credential and account state. Do not retain passwords, membership digests, tokens or email contents in results.
