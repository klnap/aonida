# Dashboard navigation attribution

[Historical F8](f8.md) recorded browser starts and independent database-wide statement deltas through UI readiness. The five built detail windows were 54, 80, 94, 87 and 100. **87 is the median window, not a sum of completed requests.** No historical per-request SQL trace exists. The other medians were 40 for list and 27 for revisit.

## Reproduction

Replayed the F8 article fixture in Chromium on loopback with the original installed Dashboard, disposable PostgreSQL cloned from the browser template and the same login, list, detail and revisit actions. Compared development and the production client served by `dev --built`. Counted starts, abort signals, fetch outcomes, server completions and PostgreSQL driver calls by async request context. No SQL parameters were needed. Private diagnostic runs under `~/aonida154trace` use `dev2` and `prod` before, `fixed` and `finalprod` after, plus `rebuilt` for the rebuilt client. Exclude startup reload and rate-limited setup attempts. Timings with instrumentation are diagnostic only.

In both development revisits, in order:

1. `useEditorPresence` cleanup in `models/views/document-view.tsx` sends DELETE for the old editor client. This mutation completed. The separate presence GET uses `['dashboard', 'editor-presence', model, documentId]`.
2. `PerspectivesControl` in `dashboard/components/data-table.tsx` mounts and calls `DashboardClient.getTablePerspectives`. Cleanup aborts the first GET after 8 or 7 ms. Browser fetch rejects with AbortError. Both requests reached the server and each ran all ten statements.
3. Development StrictMode replays the effect. The replacement GET to `/api/admin/perspectives/content.collection.article` returns 200. This is the third start. There is **no TanStack query key** for either GET. The effect depends on client and table ID, and the component key includes table ID, actor and schema. The collection query stayed fresh within its 20-second stale time. No document list refetch occurred on revisit.

The built client sent DELETE and one GET. Deferring perspective dispatch by one microtask lets cleanup suppress a discarded mount while preserving cancellation and ignoring late responses. The patched development revisit used two starts and 27 statements versus three and 37. The built revisit remained two and 27. The original D7T failure stands. Development also replayed the initial collection read and comments in the trace. These were absent as duplicates in the built client. Keep query cancellation enabled.

## Completed built request costs before fixes

Paths relative to `/api/admin` except the session endpoint. D means `models/article/documents/:id`. Auth counts identity and session checks. Access counts role, team and account policy statements. Content includes counts, parent reads and joined parent/locale retrieval. Locale counts standalone locale and translation statements. Metadata includes project settings, perspectives and schedule data. Other includes transaction boundaries, comments and presence operations. **Relationship resolution and cache validation were each zero on every row** in this fixture. These private routes did not validate shared Content entries.

| View and endpoint | Auth | Access | Content | Locale | Metadata | Other | SQL |
|---|---:|---:|---:|---:|---:|---:|---:|
| List GET /api/auth/get-session | 5 | 0 | 0 | 0 | 0 | 0 | 5 |
| List GET models/article/documents | 4 | 3 | 5 | 4 | 5 | 4 | 25 |
| List GET perspectives/content.collection.article | 4 | 3 | 0 | 0 | 1 | 2 | 10 |
| Detail GET D | 4 | 3 | 10 | 8 | 9 | 2 | 36 |
| Detail GET D/comments | 4 | 3 | 1 | 0 | 1 | 5 | 14 |
| Detail GET D/presence | 4 | 3 | 2 | 1 | 4 | 4 | 18 |
| Detail POST D/presence | 4 | 3 | 2 | 1 | 4 | 4 | 18 |
| Detail GET management/v1/publication-schedules | 4 | 6 | 0 | 0 | 1 | 4 | 15 |
| Revisit DELETE D/presence | 4 | 3 | 2 | 1 | 4 | 3 | 17 |
| Revisit GET perspectives/content.collection.article | 4 | 3 | 0 | 0 | 1 | 2 | 10 |

Typical completed totals were **40 / 101 / 27**. The first list in the built trace and the rebuilt client used 41 because the rate limiter also deleted expired rows. In the two built attribution runs, detail windows captured 85 and 101. In the first, the form was ready before both presence responses and schedules finished. Calls can fall between windows or into the next one. Assigning the historical 14-call difference to comments solely because comments cost 14 would be unsupported.

## Repeated work and scope

- First trusted activity invokes the session check in `dashboard/app/dashboard.tsx` with a ten-second throttle. Five calls cover rate-limit read/write, session touch, session and user reads. Each admin request separately validates session, user, administrator and active session, then reads account, effective roles and teams in a repeatable-read transaction. The schedules route checks manage-any authority separately before selecting creator scope. Preserve all those checks across request and authorization boundaries.
- The list uses set-based locale, translation count and lifecycle queries. No per-row N+1 was demonstrated. A single article fixture cannot exclude one for other shapes. Presence GET reads active editors and cleans expired rows, POST heartbeats and cleans, DELETE removes this client. Each validates document visibility.
- Detail assembled translations, the selected document, selected lifecycle and the localization workspace. Translation lookup also computed an unused default lifecycle. Skipping that optional calculation removed one settings read, two parent and two locale reads. The built replay counted **31** for D and **96** for the five completed requests. The rebuilt client recorded 73 by UI readiness and the same 96 through completion. The selected lifecycle can differ from the default. Keep the requested locale, permissions, workspace version checks and standalone translations response. Remaining settings and snapshot reads span independent operations. No cross-operation memoization was introduced.

For regression checks, capture starts and completions separately, wait for the pending requests after UI readiness and assert one perspective GET per revisit in both clients. Check that switching actor or table retires the previous effect. Compare the selected lifecycle with the explicit locale result in the Dashboard collections PostgreSQL test.
