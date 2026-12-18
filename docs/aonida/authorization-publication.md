# Authorization and publication

`app.api.execute(operation, input, { actor })` requires an Actor issued and validated by the application authentication boundary. Do not construct actors or pass caller-provided identity, permissions, role claims, or Super Admin claims. Current account, credential, revocation, and permissions state is checked during execution. Every operation declares an input parser and access rule.

Native IAM and the owning module authorize document and administrative operations. App instance carries the verified identity into operation and transaction scopes. API keys retain their own grants and do not inherit their issuer's permissions. Internal system execution is available only through trusted framework boundaries; an audit reason is not authority.

Publishing is enabled per model with `lifecycle: { drafts: true, revisions: true }`. Writes use the existing lifecycle, version checks, and transaction behavior. Public Content API reads return the published representation by default and honor configured model and field grants. Draft access requires an explicitly authorized server-side grant.

## Revision history

Use `findRevisions` with the document ID and the selected locale. Omit the locale for a non-localized model. Use `findRevision` to read a revision by ID. A localized snapshot contains shared values and values for that locale in one object. Ordered relationships contain identifiers. Resolving those identifiers today does not recover the historical contents of the targets.

Restoring a localized revision selects its localized fields by default. Request `includeShared: true` explicitly to restore shared fields as well. Publishing those changes affects every language. Pass the current `expectedVersion` and review any conflict before retrying. Restoration creates a working change and leaves the historical snapshot intact. Publication is a separate authorized operation.
