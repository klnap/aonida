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

## Management and lifecycle after PR #18

At `0ee76b1`, the source suite passed 1,058 tests across 207 files with disposable PostgreSQL and Redis. The [domain counts](coverage-management.tsv) and both coverage reports use the same unedited V8 output. The comparison uses the accepted PR #18 measurement at `29da5b1`. Its production sources match integrated `41b63d6`. The same 667 files, classifications, thresholds and instrumentation apply.

| Measure | PR #18 | Management | Net hits |
| --- | ---: | ---: | ---: |
| global lines | 21,582/45,513 (47.42%) | 22,448/45,543 (49.29%) | +866 |
| global statements | 26,195/59,889 (43.74%) | 27,379/59,922 (45.69%) | +1,184 |
| global functions | 5,444/13,769 (39.54%) | 5,692/13,772 (41.33%) | +248 |
| global branches | 26,818/64,371 (41.66%) | 28,158/64,414 (43.71%) | +1,340 |
| behavior lines | 21,580/45,484 (47.45%) | 22,446/45,514 (49.32%) | +866 |
| core-or-unclassified lines | 15,021/22,402 (67.05%) | 15,388/22,423 (68.63%) | +367 |
| dashboard-logic lines | 1,907/3,089 (61.74%) | 2,174/3,098 (70.17%) | +267 |
| dashboard-included lines | 2,004/16,876 (11.87%) | 2,271/16,885 (13.45%) | +267 |
| adapter lines | 2,905/3,927 (73.98%) | 3,132/3,927 (79.76%) | +227 |

| Counter | Matched gain | Matched loss | New hit / missed | Removed hit / missed |
| --- | ---: | ---: | ---: | ---: |
| lines | 815 | 0 | 82 / 10 | 31 / 31 |
| statements | 1,113 | 0 | 125 / 13 | 54 / 51 |
| functions | 235 | 0 | 26 / 0 | 13 / 10 |
| branches | 1,249 | 0 | 151 / 32 | 60 / 80 |

Source alignment compares matching locations independently of the net change. The change report counted 82 of 92 changed executable lines as hit. The remaining ten are in browser image processing. Chromium exercised that code separately. The combined core-or-unclassified bucket does not measure critical or core coverage separately.

Frozen installation, dependency checks and the offline gate passed (782 tests). A separate run against rebuilt packages at `710ee5c` passed 29 PostgreSQL tests across seven files. Technical review covered the diff, negative cases, persisted results and focused mutation failures. This carries no independent human or external security approval.

### Defects reproduced and corrected

- Nested generated amounts were materialized under a duplicated group path. Stored generated values also failed publication, recovery and reference analysis. Internal validation now accepts generated values at those boundaries. Create and update still reject supplied values. Shared and translated revision recovery, discard, published snapshots and retained reference warnings use real PostgreSQL.
- Translation exclusions stopped at the model registry or failed inside nested rows. The provider now receives only eligible text. Placeholder substitution preserves literal replacement sequences. Dashboard bootstrap accepts boolean translation metadata and rejects malformed policies.
- Editing a standalone unpublication could enqueue a second withdrawal. Adding an end to a publication now checks withdrawal authority for the owner. The rollback test reaches the PostgreSQL trigger and checks the mapped database failure. A separate denied retry leaves the failed execution intact.
- Discarding a hierarchy edit left draft metadata behind and kept the document marked modified. Recovery now restores the published node before rebuilding descendant paths.
- The Dashboard accepted successful access updates for another identity. Mismatched user, team and role receipts now leave the outcome unknown. Query recovery no longer overwrites a still-current workspace in an unreadable format.

### Additional behavior

- Management filters before pagination, rejects unauthorized projections after role changes, protects the default locale and keeps existing translations editable after policy rollback. Media tests cover raw upload validation, stale metadata and file preservation after rejected deletion.
- Publication windows exercise late starts, replacement end jobs, editorial overrides, stale review, retry after restored access and independent withdrawal. Taxonomy covers direct and subtree lookups by source locale and stage, divergent tree merges and retained trashed placements.
- History comparisons cover field scopes, row identities, relationship moves, block type changes, Rich Text runs and bounded values. Dashboard tests exercise persisted preferences, extension collisions, sign-in isolation and recovery. Preset tests cover version conflicts, group deletion, duplication and byte limits.
- Twelve targeted mutations were detected in isolated source copies. They removed change tracking, stale draft protection, schema protection, team identity validation, translation metadata support or preset version advancement. The other six changed the final CSV row count, daylight-saving fold, poster selection, nested generated input guard, group merge or conditional SQL update. The separate [Chromium runner](../../quality-gates.md) drove two real IndexedDB writers, preserved an unknown record format and verified editor recovery after reload with account, document, schema and locale isolation. It used the rebuilt modules and did not contribute to coverage.
- Two mounted Dashboard writers could erase each other's recent documents, outline state and favorites. Updates now read the latest saved preferences and keep unsaved changes in memory when storage fails. Separate mounted React checks in Chromium 160.0.8195.19 reproduced both losses and verified recovery after two rejected writes. These checks cover sequential writes in one browser context. Concurrent cross-tab transactions remain unverified.
- Mixed invalid role and membership changes leave all users unchanged. Direct replacement retains inherited permissions. The same signed-in manager gains and loses delegation with changing grants. Document hooks compose replacements before validation. Rejected updates leave revisions and published data intact. A failed removal rolls back trash and both queued jobs, then a retry commits both jobs once.
- CSV without a trailing line break could exceed the record limit by one. Sparse worksheets could pass inspection with a missing middle header. The parser now counts terminated and unterminated records consistently and checks all worksheet header positions.

