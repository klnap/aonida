# Authorization and publication

`app.api.execute(operation, input, { actor })` requires an Actor issued and validated by the application authentication boundary. Do not construct actors or pass caller-provided identity, permissions, role claims, or Super Admin claims. Current account, credential, revocation, and permissions state is checked during execution. Every operation declares an input parser and access rule.

Native IAM and the owning module authorize document and administrative operations. App instance carries the verified identity into operation and transaction scopes. API keys retain their own grants and do not inherit their issuer's permissions. Internal system execution is available only through trusted framework boundaries; an audit reason is not authority.

Publishing is enabled per model with `lifecycle: { drafts: true, revisions: true }`. Writes use the existing lifecycle, version checks, and transaction behavior. Public Content API reads return the published representation by default and honor configured model and field grants. Draft access requires an explicitly authorized server-side grant.

## Static permissions and revocation

PostgreSQL supplies current account status, administrator status, direct roles, inherited roles and team membership in one statement for an ordinary access lookup. Checks that need write-time serialization keep their transaction and row locks. A request that already passed admission can finish a read using that identity. Individual session revocation checks both owner and session ID in one deletion.

Each App compiles its permission registry once. It can reuse up to 128 immutable permission unions across identical sets of role IDs, versions and exact allowed permission lists. Large inputs bypass reuse. A change to membership or a role changes the inputs visible to subsequent reads. Even a restored role with a reused version must match the permission list. A cache entry cannot authenticate a session or authorize a resource on its own. This optimization needs no shared cache or expiry timer.

### Use Cases

- When an editor leaves a team, remove the membership and check direct roles and other teams for overlapping grants. A subsequent access lookup includes only remaining sources.
- When a module restricts edits to a document owner, evaluate that condition for the current document on each operation. A shared role can grant editing capability while the ownership check denies a specific edit.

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
import { Model } from 'aonida'
import { text } from 'aonida/fields'

const fields = { title: text() }
const settings = Model.singleton({
  name: 'settings', fields,
  lifecycle: { actions: { delete: false } },
})
const homepage = Model.singleton({
  name: 'homepage', fields,
  lifecycle: { drafts: true, actions: { delete: false, unpublish: false } },
})
const articles = Model.collection({
  name: 'articles', fields,
  lifecycle: { drafts: true, actions: { duplicate: false } },
})
const directory = Model.collection({
  name: 'directory', fields,
  lifecycle: { actions: { create: false, delete: false, duplicate: false } },
})

// Append-only through standard mutations. This provides no database immutability.
const appendOnly = {
  update: false, delete: false, duplicate: false, publish: false,
  unpublish: false, restore: false, discardDraft: false,
}
const entries = Model.collection({
  name: 'entries', localization: 'none', fields,
  lifecycle: { actions: appendOnly },
})
const archive = Model.collection({
  name: 'archive', fields,
  lifecycle: { actions: { ...appendOnly, create: false } },
})
```

## Native organizational tags

Collections, Singletons and Media share a built-in catalog. No model declarations
or lifecycle switches are needed. Use these tags for internal organization.
Keep business categories, public taxonomies and author-supplied tag fields in
your schema. Cache invalidation tags are separate dependency keys.

Switch the Dashboard sidebar between **Browse** and **Tags** without leaving
the editor. Navigation preferences remember the tab and expanded branches
for this workspace and account. Use the chevron to expand a branch or search
by path. Parents and children are independently selectable. Select a
tag to open a filtered Collection or Media Library, or check a specific Singleton.
Browsing includes descendants by default. Use **Resource tags** on an existing
resource, the row menu or a selection to assign or remove tags. The optional
Tags column batches a page of assignments. The catalog loads on demand in
pages of 500 and the browser builds its tree locally. There is no startup count
fan-out or polling. Browsing uses the existing per-model lists. Clear tag
filters before using hierarchy view or content transfer.

The plus button creates a root tag. The row menu creates a child, edits the
name or description, changes color, moves, merges or deletes a tag according
to your grants. Creating requires `tags:create`. Changing color requires
`tags:update`. Every TagIllustration starts independently in gray
(`#64748b`). Choose a preset or enter a custom opaque color. **Apply** updates
only the local create or edit form until you submit it. In **Change color**,
Apply saves a changed value directly. Cancel, Escape and outside dismissal
discard the picker draft. The Dashboard normalizes shorthand to six digits.
The API accepts six hexadecimal digits prefixed by # and stores lowercase.
The Dashboard checks for intervening edits before a metadata update. This
check and the write are separate requests, so simultaneous saves can race.

### Permissions

Every operation requires `tags:read`. The catalog exposes no resource counts.
Grant additional permissions through existing Access Control.

