# Authorization and publication

`app.api.execute(operation, input, { actor })` requires an Actor issued and validated by the application authentication boundary. Do not construct actors or pass caller-provided identity, permissions, role claims, or Super Admin claims. Current account, credential, revocation, and permissions state is checked during execution. Every operation declares an input parser and access rule.

Native IAM and the owning module authorize document and administrative operations. App instance carries the verified identity into operation and transaction scopes. API keys retain their own grants and do not inherit their issuer's permissions. Internal system execution is available only through trusted framework boundaries; an audit reason is not authority.

Publishing is enabled per model with `lifecycle: { drafts: true, revisions: true }`. Writes use the existing lifecycle, version checks, and transaction behavior. Public Content API reads return the published representation by default and honor configured model and field grants. Draft access requires an explicitly authorized server-side grant.

## Revision history

Use `findRevisions` with the document ID and the selected locale. Omit the locale for a non-localized model. Use `findRevision` to read a revision by ID. A localized snapshot contains shared values and values for that locale in one object. Ordered relationships contain identifiers. Resolving those identifiers today does not recover the historical contents of the targets.

Restoring a localized revision selects its localized fields by default. Request `includeShared: true` explicitly to restore shared fields as well. Publishing those changes affects every language. Pass the current `expectedVersion` and review any conflict before retrying. With drafts enabled, restoration creates a working change and leaves the historical snapshot intact. Publication is a separate authorized operation.

## Model lifecycle

```ts
const lifecycle = {
  drafts: { autosave: { interval: 1500 } },
  revisions: { max: 50 },
}
```

Set this property on the model. Both switches default to false. With neither enabled, saves change current fields directly without a revision table. With only revisions enabled, saves and authorized restores immediately change current content and record history. With only drafts enabled, an active snapshot retains its original comparison base and publication retires the draft without retaining history. With both enabled, restores stage edits for separate publication.

Use `drafts: true` or `drafts: {}` for the Dashboard's existing 1200 ms debounce. Set `autosave: false` inside drafts for manual saves only. True enables the default interval. Custom intervals must be integer milliseconds from 250 to 60000 to bound request frequency and delayed saves. The editor reschedules after edits and uses version checks for outstanding writes. Reload and reconcile conflicts before retrying. An unchanged autosave adds no history.

Use `revisions: true` or `{ max: 0 }` for unlimited retention. A positive safe integer limits the newest historical versions per document and locale so frequent editing in one language cannot exhaust another language's history. Active drafts are separate. Older named checkpoints, required publication bases, latest publications and snapshots pinned by open releases can increase the total above the limit. Pruning runs in the write transaction. Removing a pin or lowering the limit takes effect on a subsequent eligible write in that scope.

Before changing storage modes, review the owner migration plan. Resolve pending drafts and releases explicitly, then decide which history to keep before removing tables or changing publication semantics. Incompatible layouts require a reviewed schema migration or a fresh disposable database. Changing autosave alone requires no data migration.