### Cross-feature checks

The mixed-group regression reproduced disappearing translations, a generated value in exported JSON and lost shared children on re-import. JSON and XLSX now preserve both locales and shared data. The importing application regenerates derived values and rejects unknown or generated children before writing any rows. A separate PostgreSQL test interleaves a committed scope update between the redirect read and conditional write. The original two-request race may instead hit the earlier version check.

Chromium also reproduced an image crop taken from the opposite side when mirrored, plus transparent output at the bottom right corner. The [browser image runner](../../quality-gates.md) checks RGBA values after orientation, crop, mirror, contain and cover, and verifies mid-operation cancellation. All checks passed with the correction. No browser hits were merged into the V8 report.

HTML media rendering now reuses the already validated poster instead of resolving it twice. Tests also cover safe fallback, escaping and crop geometry. Scheduling tests check earlier instants for repeated local times and rejection of missing dates, half-hour gaps and invalid local input.

### Remaining gaps

The largest net gains include Dashboard logic (+267), API routes (+227), Content (+190), Localization (+59), Taxonomy (+37), Content Transfer (+33), Media (+25) and Auth (+20). The admin API still has 623 uncovered lines, Local API 214, authentication 130, Dashboard client 94 and Media API 48. Follow-up probes identified session revocation on rejected status changes, stale navigation after permission changes, missing saved-view warnings and duplicated query recovery slots. These remain outside this measurement.

### Collection query coverage integrity

The measurements at 1fdf2ef and 9325551 are invalid. The collection query guard in
`admin-api.ts` had implicit else counts of −2 and −3. Node 26.13.1 reproduces the
range error without workers, transforms or source maps. In an async function,
`plain ? undefined : await resolve()` extended the second arm's V8 range through
the next guard. With four plain denials and one localized success, V8 reported
one guard entry and four returns. The Istanbul converter subtracts the latter
from the former. Adding localized requests alone hid the negative count.

Keep the awaited arm first. The same four management security tests exercised
14 plain and seven localized queries. The guard changed from seven entries
and [5, 2] to 21 entries and [5, 16], matching the 16 continuations. Both arms
remain measured. This diagnostic is separate from integrated qualification.

The combined run at `fd897d4` passed 1,163 tests in 230 files. The collection
guard reported 5 denials and 58 continuations, but the report failed validation
at the rendition metadata guard in `packages/modules/media/api.ts` with
`[1, -1]`. Its global percentages are not accepted. The same standalone Node
reproduction with four image requests and one missing dimension showed that
the unexecuted audio/video arm extended into the image guard. Reversing the
ternary still reported seven guard entries for five stored images in the
four-test PostgreSQL subset. An explicit conditional inspection instead
reported five entries, one rejection and four successful deliveries. Both
inspection paths remain instrumented. The tests also verify staged cleanup. No counters or thresholds were edited.

## Recovery through the computation checks

The integrated source run at `1c9c354` passed 1,205 tests in 234 files with
PostgreSQL and Redis. This snapshot includes PRs #20–25 and predates the later
media, publication preview and configuration work. The offline run at
`29a2cc5` passed 855 tests in 145 files before the rendition guard correction.
The [domain counts](coverage-recovery.tsv) and behavioral report use the same
unedited source coverage file. Both validators passed. The baseline is the
accepted PR #19 measurement.

| Measure | PR #19 | Recovery | Net hits |
| --- | ---: | ---: | ---: |
| global lines | 22,448/45,543 (49.29%) | 23,541/45,674 (51.54%) | +1,093 |
| global statements | 27,379/59,922 (45.69%) | 28,841/60,080 (48%) | +1,462 |
| global functions | 5,692/13,772 (41.33%) | 5,975/13,811 (43.26%) | +283 |
| global branches | 28,158/64,414 (43.71%) | 30,235/64,531 (46.85%) | +2,077 |
| behavior lines | 22,446/45,514 (49.32%) | 23,539/45,645 (51.57%) | +1,093 |
| core-or-unclassified lines | 15,388/22,423 (68.63%) | 16,066/22,482 (71.46%) | +678 |
| dashboard-logic lines | 2,174/3,098 (70.17%) | 2,340/3,171 (73.79%) | +166 |
| dashboard-included lines | 2,271/16,885 (13.45%) | 2,437/16,958 (14.37%) | +166 |
| adapter lines | 3,132/3,927 (79.76%) | 3,368/3,926 (85.79%) | +236 |

