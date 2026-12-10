# Authorization and publication

`app.execute(operation, input, { principal })` requires a principal issued and validated by the application authentication boundary. Do not construct principals or pass caller-provided identity, permissions, role claims, or Super Admin claims. Current account, credential, revocation, and permissions state is checked during execution.

Native IAM and the owning module authorize document and administrative operations. Managed Application carries the verified identity into operation and transaction scopes. API keys retain their own grants and do not inherit their issuer's permissions. Internal system execution is available only through trusted framework boundaries; an audit reason is not authority.

Publishing is enabled per model with `publishing: true`. Writes use the existing lifecycle, version checks, and transaction behavior. Public Content API reads return the published representation by default and honor configured model and field grants. Draft access requires an explicitly authorized server-side grant.
