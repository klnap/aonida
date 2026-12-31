# Authorization and publication

`app.api.execute(operation, input, { actor })` requires an Actor issued and validated by the application authentication boundary. Do not construct actors or pass caller-provided identity, permissions, role claims, or Super Admin claims. Current account, credential, revocation, and permissions state is checked during execution. Every operation declares an input parser and access rule.

Native IAM and the owning module authorize document and administrative operations. App instance carries the verified identity into operation and transaction scopes. API keys retain their own grants and do not inherit their issuer's permissions. Internal system execution is available only through trusted framework boundaries; an audit reason is not authority.

Publishing is enabled per model with `lifecycle: { drafts: true, revisions: true }`. Writes use the existing lifecycle, version checks, and transaction behavior. Public Content API reads return the published representation by default and honor configured model and field grants. Draft access requires an explicitly authorized server-side grant.

## Authentication and session management

Configure `authentication` in the App config. Use one stable secret per installation, shared by every process, and the canonical public origin. A standard App shares the PostgreSQL pool with authentication. Standalone authentication clients manage their own pool. Follow the [production login requirements](installation.md) before opening traffic.

A successful login sets an opaque cookie. Only the browser receives the reusable secret. The production cookie has the `__Host-` prefix, Secure, HttpOnly, SameSite=Lax, path / and no Domain. Keep the Dashboard and its API on the same origin. Preserve Host, Origin and Fetch Metadata at ingress. Never log cookies, credential bodies or authorization headers. Browser account responses use no-store. A returned session handle identifies a row for management and cannot authenticate another browser.

A fresh request checks the keyed digest, account status, deadlines and administrator grant on PostgreSQL. Reusing the same Request with unchanged credentials shares a successful lookup. Keep each Request within one incoming operation. An issued actor may need another live check at a service or transaction boundary. Use `app.run(({ auth }) => auth.status())` for readiness and `app.run(({ auth }) => auth.authenticate(request))` for the actor. A database outage can make identity unavailable. Retry a read after recovery. Reconcile a write with an unknown outcome before repeating it.

Only a visible Dashboard interaction reported by a same-origin session check renews idle time. The server coalesces activity within ten seconds. Ordinary reads, refetches and lease renewal do not extend a session. The earlier deadline wins, 60 minutes from accepted activity or 24 hours from authentication. A password change replaces the current cookie and retires other sessions, preserving the original absolute deadline. An idle tab can show old data until it checks again. A new request after committed revocation must resolve current database state. Revocation does not cancel every in-flight operation.

