# Offline password screening

Setup, invitation enrollment, password change, email recovery and operator recovery enforce the same local checks on new passwords. Use 15–128 UTF-16 code units. The server rejects values containing `aonida` or host labels of at least five characters containing a letter. This comparison uses NFKC normalization and lowercase. Password verification preserves the exact input.

To exclude additional values, set `authentication.blockedPasswordSha256` to an array of lowercase SHA-256 hex strings computed over the exact UTF-8 values. Keep the list server-side. The digests are membership checks, separate from credential hashing. No list or external service is required. Optional `authentication.checkBreachedPasswords: true` enables an outbound breach check. If that check fails, the new password is rejected.

No ranked password data ships with the framework. Previously screened values can now pass unless another check rejects them. Existing hashes are unchanged. [OWASP ASVS 5.0.0 V6.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv) remains unmet by default. A deployment claiming that control must independently demonstrate screening against at least the 3,000 most common passwords eligible under its policy. A breach lookup alone does not establish that ranking.
