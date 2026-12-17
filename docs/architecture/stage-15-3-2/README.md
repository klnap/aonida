# Stage 15.3.2 behavioral tests

Compared with the [accepted baseline](../stage-15-3-1/coverage.tsv) at `42dae3c` (documentation-only changes from measured `fa1176d`). At `db675c4`, `bun run test:coverage:source` passed 838 tests across 157 files. [Package and domain counts](coverage.tsv) and the two perspectives come from that single run using the existing coverage and behavior reports. Percentages here use the behavior reporter's rounding. The V8 console truncates instead.

| Measure | Stage 15.3.1 | Stage 15.3.2 | Net covered |
| --- | ---: | ---: | ---: |
| global lines | 15,300/45,492 (33.63%) | 18,217/45,497 (40.04%) | +2,917 |
| global statements | 18,338/59,867 (30.63%) | 21,930/59,872 (36.63%) | +3,592 |
| global functions | 3,797/13,773 (27.57%) | 4,629/13,774 (33.61%) | +832 |
| global branches | 17,824/64,338 (27.7%) | 21,815/64,344 (33.9%) | +3,991 |
| behavior lines | 15,300/45,463 (33.65%) | 18,215/45,468 (40.06%) | +2,915 |
| core-or-unclassified lines | 11,986/22,378 (53.56%) | 13,476/22,383 (60.21%) | +1,490 |
| dashboard-logic lines | 511/3,093 (16.52%) | 921/3,093 (29.78%) | +410 |
| dashboard-included lines | 518/16,880 (3.07%) | 1,018/16,880 (6.03%) | +500 |
| adapter lines | 1,304/3,926 (33.21%) | 2,108/3,926 (53.69%) | +804 |

Both runs measured the same 667 files with unchanged instrumentation, suite selection and classifications. Source alignment found 2,909 newly hit existing lines and no lost hits on matched lines. All 11 changed executable lines ran and three previously hit lines were replaced. Two lines in the 29 excluded presentation lines now run incidentally.

The largest gains included Management and other API routes (+787), Content (+582, including Local API 1,389 → 1,471 of 1,848), the framework Dashboard (+502), Media (+253), Localization (+236), media processing (+121) and Auth (+117). The database package stayed at 977/1,068 despite broader persistence assertions.

## Regression evidence

- Interactive release publication returned HTTP 500 after a competing edit or a change to reviewed content. Publication and retry now translate known stale or review failures to a safe HTTP 409. PostgreSQL assertions protect the previous public state. Terminal worker errors retain their own classification.
- Resuming an interrupted parallel join could schedule a retry and persist `running`. It now records `queued`. Tests distinguish terminal failures, stale deliveries, missing workflow definitions and uncertain remote effects requiring reconciliation.
- A local Stryker run limited to `packages/modules/workflows/runner.ts:77-88` with `resume.test.mjs` detected 11/13 mutations, then 12/13 after testing a retired definition. The remaining mutation forces the queued status during compensation. The planner dispatches one undo at a time, while persisting an intermediate retry error requires another entered sibling. No reachable journal for that case was demonstrated. This is a local result only.

## Behavioral scope

- Real PostgreSQL and in-process Management requests cover automatic redirect rollback across scopes, bulk previews, stale edits, translation policy, revisions, trash, import and export, invitation rollback, team access changes, session revocation and invalid persisted grants. Job enqueue participates in document rollback. Outbox recovery targets only the failed delivery.
- Content tests check exact arithmetic, localized aggregations, permissions, search and translation review. Transport tests check cancellation, limits and partial media responses. Media tests cover blocked deletion, reconciliation and provider failures. Local process fixtures exercise transcoding commands and output validation without qualifying actual codecs.
- Dashboard tests cover saved queries, cache isolation, bulk validation, IndexedDB upgrades and quota recovery. A separate local Chromium check exercised the 50-draft limit, deletion and scoped recovery. CLI checks protect existing files, binary uploads and mutation preconditions.
- A PostgreSQL constraint rejected the localized snapshot. The shared write rolled back. A stale retry was refused, a current retry recorded exactly one successful attempt, and subsequent withdrawal preserved the draft.