Password and code endpoints use PostgreSQL counters for the network and principal where available. Login allows five attempts per minute, code delivery three per minute and recovery requests three per five minutes. Configure trusted proxy handling for your ingress. Without a trusted client address, traffic can share a fallback budget. A mailbox code expires after five minutes, allows three attempts and requires the initiating browser. A password reset link expires after one hour. Completed resets consume the proof and retire sessions in the same transaction. Production combined login requires independent [operator recovery](cli-and-diagnostics.md#local-account-recovery).

### Interactive sign-in

Register trusted server adapters in `authentication.signInMethods`. Give each one a unique `id`, an `owner`, a display `label`, an HTTPS `issuer` and `authorizationEndpoint`, a `clientId` and two callbacks. Only IDs and labels reach Dashboard discovery.

- `exchange({ code, redirectURI, codeVerifier })` redeems the code with the configured provider using PKCE. Validate the response, issuer, audience and subject with the provider SDK before returning `{ issuer, subject }`. Keep client secrets inside the server adapter.
- `linkedUserId(subject)` resolves the verified subject in this issuer's explicit account mapping. Return the existing native user ID or `undefined`. Never link by matching email or accept provider role claims.

Register the exact callback at the application origin plus the API prefix and `/auth/sign-in/interactive/callback`. For example, with API path `/backend` and Dashboard path `/studio`, the callback is `/backend/auth/sign-in/interactive/callback` and success returns to `/studio/`. Multiple methods require providers to return the matching `iss` parameter. Exclude callback query strings from access logs.

Dashboard starts a five-minute, single-use flow bound to the browser. When email verification is required, the native mailbox code must match the linked account. Restart sign-in after a failed exchange. Removing a method prevents further callbacks. Revoke existing sessions separately if access must end immediately. Host `identityProviders` continue to resolve existing sessions independently.

### Use Cases

- **An employee leaves.** Disable the account through Management with its current version. Check the resulting status and session inventory. Revoke independent API credentials as needed. Review direct assignments and team grants before reactivation. Removing a role does not remove another source of the same permission.
- **A device is lost.** Use session management to revoke the matching session, or revoke other sessions after confirming the current password. Sign out on the current device separately. An administrator can remove a specific session by owner and session ID.
- **A custom module edits content.** Use the [operation example](application.md#custom-operations) with a declared permission and the authenticated actor. Apply current locale, owner, record and field rules to the resource. Do not copy a role claim into an actor. A publishable key is for explicitly granted public operations. Keep secret keys server-side and administrative endpoints outside the Content SDK.
- **Several workers serve one site.** Use the same writable PostgreSQL primary and secret. Budget pool capacity and native password memory per warm process, including overlapping deployments. After a restore, keep traffic closed while reconciling grants, retiring restored sessions and outstanding challenges, and rotating any restored machine credentials that should have been revoked. A [shared content cache](caching.md) is optional and cannot validate a session.

### Example Usage

The following request boundary uses the built-in App. Pass the original actor directly to the operation and handle a denied operation independently of authentication.

```ts
const identity = await app.run(({ auth }) => auth.authenticate(request))
if (identity.status !== 'ok') throw new Error('Authentication required')
const result = await app.api.execute(findArticle, { id }, { actor: identity.actor })
```

See the [complete declaration](application.md#custom-operations) and [password cutover](password-screening.md#credential-upgrade).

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
const settings = Model({
  singleton: true,
  name: 'settings', schema: fields,
  lifecycle: { actions: { delete: false } },
})
const homepage = Model({
  singleton: true,
  name: 'homepage', schema: fields,
  lifecycle: { drafts: true, actions: { delete: false, unpublish: false } },
})
const articles = Model({
  name: 'articles', schema: fields,
  lifecycle: { drafts: true, actions: { duplicate: false } },
})
const directory = Model({
  name: 'directory', schema: fields,
  lifecycle: { actions: { create: false, delete: false, duplicate: false } },
})

// Append-only through standard mutations. This provides no database immutability.
const appendOnly = {
  update: false, delete: false, duplicate: false, publish: false,
  unpublish: false, restore: false, discardDraft: false,
}
const entries = Model({
  name: 'entries', localization: 'none', schema: fields,
  lifecycle: { actions: appendOnly },
})
const archive = Model({
  name: 'archive', schema: fields,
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
const editorial = await app.run(({ tags }) => tags.create({
  data: { name: 'Editorial', color: '#4263eb' },
}, options))
const scope = { model: 'articles', documentIds: [articleId], locale: 'en' }
await app.run(({ tags }) => tags.assign({ ...scope, ids: [editorial.id] }, options))
const page = await app.api.find({
  model: 'articles', locale: 'en',
  tags: { ids: [editorial.id], match: 'all', includeDescendants: true },
}, options)
```

The Management wire format remains a flat command such as `{ action: "assign", model, documentIds, ids }`. Send it as JSON to `POST /api/admin/management/v1/tags`.
List returns `results` and `pagination`. Other responses include `tags`, `total`, `assignments` keyed by document ID and
`changed`. Use `list` with optional `search` and `pagination: { page, limit }` (maximum 500), `read` by ID, or `assigned` with the resource scope above.
`assign` and `remove` accept up to 100 document IDs from one model and 50
tag IDs per atomic command. Repeating either is safe. Each resource can have
up to 50 tags. To replace the entire set, send `replace` with `model`,
`documentId`, optional `locale`, desired `ids` and the last observed
`expectedIds`. On `CONCURRENCY_CONFLICT` refresh and reconcile before retrying.
A deleted tag requires a catalog refresh.

Single-tag `assign` reports `added` and `unchanged` over distinct document IDs.
An authorized `assigned` response advertises `tracksAssignments: true` when the
database supports request tracking. The Dashboard only requests tracking in
that case. When the flag is absent, use ordinary assignment without Undo.
The flag grants no permissions. Never retry an uncertain tracked write as an
untracked assignment. To enable reconciliation, create one
`requestId` with `` `${Date.now()}:${crypto.randomUUID()}` `` per selection.
Send it in the POST body. New requests accept timestamps up to two minutes old
or 30 seconds ahead of database time. Retry a lost response with the same ID,
model, locale, tag and selection. Reordering or repeating IDs is harmless.
Reusing the ID for another selection conflicts. The replay returns the original
snapshot; refresh current assignments after reconciliation.

When the operation inserted rows and the caller can remove tags, the response
includes `undo: { receipt, expiresAt }`. Send `{ action: 'undo', receipt }`
in the same Management POST body, or call `app.tags.undo({ receipt })`.
Never put receipts in URLs. A no-op reports `added: 0` without a receipt.
Undo rechecks current access and all affected assignment instances. A merge,
replacement, deletion or lost access invalidates the inverse. Refresh on conflict.
Retry an uncertain Undo only with the original receipt. `undone` reports the
original removal count; `changed` is zero on a repeated Undo.

Content migration `Native0005_content` adds assignment identities and a private
operation ledger scoped to `database.receiptScope` and actor. Configure a stable,
non-secret identifier in `database.receiptScope` to use `requestId` and Undo.
Tracked assignments and Undo fail closed when it is missing; existing untracked
tag commands continue to work. Use a distinct scope for each App sharing a
database and the same scope across that App's replicas. Undo lasts five minutes.
The server retains results for reconciliation for 15 minutes. Each new tracked
write prunes up to 100 expired records, skipping locked rows. Idle databases
retain expired rows until the next cleanup. A purged request ID is too old to
start a new operation.

```ts
export default Config({
  database: { url: process.env.DATABASE_URL!, receiptScope: 'catalog-production' },
  // ...models and modules
})
```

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
list in `public.aonida_tags` with a self-reference and a unique
`(parent_id, name) NULLS NOT DISTINCT` constraint. The `aonida_tag_assignments`
primary key is `(model, document_id, tag_id)`. A reverse index starts with
`tag_id`, which references the catalog with cascading cleanup. The service
locks and authorizes real resource rows in ID order because dynamic document
tables cannot share a foreign key. Direct SQL bypasses this protection.
Structural writes serialize on the catalog. Merge also fences assignment
writes during transfer. Ordinary assignments lock the affected resources
and share-lock selected tags.

Use `tags` within an execution scope. Assignment inspection, assignment, removal and replacement can join a writable document transaction, including an Operation. Other tag calls require an independent boundary. See [the campaign example](external-modules.md#authenticated-integrations-and-native-tags).
Changed commands record one organizational operation summary. They leave
content timestamps, versions, revisions, leases, hooks, publication and
public caches alone. Management reads use PostgreSQL directly. Dashboard
queries refresh affected metadata and filtered lists after mutations.
Other open clients see changes on refetch, without push or polling.

## Runtime dependencies and diagnostics

A standard installation uses PostgreSQL, the existing application pool, Node-compatible crypto and the platform build of `@node-rs/argon2`. No OAuth packages, shared cache or background service are needed for login, recovery, password screening, API keys or local MCP. Set `AONIDA_AUTH_SECRET` or configure `authentication.secret`. See [the upgrade instructions](installation.md#upgrading-the-session-secret-setting).

Remote MCP is unsupported. An existing `remoteMcp` setting is rejected during configuration validation and prevents application startup. Remove it when upgrading. Historical OAuth clients, consents and tokens cannot authorize new work. Use local MCP over stdio with a scoped Management API Secret Key in `AONIDA_API_KEY` and the explicit loopback application URL in `AONIDA_URL`. The Management API checks current authorization for each call. Tool discovery grants no permissions.

The authentication logger samples the first and every 256th occurrence of each fixed event per diagnostics instance. Authentication and access management maintain separate counts. Recreating an instance resets its counters. A logging failure does not change the decision. Compare `identity.loaded`, `identity.reused` and `identity.denied` with `grants.hit`, `grants.compiled` and `grants.bypassed`. Check `hash.queued`, `hash.saturated` and `rate.denied` for pressure. Samples carry counts without identifiers.

| Outcome | Application source and reference | Clock, access, retention and delivery |
| --- | --- | --- |
| Successful browser sign-in and later session checks | The authentication store keeps a live session row with a row ID and creation and expiry times (Auth session storage). Email/password, optional email-code and configured interactive sign-in all resolve through the same local session boundary. The session ID identifies a session, not a sign-in event. | PostgreSQL supplies row timestamps; there is no append-only event ID or record for each successful check. An expired session is no longer valid. Database access and retention are operator responsibilities. |
| Machine credential use | The credential row and its mutable usage state are stored in the Auth schema. A credential ID identifies the credential, not an individual request. | No per-request durable authentication event is emitted by this path. Database retention and access are operator responsibilities. |
| Failed sign-in or identity lookup | The fixed `identity.denied` counter is sampled without a user, session or event reference; operational failures may emit `identity.failed` with a bounded code (Auth diagnostics and access-management handlers). A rejected HTTP response is not a retained application event. | Counts are process-local and best-effort. They do not reconcile repeated attempts, and the framework sets no sink access or retention policy. |
| Session termination | Revocation deletes the live session row; `session.revoked` and `sessions.revoked` are sampled counters (Auth session and access-management handlers). | There is no durable per-session termination event in the reviewed application path. A later absence proves only current state, not who terminated the session or when. Preserve a restricted operator-side record if that evidence is required. |
| Role, membership and account authorization changes | PostgreSQL holds current role, membership and account state. Role definitions retain current creator/updater and version fields; assignment tables retain current grant attribution where defined (Auth diagnostics and access-management handlers). | These are mutable authorization records, not an append-only event stream. They do not provide a stable event reference for every committed change or preserve removed assignments. Database transaction timestamps are not a substitute for an immutable event. |
| Failed authorization | The API returns a structured denial to the caller; current access is evaluated by the server (the Management API and Auth authorization boundary). `identity.denied` concerns identity resolution and does not record a permission denial. | No general per-request durable denial event or shared decision reference is established by these paths. Reconcile ingress and operator audit evidence without treating client retries as separate server decisions. |

The `operation_logs` table and Activity views record content operations; they are not an authentication, session or access-management audit trail. The application does not configure an external log sink, immutable retention, delivery monitoring or provider-side audit access. Operators who require individual security-event evidence must provide a restricted, retained and monitored source at the relevant ingress, identity-provider and database boundaries, correlate only with safe server-generated references where available, and document gaps where no application reference exists. Do not collect credential material, cookies, one-time codes, authorization headers or document contents as substitutes for missing event records. External identity-provider coverage remains unverified by this guide.

## Campaign versions

Campaign members live in an unsealed draft content release and keep private, immutable checkpoints. The Management API's `POST /api/admin/management/v1/content-releases/{id}/campaign` accepts one typed command for adding, reading, editing, inspecting history or discarding a member. Discard removes the editable head. Authorized reads of an explicit checkpoint version remain available so independent copies survive the discard. Every add uses the expected release version. Edits use the expected member version. Reload after a conflict and retain the editor's submitted values for recovery.

A member selects one document, shared or locale scope. Published content is the default source. An editor may explicitly select a permitted working draft or revision, or copy a checkpoint from another accessible release. The service records its source version and current published base. A changed published base is returned as `baseChanged` for reconciliation. New members use a reserved document identity and remain absent from ordinary content, search, reference indexes and public reads. Empty releases are planning containers and cannot publish or schedule until they contain supported release operations.

Campaign membership does not grant content access. The actor must be active and have content, model and field read/write grants for the selected content. Current access is checked when a source is loaded. Restricted model configurations and dynamic fields that cannot be enforced for private snapshots are denied. Campaign editing does not grant publication, schedule, unpublish or review permission. A campaign snapshot is not a public preview and is not included in release lists or job input.

For example, create a planning release with an empty `entries` array. Use the returned release ID in the campaign URL and send the following commands as separate JSON requests. Use the returned release version for membership changes and the returned member ID and version for subsequent edits.

```json
{ "action": "add", "expectedVersion": 1, "model": "pages", "scope": "document", "from": { "kind": "new" } }
```

```json
{ "action": "patch", "memberId": "c3eadeac-efc0-41fb-84c9-8074061e84c2", "expectedMemberVersion": 1, "patch": { "title": "Winter opening" } }
```

Use `read` with a member ID and optional checkpoint version. Use `history` with an optional exclusive `before` version to retrieve up to 50 checkpoint summaries. To copy a checkpoint, use `add` with a `from` object containing `kind: "checkpoint"`, `releaseId`, `memberId` and `version`. A patch can record `intent: "withdraw"` without changing live content. Discard requires both version guards. Each release supports up to 100 active members. Keep each snapshot within 256 KiB.

A shared scope has no locale. A locale scope requires an enabled locale. New private content cannot initialize a singleton or claim an ordinary document ID. A private slug does not reserve a public URL. Execution remains disabled for campaign members, including scheduling and conversion to ordinary release entries. Resolve any changed publication base before preparing a replacement. Existing working and revision entries retain their publication behavior.
