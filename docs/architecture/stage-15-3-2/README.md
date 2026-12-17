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

## Limits and next gaps

The first integrated run was rejected. At `packages/aonida/src/api/admin-api.ts:336` the V8 converter inferred a negative implicit else count from 56 condition hits and 60 body hits after the two asynchronous session resolution paths. Additional denial tests independently assert 403, no cookie refresh and no dispatch for unavailable sessions and concurrent promotion, including personal routes. The final unedited report passed validation. Execution frequencies here remain unreliable. The two outcomes are protected by request assertions. No counter, threshold or source map was patched.

Priority gaps remain in computed relationship visibility and locale access (`local-api.ts:94-104`), thumbnail queue saturation and coalescing (`admin-api.ts:62-89`), unavailable rendition objects and cleanup failures (`modules/media/api.ts:90-127`), and stateful editing in `model-form.tsx` and `document-view.tsx`. These need realistic multi-actor, storage and interaction scenarios. Critical 90% and core 80% remain open. Dashboard groups include mixed presentation. Group rows overlap and must not be summed.
