# Content releases

Content Releases coordinate ordinary document publication operations. A release stores stable document identities, publish or unpublish intent, a frozen locale selection, a reviewed document version, and whether reviewed shared fields are included. Content itself remains in the normal working and published projections; releases do not create draft branches.

The framework's application services expose Content Release operations to the Admin API, which provides create, update, review, immediate publish, schedule, reschedule, cancellation, retry of eligible failed executions, and archive operations. The Dashboard has a Releases workspace with a native relationship picker, locale selection, reviewed version display, validation issues, schedule controls, and execution history.

Every create, review, and execution checks the current human's existing per-model publish or unpublish permissions. Scheduled execution rechecks the release owner's current authority. The release API does not create or alter IAM permissions. An editor must have the ordinary publication grant for every included operation; release membership itself grants no publication authority.

Immediate and scheduled execution recheck the full frozen release and execute every item through the authoritative Local API inside one outer PostgreSQL transaction. Document lifecycle writes, revisions, activity rows, public-content Outbox events, and release completion state commit together. A failed operation rolls back all release document writes. After commit, existing callbacks and external consumers retain their ordinary post-commit behavior; database atomicity does not guarantee exactly-once external side effects.

Locale membership is frozen to explicit locale codes. An empty locale list represents an unlocalized model. Newly registered locales are not implicitly added. Each entry is guarded by the document's optimistic version. A stale document, removed locale, invalid reference, blocked impact, or revoked permission fails closed and leaves no partially published release.

Publish entries may explicitly bind one `revisionIds` value per selected locale, in the same order as the frozen locale list; unlocalized entries use one document revision ID. The selected snapshots are looked up against the same document, scope, and locale during review. At execution they are restored through the ordinary guarded Content operation and published in the same release transaction. This preserves revision history and reference validation. The reviewed current document version remains a concurrency guard: if the document changes after review, execution stops for a new review instead of replacing that change. Explicit historical revision publication also requires the ordinary revision-restore and field permissions. Omitting `revisionIds` publishes the exact working version reviewed by the release.

Scheduled execution uses Native Jobs. Its execution ID and attempt history are attached to the release. A runner retry may reclaim the same release execution using its optimistic version. Cancellation can invalidate an in-progress transaction before its completion record commits; a release that already committed cannot be cancelled retroactively. A missed one-time execution follows Native Jobs catch-up behavior and revalidates the release before publication.

The current publication validator evaluates references against the persisted published state. Therefore a release whose selected documents reference each other while the referenced targets are not already published is rejected by ordinary validation; coordinated final-state reference preview and cyclic reference publication are not implemented. Unsupported combinations fail as a whole rather than bypassing reference checks.

The Dashboard supports selecting multiple documents across collections and several locales per release. The locale list is explicit and frozen at release creation. For each publish locale, editors can select a retained revision or keep the reviewed working version; revision choices are displayed in the review diff and preserved while editing a draft release. Release membership is editable while the release is a draft or requires review. Activity is recorded through the existing per-document lifecycle operations rather than a separate event bus.

## Release perspectives

### Use Cases

- Inspect a reviewed revision alongside new and withdrawn documents in one campaign.
- Check effective product ordering, category relationships and translation availability without publishing.

### Example Usage

For Christmas 2027, create a release for the new homepage, two promotional landing pages, revised product descriptions and the campaign categories. Add an unpublish operation for the outgoing promotion. Select the reviewed revisions or bind the current working versions. Choose the languages and decide whether to publish shared changes. Schedule the start in the team's time zone. Prepare a separate withdrawal release against the resulting published versions for the end of the campaign.

Open **Content Releases**, choose the campaign and select **Preview release**. Switch between members and locales in the read-only drawer. Compare the published and projected columns, including additions and removals. **Exit preview** returns to release management. Open the editor to change a record, then update the release and review it again. Run **Review changes** for dependency and execution checks. The preview does not guarantee that lifecycle validation will succeed. In particular, a new related target can still require prior publication.

A trusted server can query the same future state with an authenticated user. Pass the selected version to reject a changed release. To preview multiple releases, order them from highest priority to lowest. Resolve each translation and the shared fields separately. The first matching layer wins. A withdrawal masks lower layers. Otherwise, missing scopes inherit published values. For a single release, use `{ release: releaseId, version: reviewedVersion }`.

```ts
const identity = await app.run(({ auth }) => auth.authenticate(request))
if (identity.status !== 'ok') throw new Error('Authentication required')
const { actor } = identity
const perspective = {
  layers: [campaignB, campaignA].map(({ id, version }) => ({ release: id, version })),
  depth: 2,
  fallback: true,
}
const products = await app.api.find({
  model: 'product',
  locale: 'en',
  perspective,
  where: { title: { startsWith: 'Christmas' } },
  sort: 'title',
  select: { id: true, title: true },
  pagination: { mode: 'page', limit: 20, total: true },
}, { actor })

const landing = await app.api.findById({
  model: 'landingPage',
  id: pageId,
  locale: 'en-GB',
  perspective,
}, { actor })
```

### Scope and consistency

Each read validates every draft or scheduled release and its members in the content read snapshot. Unaffected content uses published rows. A single-release preview accepts the selected revision or the guarded working version and uses the reviewed working version for shared publication. An explicit stack requires a pinned revision or campaign checkpoint for each publish operation, including shared values. A working-version entry invalidates the entire stack even when a higher layer masks it. A withdrawal removes the selected document or locale. Missing members, inaccessible models, changed versions, missing revisions, duplicate intents and inactive releases invalidate the preview. Schedule time is informational. Separate calls take independent snapshots. Bind every page, relationship, count and cursor request to the same ordered layers, release versions and locale. If a release changes between requests, discard earlier cursors and restart the view.

SQL evaluates effective values before filtering, sorting, counts and pagination. Use ordinary field predicates, selection and `app.api.count`. Local API locale reads are exact by default. Opt into the configured whole-translation chain with `fallback: true`. The returned locale identifies the actual translation. Dashboard comparisons use exact member locales. Standard single-target relationship fields can expand through groups and arrays up to three levels, including cycles, with a combined budget of 300 target IDs. Removed targets become null when expanded. Unexpanded relationships, rich text and polymorphic links keep their native representation.

Preview accepts up to four distinct releases, each with up to 100 operations. The combined limit is 500 document-language pairs. Use a single shared publication intent per document. Search, translation and publication status filters, all-language queries and draft-stage combinations are rejected. Models with custom access rules, sensitive, encrypted, generated or computed fields are outside this preview. No hooks or publication validators run in preview. Execution-generated identifiers, timestamps, workflow effects and audit metadata are not predicted.

Use authenticated human release managers with full content access and relevant publication permissions. Historical selections require revision access. Restricted credentials and anonymous clients cannot open a perspective. The Dashboard response is private and non-cacheable. Its query key includes the preview instance, release, version, member and language. This feature does not extend anonymous Content API access or change published-content validators. Keep any application endpoint serving previews private and send `Cache-Control: private, no-store`.
