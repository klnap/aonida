# Stage 15.5 engineering checkpoint

15.5.1 approved. Research retained outside the repository in ~/aonida1551.
The owner authorized engineering continuation. [F8](cache-audit/f8.md) remains failed.
[Outstanding qualification](outstanding-qualification.md) and release restrictions remain in force.

15.5.2 absolute deadline enforcement covers browser session routes, actor resolution and revalidation.
PostgreSQL 18 disposable integration passed all 12 authentication email tests, including
an inconsistent future expiry after 24 hours, passive reads, activity and rotation.

The interrupted implementation stopped during universal version and Dashboard save
work. The sections below record the continuation through 15.5.8. Standalone
Broadcasting, WebSockets and LISTEN/NOTIFY remain outside this implementation.

## 15.5.3 parent versions

Plain documents now use the same parent version as draft and revision models.
The existing schema planner emits one additive column for a legacy plain table.
Apply the generated owner migration before using the updated runtime.
Local atomic commands lock the current row directly. Management rejects the atomic flag.
Media removal is an identity-based command with reference checks under lock.
Focused PostgreSQL checks passed for the four lifecycle combinations, upgrade with
an existing row, competing saves, stale validators, cache invalidation and media removal.

## 15.5.3 disjoint patches

Native0002_content adds one evidence row per participating document. An explicit
Local API mergeDisjoint patch records the last version per touched schema path and
locale in the parent update statement. Repeated autosaves replace the same keys.
Groups use child paths. Rich text and replacement collections use whole fields.
The map grows with distinct field and locale keys, independently of edit count.
A strict write creates a gap. The next tracked edit starts a new continuous range.
Stale merges check both requested and generated paths. No field values are stored.
PostgreSQL regressions cover fresh and incremental owner migration, gap rejection,
overlap, independent fields, locale separation and shared collisions.

## 15.5.4 server fencing

Native0003_content keys a leased field by model, document and scoped schema path.
Acquisition and writes share the document integrity lock. A random fence binds a grant
to the authenticated session and tab for 60 seconds. Renewal requires a live fence.
Dashboard coordination checks current grants and locks session and access rows.
A save derives touched paths from the patch and validates fences inside its transaction.
Structural mutations conservatively require the whole document to be free.
PostgreSQL tests cover competing tabs, hidden foreign fences, expired renewal,
stale release, takeover, atomic exclusion and a valid fenced save.
A failed conditional save retains the original fence for a valid retry.

## 15.5.5–6 editing demand

Forms and Batch Editing acquire on changes and use the same field fences at save.
One queue per active scope serializes requests. A timer uses half the remaining
server lease duration. Hidden tabs defer renewal until visible. Closing or clearing
the edit releases the lease. A failed renewal requires review before another save.
The document view has no background collaboration interval.

Simulated timing recorded zero calls over two idle minutes, one acquire for 20
same-field requests, one renewal after 30 seconds, zero calls in a hidden minute,
one foreground renewal, one release and zero calls over two closed minutes.
The PostgreSQL Dashboard client scenario exercised two authenticated sessions.
These checks do not qualify browser rendering, production costs or network failure recovery.

## 15.5.7 activity and avatars

Authenticated bootstrap includes the viewer and up to 99 other active accounts,
ordered by the latest available session activity. Supervisors with the protected
administrator grant can see the workspace. Other users see shared team members.
No independent requests refresh activity. Session removal can remove the last timestamp.
The drawer distinguishes activity within five minutes from older activity.

Native0002_auth stores an opaque avatar ID and provider reference. The server
uses the existing normalized square crop and thumbnail encoder once per upload.
Storage must explicitly attest private, durable operation. The Dashboard accepts
JPEG or PNG up to 5 MiB. Delivery checks membership and sends no-store responses.
Replacement compares the previous ID and deletes displaced objects. Failed storage
cleanup or an uncertain database commit requires provider reconciliation.
Tests cover upload, stale replacement, removal, invalid content, private delivery,
anonymous denial and exclusion of users outside a shared team.

## 15.5.8 exchange measurements

Disposable PostgreSQL 18.7 with pg_stat_statements, one administrator, one
localized Categories document. The opt-in editing-cost test counts top-level
statements including transaction control, excluding the observer. Run with
AONIDA_MEASURE_EDITING=1 and a disposable admin URL, using vp test --silent=false.

| Exchange | Before consolidation | After |
| --- | ---: | ---: |
| Bootstrap | 6 | 6 |
| Acquire | 22 | 17 |
| Renew | 22 | 17 |
| Autosave | 52 | 47 |
| Separate release after save | 22 | 0 |
| Strict save without a lease | 44 | 44 |

The session query locks the protected administrator grant directly. Role actors
still resolve effective grants with transaction locks. Successful form and grid
saves consume presented fences in the guard statement. Cancellation still releases
explicitly. An acquire, renewal and save use three HTTP requests and 81 statements,
down from four requests and 118. No additional workers, pools or services.
This sample does not establish a production throughput or latency bound.

## 15.5.8 qualification record

The local offline campaign passed 1,091 tests with four failures. PostgreSQL 18.7
passed 475 tests with 16 failures and one opt-in measurement skipped. All failed
suites passed on focused reruns after aligning fixtures with current session queries,
parent versions and transaction methods and finishing the workspace build.
The opt-in measurement ran separately against a disposable cluster with statement
statistics. The dependency audit passed. These are aggregate results across runs.

Before deployment, verify real browser behavior across roles, session revocation
during editing, interrupted networks, multi-instance load and private avatar storage
reconciliation. Carry forward the outstanding security and recovery work and the
failed F8 gate. No production, release or public deployment approval follows.