## Limits and gaps at PR #16

The first integrated run was rejected. At `packages/aonida/src/api/admin-api.ts:336` the V8 converter inferred a negative implicit else count from 56 condition hits and 60 body hits after the two asynchronous session resolution paths. Additional denial tests independently assert 403, no cookie refresh and no dispatch for unavailable sessions and concurrent promotion, including personal routes. The final unedited report passed validation. Execution frequencies here remain unreliable. The two outcomes are protected by request assertions. No counter, threshold or source map was patched.

The first report identified gaps in computed relationship visibility and locale access (`local-api.ts:94-104`), thumbnail queue saturation and coalescing (`admin-api.ts:62-89`), unavailable rendition objects and cleanup failures (`modules/media/api.ts:90-127`), and stateful editing in `model-form.tsx` and `document-view.tsx`. These need realistic multi-actor, storage and interaction scenarios. Critical 90% and core 80% remain open. Dashboard groups include mixed presentation. Group rows overlap and must not be summed.

## Continuation after PR #16

The previous implementation at `db675c4` reached `main` through `8d835ae` with only evidence changes. The continuation uses that saved report as its baseline. [Continuation counts by package and domain](coverage-continuation.tsv) come from one source-resolved run at `0a8e54d`. The table shows net differences.

| Measure | PR #16 | Continuation | Net hits |
| --- | ---: | ---: | ---: |
| global lines | 18,217/45,497 (40.04%) | 20,291/45,507 (44.59%) | +2,074 |
| global statements | 21,930/59,872 (36.63%) | 24,579/59,881 (41.05%) | +2,649 |
| global functions | 4,629/13,774 (33.61%) | 5,174/13,775 (37.56%) | +545 |
| global branches | 21,815/64,344 (33.9%) | 24,678/64,344 (38.35%) | +2,863 |
| behavior lines | 18,215/45,468 (40.06%) | 20,289/45,478 (44.61%) | +2,074 |
| core-or-unclassified lines | 13,476/22,383 (60.21%) | 14,255/22,390 (63.67%) | +779 |
| dashboard-logic lines | 921/3,093 (29.78%) | 1,700/3,095 (54.93%) | +779 |
| dashboard-included lines | 1,018/16,880 (6.03%) | 1,797/16,882 (10.64%) | +779 |
| adapter lines | 2,108/3,926 (53.69%) | 2,597/3,927 (66.13%) | +489 |

All 897 tests passed across 174 files. Both measurements include the same 667 production files. Matching unchanged source lines found 2,059 new hits and zero lost hits. All 19 changed executable lines ran, replacing four previously hit lines. Matching statement spans, function declarations and branch locations by aligned source coordinates found 2,630 newly hit statements, 545 functions and 2,837 branch outcomes. Edits can change mapping boundaries, so those counts exclude unmatched locations. The net column includes replacements and additions.

Framework gains were concentrated in API (+489 lines), Dashboard (+352) and models (+102). Module gains included Dashboard (+427), Content (+341), Media (+124), comments (+108), taxonomy (+41), notifications (+24), redirects (+19) and transfer (+16). Local storage gained two lines and Sanity storage gained 24.

### Session instrumentation

Two continuation runs passed their tests but failed coverage validation at the historical session decision. Both reported 81 hits and a negative implicit else count of −11. Direct role denial tests independently check that revoked, expired, unavailable and newly promoted sessions cannot dispatch requests, refresh cookies or reuse an earlier identity. Rejected machine credentials cannot borrow browser permissions.

A focused comparison selected the direct resolver 53 times and the identity fallback 20 times. V8 counted only the latter group at the next condition, yielding 21 and −1 for the outcomes. The middleware now selects the same promise and awaits it once before applying the same authorization predicate. The resolver split stayed 53 and 20, and the decision counts became 21 and 52. This is a measurement correction, not an additional access-control fix. No coverage data, thresholds, classifications or source maps were edited. The final unedited report passed both validators with 64 direct and 70 fallback resolutions, and 81 and 53 decision outcomes.

