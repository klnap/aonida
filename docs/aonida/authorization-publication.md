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

Set this property on the model. Drafts and revisions both default to false. With neither enabled, saves change current fields directly without a revision table. With only revisions enabled, saves and authorized restores immediately change current content and record history. With only drafts enabled, an active snapshot retains its original comparison base and publication retires the draft without retaining history. With both enabled, restores stage edits for separate publication.

Use `drafts: true` or `drafts: {}` for the Dashboard's existing 1200 ms debounce. Set `autosave: false` inside drafts for manual saves only. True enables the default interval. Custom intervals must be integer milliseconds from 250 to 60000 to bound request frequency and delayed saves. The editor reschedules after edits and uses version checks for outstanding writes. Reload and reconcile conflicts before retrying. An unchanged autosave adds no history.

Use `revisions: true` or `{ max: 0 }` for unlimited retention. A positive safe integer limits the newest historical versions per document and locale so frequent editing in one language cannot exhaust another language's history. Active drafts are separate. Older named checkpoints, required publication bases, latest publications and snapshots pinned by open releases can increase the total above the limit. Pruning runs in the write transaction. Removing a pin or lowering the limit takes effect on a subsequent eligible write in that scope.

Before changing storage modes, review the owner migration plan. Resolve pending drafts and releases explicitly, then decide which history to keep before removing tables or changing publication semantics. Incompatible layouts require a reviewed schema migration or a fresh disposable database. Changing autosave alone requires no data migration.

### Declarative lifecycle actions

Set `lifecycle.actions` on a Collection or Singleton. Each switch is optional and accepts only a boolean. Supported actions default to true. Initialization rejects unknown names, callbacks, strings and null with `INVALID_MODEL`. Enabling an unsupported action cannot add a capability. Access Control still authorizes each actor and scope. Hooks handle dynamic rules and transformations, and validation checks the data. Reading remains an Access Control decision.

| Operation | Required switches |
| --- | --- |
| Create, import new record, initialize missing Singleton | `create` |
| Save existing record or Singleton, autosave, Batch Editing, relationship edits, shared or localized changes, add locale, translation review, checkpoint | `update` |
| Remove locale | `update` and `delete` |
| Trash, delete or purge | `delete` |
| Duplicate draft on a publishing collection without uploads | `duplicate` and `create` |
| Publish or unpublish | `publish` or `unpublish` respectively |
| Restore a revision or recover from Trash | `restore` and `update` |
| Explicitly discard an active draft | `discardDraft` |

Singleton upserts check the branch selected in the transaction. Singletons have no whole-record delete operation. The delete switch also protects locale removal where available. Creating similar content remains ordinary creation. Draft-enabled models create drafts and publish separately. Deletion retains existing published-content and reference constraints. A required unpublication must be allowed. Publication can retire a draft even when explicit discard is disabled. Restoring a revision stages changes when drafts are enabled and changes current content otherwise. History reads and retention are independent.

Bulk and import operations inherit the underlying checks and existing transaction boundaries. Release entries using an explicit revision also need restore and update. Scheduling checks each requested transition, including both ends of a publication window. Workers recheck under the loaded configuration. Prohibited transitions fail through existing job handling. Authorized users can still cancel pending work. Reloading configuration does not rewrite existing records, drafts or schedules.

Management model metadata and Dashboard bootstrap include `lifecycle.actions`. An absent action is unsupported, false means disabled and true still requires authorization and valid document state. The Dashboard removes restricted controls and keeps existing documents inspectable without autosave or editing leases when update is disabled. Independent transitions and authorized history remain available.

Standard Content mutations enforce these checks even for privileged Local API and hook callers. Authorized requests for a disabled operation receive `LIFECYCLE_ACTION_DISABLED` with model and action parameters (HTTP 400). Existing authorization, capability and state errors still apply. MCP writes use Management. The public Content API and its SDK are read-only. Compiled switches require no extra SQL, metadata requests or migrations. Direct SQL and database maintenance are outside this contract.

```ts
import { defineModel, text } from 'aonida'

const fields = { title: text() }
const settings = defineModel({
  name: 'settings', single: true, fields,
  lifecycle: { actions: { delete: false } },
})
const homepage = defineModel({
  name: 'homepage', single: true, fields,
  lifecycle: { drafts: true, actions: { delete: false, unpublish: false } },
})
const articles = defineModel({
  name: 'articles', fields,
  lifecycle: { drafts: true, actions: { duplicate: false } },
})
const directory = defineModel({
  name: 'directory', fields,
  lifecycle: { actions: { create: false, delete: false, duplicate: false } },
})

// Append-only through standard mutations. This provides no database immutability.
const appendOnly = {
  update: false, delete: false, duplicate: false, publish: false,
  unpublish: false, restore: false, discardDraft: false,
}
const entries = defineModel({
  name: 'entries', localization: 'none', fields,
  lifecycle: { actions: appendOnly },
})
const archive = defineModel({
  name: 'archive', fields,
  lifecycle: { actions: { ...appendOnly, create: false } },
})
```