The original comparison helper required identical file sets. Comparing the
union accounts for all 670 measured files. Three new Chromium harnesses for
preferences, workspace navigation and pointer dragging contributed 51 unhit
lines. They remain in the totals. Of 261 changed executable lines, 197 ran.
Browser-only checks receive no source hits.

| Location | Matched gain | Matched loss | Added or relocated, hit / missed | Removed or relocated, hit / missed |
| --- | ---: | ---: | ---: | ---: |
| Lines | 982 | 0 | 197 / 64 | 86 / 44 |
| Statements | 1,312 | 0 | 257 / 90 | 107 / 82 |
| Functions | 258 | 0 | 42 / 27 | 17 / 13 |
| Branches | 1,928 | 4 | 286 / 58 | 133 / 94 |

The four matched branch losses concern absent relationship schema context,
two exception fallbacks in publication validation, and storage adapters without
key enumeration. A separate path-based check over 89 files in auth, database,
execution, API, jobs and workflows rose from 7,454/9,643 to 7,802/9,656 lines.
This proxy does not establish coverage of every critical operation.

The earlier `abacbd1` run passed 1,184 tests but had the same negative media
counter as `fd897d4`. Both reports remain invalid. At `1c9c354` the rendition
guard recorded one rejection and seven continuations. All counters passed
nonnegative integer checks. Positive V8 invocation counts can still include
requests that threw earlier in a basic block. In a separate set of 18 invalid
collection requests, 11 failed before locale selection and seven continued.
V8 attributed all 18 to the downstream guard. The earlier 58 reported
continuations therefore include 11 earlier exits. No values were adjusted.

Regression scenarios cover current session grants, draft and revision identity,
transactional restoration, transfer scope, expired private files, worker drain,
retry history, publication failures and relationship visibility. At `3db8e9f`,
nine targeted mutations failed the expected assertions across worker ownership,
drain and retry budgets, transfer persistence, stream cancellation, expiry,
retry history and terminal publication failure. Initial module-loading failures
were excluded. The feature freeze and release blockers remain in effect.

## Serial integration through PR #37

At `fffe81c`, the offline gates passed 893 tests. The integrated source run
passed 1,275 tests in 243 files. Both coverage validators and the raw integer
counter check passed. The [domain inventory](coverage-consolidated.tsv)
includes all 670 measured files. No files dropped out since PR #19. The
three additional browser harness files remain in the denominator.

| Measure | PR #19 | PR #37 | Net hits |
| --- | ---: | ---: | ---: |
| global lines | 22,448/45,543 (49.29%) | 23,779/45,715 (52.02%) | +1,331 |
| global statements | 27,379/59,922 (45.69%) | 29,184/60,134 (48.53%) | +1,805 |
| global functions | 5,692/13,772 (41.33%) | 6,014/13,819 (43.52%) | +322 |
| global branches | 28,158/64,414 (43.71%) | 30,699/64,600 (47.52%) | +2,541 |
| behavior lines | 22,446/45,514 (49.32%) | 23,777/45,686 (52.04%) | +1,331 |
| core-or-unclassified lines | 15,388/22,423 (68.63%) | 16,241/22,507 (72.16%) | +853 |
| dashboard-logic lines | 2,174/3,098 (70.17%) | 2,361/3,187 (74.08%) | +187 |
| dashboard-included lines | 2,271/16,885 (13.45%) | 2,458/16,974 (14.48%) | +187 |

Relative to PR #19, matched locations gained 1,173 lines, 1,587 statements,
286 functions and 2,288 branches. There were no matched line or function
losses. Two statements and two branches in release execution lost hits after
the draft-only guard moved earlier. One conditional branch in the Local API
also lost a hit. New and removed locations account for the difference between
matched and net results. The 89-file critical-path proxy reached 7,868/9,662
lines. Core includes unclassified files. Both targets remain open.

The changed-line inventory against `b5b804bd` reports 284/351. Against
`38719ef` immediately before PR #27, 87/90 changed executable lines ran.
The three gaps involved private artifact ownership and compensation. Subsequent
tests for these paths are outside this measurement.

The integrated fixes cover publication intent and recovery, profile validation,
query planning, Dashboard cancellation and resource identity, transfer metadata
authorization, failed key rotation and private storage identity. Key rotation
compensation still requires database availability. Storage objects whose keys
were never returned or persisted require reconciliation.