### Defects reproduced and corrected

- A pending Query Playground request could refill a cleared result cache after visibility changed. Cancelling it invalidates its eventual response. A focused Stryker run on `session.ts:79-86` detected 10 of 11 mutations. The survivor also cancels on first schema assignment, before normal workspace requests start. The earlier workflow result remains separate.
- A failed storage probe for a ready rendition was reported as failed cleanup. Reconciliation now distinguishes storage outage, missing object and deletion failure. Partial removal retains the journal until retry succeeds.
- An unsuccessful waveform request left its response body open. The client now cancels the body and preserves the preview error even if cancellation fails.
- Redirect writes compared a millisecond API token with a microsecond PostgreSQL timestamp. Matching at API precision and advancing by at least one millisecond allows the first edit and rejects stale writers. A fixed future timestamp forces this boundary. Only one competing scope write succeeds.
- Import reused the original draft version across new translations. The next write now uses the version returned by the previous one, both on creation and on update. PostgreSQL verifies three translations and a subsequent mixed insert and edit without publication.
- Duplicate locale rows and conflicting shared values returned HTTP 500. Both now return 400 before any document write. Errors identify the input row without echoing the supplied ID.

### Additional evidence and limits

- Content tests compare localized lookup and aggregate results across readers. Public output checks cover link visibility, media posters, declared rich text attributes, hidden headings and request budgets. PostgreSQL tests check that divergent hierarchies require a reference locale and that rejected merges leave both drafts intact.
- Management tests hold an active thumbnail read while 64 requests queue. Duplicates share work, overflow fails, failures drain and retries succeed. Other tests cover metadata changes, ranged downloads, versioned comments, presence, publication, trash, personal layouts and inbox isolation.
- Model and provider tests cover schema and extension rejection, lifecycle cleanup, local object consistency and bounded remote storage responses. Dashboard tests exercise navigation permissions, query planning, session persistence, hierarchy moves and media previews.
- Separate Chromium verification held a real autosave response during a later edit, rejected a save, retried it, reloaded the draft and simulated an uncertain write. It used the existing disposable starter Dashboard build with unchanged form and document view code. Browser execution contributes no V8 hits.

Frozen installation, dependency checks and the offline gate passed, including 687 offline tests. Focused runs without source aliases also passed. The implementing agent reviewed the diff and regression evidence. This technical review carries no independent human or external security approval.

### Remaining work

The critical 90% and core 80% milestones remain open. The inventory includes 1,151 unhit lines in the admin API, 334 in the Local API, 323 in the Dashboard client and 179 in the Media API. Prioritize remaining role and operation combinations, background transfer failures, localized writes, provider recovery and switching documents or locales during pending saves. Counts include mixed-purpose code and do not establish which decisions are security-critical.

## Operations and validation after PR #17

The reference is the PR #17 measurement integrated at `6bd4734`. The [domain inventory](coverage-operations.tsv) uses the same source scope and existing classifications. The core-or-unclassified group includes uncertain responsibilities. It cannot certify the core target. The report does not define a separate critical decision denominator.

### Defects and regression evidence

- Fast background transfers could lose their terminal progress report to throttling. One completion can now pass the throttle. A reauthorized export download retains its verified record count.
- A replaced private upload of the same size could import different records. Workers now check artifact identity, storage key, size and the queued SHA-256 digest before importing. Older jobs without a digest retain identity and size checks only.
- An unconfirmed upload cancellation through fetch could surface a generic request error. Both Dashboard transports now report an uncertain upload outcome when cancellation cannot be confirmed.
- Singleton mutations discarded write scope, allowing shared fields through localized edits. Shared edits also depended on an existing translation. The API now preserves scope, validates creation and updates, and permits parent-only writes. Identity lookup respects record visibility when the default translation is absent.
- Nested public selections returned incomplete computed values because only root projections fetched the dependencies. Each selected model now resolves its own inputs. PostgreSQL tests check exact results for one and many references, including restricted credentials.
- Schema defaults, document writes and ranges admitted invalid calendar values. They now reuse the checks for computed values, preserving leap days and fractional seconds.
- Fields declared with only `optionsFrom` lost their choices during compilation. Dynamic single and multiple choices now validate against the current sibling. Ambiguous multi-choice defaults fail at configuration time.