| Operation | Additional requirements |
| --- | --- |
| Create, edit, move, merge, delete | Corresponding global `tags:create`, `tags:update`, `tags:move`, `tags:merge`, `tags:delete` |
| Filter lists | `tags:assignments-read` and ordinary authorized list scope |
| Read assignments | `tags:assignments-read` and authorized document read, including model, record and field checks, draft and all-locale scope, plus `media:read` for uploads |
| Assign or remove | Assignment read plus `tags:assign` or `tags:remove` respectively |
| Replace | Both assign and remove grants |
| Mutate multiple resources | Also `tags:bulk` |

Global deletion and merge can change assignments across the entire catalog
without granting any resource visibility. Restrict those permissions to trusted
administrators. A missing or inaccessible resource gives the same denial.
Organizers can tag update-disabled documents. No tag grant permits content
edits, publishing, resource deletion or initialization.

### Commands and filters

Pass an authenticated actor issued by the application. For example, with an
existing article and its ID in `articleId`:

```ts
const options = { actor }
const result = await app.api.tags({
  action: 'create', name: 'Editorial', color: '#4263eb',
}, options)
const editorial = result.tags[0]!
const scope = { model: 'articles', documentIds: [articleId], locale: 'en' }
await app.api.tags({ action: 'assign', ...scope, ids: [editorial.id] }, options)
const page = await app.api.find({
  model: 'articles', locale: 'en',
  tags: { ids: [editorial.id], match: 'all', includeDescendants: true },
}, options)
```

Send the same command as JSON to `POST /api/admin/management/v1/tags`.
Responses include `tags`, `total`, `assignments` keyed by document ID and
`changed`. Use `list` with optional `search`, `page` and `limit` (default 100,
maximum 500), `read` by ID, or `assigned` with the resource scope above.
`assign` and `remove` accept up to 100 document IDs from one model and 50
tag IDs per atomic command. Repeating either is safe. Each resource can have
up to 50 tags. To replace the entire set, send `replace` with `model`,
`documentId`, optional `locale`, desired `ids` and the last observed
`expectedIds`. On `CONCURRENCY_CONFLICT` refresh and reconcile before retrying.
A deleted tag requires a catalog refresh.

Management document and media lists accept a JSON-encoded `tags` query.
The default is any direct match. With `match: 'all'` and descendants enabled,
each selected branch must match at least once. One assignment may satisfy
overlapping branches. Missing IDs match nothing for their branch. Use
`{ untagged: true }` alone for resources with no assignments. Existing
visibility, search, locale, sorting and pagination still apply. MCP exposes
`aonida_list_tags` and the write-enabled `aonida_tags` with a `command`
argument. The public Content API and its read-only SDK omit organizational tags.

### Integrity and lifecycle

Names are trimmed, normalized to NFC and case-sensitive among siblings,
including roots. Input limits are 100 UTF-16 units for names and 1,000 for
descriptions. Both reject angle brackets and NUL. Colors use six hexadecimal
digits prefixed with #. The stable tag ID survives `update` and `move`.
Move to `parentId: null` for a root. Every level is assignable independently,
up to 16 levels. Children never imply an assignment to an ancestor.

For `delete`, parents require `mode: 'promote'` to lift direct children one
level or `mode: 'branch'` to delete the subtree. A sibling collision rolls
back promotion. Deletion removes affected assignments and keeps resources.
For `merge`, supply leaf source `ids` and a distinct `targetId` outside their
ancestry. Move children or related sources first. The target retains its ID
and metadata and receives the deduplicated assignments.

| Resource operation | Effect on organizational tags |
| --- | --- |
| Create, initialize or duplicate | New ID starts untagged. Assign separately after success. The create contract supplies no authorized source for copying. |
| Update, autosave, publish, unpublish, restore revision, discard draft | Preserve the current set |
| Add or remove translations, replace media under the same ID | Preserve the shared logical set |
| Trash and restore | Retain assignments while hidden, then expose them again subject to access |
| Permanent deletion, including Media | Remove assignments in the deletion transaction |
| Retire a model outside normal deletion | Purge its resources first or explicitly clean up its assignment rows in the maintenance migration |

Apply Content migration `Native0004_content`. PostgreSQL stores the adjacency
list in `aonida_content.tags` with a self-reference and a unique
`(parent_id, name) NULLS NOT DISTINCT` constraint. The `tag_assignments`
primary key is `(model, document_id, tag_id)`. A reverse index starts with
`tag_id`, which references the catalog with cascading cleanup. The service
locks and authorizes real resource rows in ID order because dynamic document
tables cannot share a foreign key. Direct SQL bypasses this protection.
Structural writes serialize on the catalog. Merge also fences assignment
writes during transfer. Ordinary assignments lock the affected resources
and share-lock selected tags.

Tag commands run in their own transaction outside document transactions.
Changed commands record one organizational operation summary. They leave
content timestamps, versions, revisions, leases, hooks, publication and
public caches alone. Management reads use PostgreSQL directly. Dashboard
queries refresh affected metadata and filtered lists after mutations.
Other open clients see changes on refetch, without push or polling.