### Other behavioral checks

PostgreSQL scenarios exercise direct-upload claims and retries, owner isolation, transfer cleanup, editorial history, optimistic ordering across locales, rollback on invalid placements and disabled relationship sources. Public query tests cover hierarchy traversal, exact numeric filters, credential scopes, shared admission capacity and error attribution.

Dashboard tests cover concurrent representations, cache invalidation, stale request cancellation and denied navigation. The separate Chromium runner `tooling/maintainers/editor-navigation.mjs` used disposable bilingual drafts and the existing starter Dashboard bundle. It held responses through language changes, queued edits, failed navigation and a late read after leaving the document. Browser interactions do not contribute to source coverage. A PCM round trip checked stereo WAV bytes without qualifying external codecs.

Additional cases exercise stale translation reviews, locale replacement, editorial feeds, search references and session revocation across devices. A follow-up Local API regression exposed implicit defaulting before explicit locale validation. The tracked write now checks the supplied scope before defaulting. Ordinary unscoped updates retain their default locale.

Eleven targeted mutations were detected. They removed or weakened record visibility, key locale restrictions, computed source selection, URL credential rejection, stale feed cancellation, dynamic choices, unique defaults, calendar validation, explicit locale checks, artifact digest checks and terminal progress reporting. Changes were confined to an isolated copy. The implementer reviewed the actual diff and failure evidence. There was no independent human review or external security approval.
### Matched coverage

| Measure | PR #17 | Operations | Net hits |
| --- | ---: | ---: | ---: |
| global lines | 20,291/45,507 (44.59%) | 21,582/45,513 (47.42%) | +1,291 |
| global statements | 24,579/59,881 (41.05%) | 26,195/59,889 (43.74%) | +1,616 |
| global functions | 5,174/13,775 (37.56%) | 5,444/13,769 (39.54%) | +270 |
| global branches | 24,678/64,344 (38.35%) | 26,818/64,371 (41.66%) | +2,140 |
| behavior lines | 20,289/45,478 (44.61%) | 21,580/45,484 (47.45%) | +1,291 |
| core-or-unclassified lines | 14,255/22,390 (63.67%) | 15,021/22,402 (67.05%) | +766 |
| dashboard-logic lines | 1,700/3,095 (54.93%) | 1,907/3,089 (61.74%) | +207 |
| dashboard-included lines | 1,797/16,882 (10.64%) | 2,004/16,876 (11.87%) | +207 |
| adapter lines | 2,597/3,927 (66.13%) | 2,905/3,927 (73.98%) | +308 |

Matching uses unchanged source lines, spans and columns, including branch arm and function identity. Replaced locations are counted separately. No coverage counts, exclusions or classifications were changed.

| Counter | Matched gain | Matched loss | New hit / missed | Removed hit / missed |
| --- | ---: | ---: | ---: | ---: |
| lines | 1,254 | 0 | 61 / 0 | 24 / 31 |
| statements | 1,566 | 0 | 78 / 4 | 28 / 46 |
| functions | 270 | 0 | 5 / 1 | 5 / 7 |
| branches | 2,048 | 0 | 134 / 10 | 42 / 75 |

The integrated source run passed 973 tests. It exercised 61 of 61 changed executable lines. The global and behavioral reports use the same unedited JSON.

The measured implementation is `29da5b1`. The comparison covers the same 667 files as PR #17. The source run used disposable PostgreSQL and Redis. Frozen installation, dependency checks and the offline gate passed (736 tests) before the final scope correction. The final correction passed TypeScript, focused source tests and compiled checks. The hosted gate checks the complete PR head.

### Remaining gaps

The inventory still includes 843 unhit lines in the admin API, 244 in the Local API, 163 in the Dashboard client and 49 in the Media API. Further work includes filtered management lists, hierarchy relationships, provider failures and stateful editing. Separate critical and core targets remain open. The browser test used existing starter assets and does not qualify every Dashboard build.
