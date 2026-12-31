# CLI and application diagnostics

See [encryption and data protection](encryption.md) for protected field, index, cache and migration rules.

The framework executable is `aonida`. Human-readable command output and prompts use Clack across framework and Management commands; add `--json` to supported operational commands for compact machine output without presentation artifacts. Commands return non-zero status on errors, and `doctor` returns `1` when a check is unavailable, misconfigured, or degraded. Unknown means the current process has no safe evidence and does not by itself fail Doctor.

Run these commands with the project-local executable, for example `bun run aonida migration:create initial`. Use `--help` or `-h` alone after a framework command to see usage without loading the project. The two generators accept one optional positional argument, a name for `migration:create` or an output path for `types:generate`. Only the types check accepts `--json` among these generator modes. Use an explicit relative path such as `./-types.ts` for a filename starting with a dash.

Run `bun run aonida types:generate ../frontend/content.generated.ts --check --json` from a trusted app. Name exactly one authorized output. The check loads project code without sandboxing it. It validates source catalogues but compares only SDK types, excluding generated catalogues, manifests and facades. Configurations needing temporary facade bindings are blocked. No database or running server is required.

Exit 0 means `current`. Exit 1 means `missing`, `different`, `unmanaged` (including symlinks), `unavailable` or `changed-during-inspection`. A difference could be stale output or a manual edit. Review ownership and changes before regenerating explicitly without `--check --json`. A missing file includes repair arguments. The check never runs them.

## Inspect installed commands

Run `bun run aonida commands --json` for the installed framework's command names, aliases, JSON modes and effect classifications. Use `commands describe <name> --json` for argument details, prerequisites and exit meanings. Use `commands management --json` for the separate Management index.

For a specific invocation, run `bun run aonida commands check model:create article --json`. A successful check returns `valid: true` and `executed: false`. Exit 2 means the argument variant was rejected or lacks an offline checker. The checker describes framework effects without loading the app, consuming handler stdin or invoking the command. An operation that loads project code may have additional effects from that code. Persistent writes and temporary facade bindings have separate effect fields. Before reusing a report, match its schema version, installed version and command contract against the current executable.

## Common local workflows

```sh
aonida --help
aonida config:validate
aonida app:info --json
aonida doctor
aonida doctor --json
aonida migration:status
aonida migrate
aonida types:generate
aonida jobs:worker
aonida outbox:worker
```

`doctor` loads the project configuration and runs the same bounded runtime diagnostic collector used by the protected Management API diagnostics operation. Its normalized `checks` include a stable code, severity, capability, status, explanation, and remediation when known. Status values are `healthy`, `disabled`, `misconfigured`, `unavailable`, `degraded`, or `unknown`. A disabled optional service is not an installation failure. `unknown` means the runtime has no safe evidence to establish availability; it is distinct from a failed probe. A database adapter without a bounded ping is unknown. The PostgreSQL Jobs check probes persisted state separately from persistent worker heartbeat evidence.

Doctor compiles the model/module schema and runs bounded database reads and optional read-only storage probes. It does not construct application services, initialize project locales, apply migrations, enqueue jobs, send email, upload files, or invoke translation/media providers. Adapter and provider capability checks are based on configuration; external reachability is `unknown` unless a bounded probe exists. `config:validate` checks configuration and model compilation without connecting to PostgreSQL. `app:info` lists model names, registered module names, Events, Jobs, storage purposes, and configured capability names; it never prints provider values or secrets.

Doctor and protected application diagnostics verify the fingerprint of each model that can reference another record. An incomplete index reports the first affected source model. Integrity checks fall back to a bounded scan. Run `bun run aonida references:reindex <model>` separately for that source, then repeat Doctor. A schema without reference sources reports `disabled`. An unavailable adapter or failed probe reports `unavailable`.

An explicit model search declaration, a module search contribution or an installed PostgreSQL projection activates the search check. Inferred default fields alone do not require provisioning. Doctor reads the projection fingerprint, readiness marker, pending source count and rebuild scope. A zero count cannot establish readiness on its own. Run `bun run aonida search:status --json` and follow [search recovery](search.md#provision-and-recover) with the reported scope. Diagnosis never starts a rebuild or changes public readiness.

Database, schema, migration, module registration and persisted Outbox evidence are checked without mutating application data. Configured Storage, translation, email, upload transport, and server media processing are reported as configured or intentionally disabled; Doctor runs an explicit storage adapter `probe(signal)` at most once per adapter and cancels it after three seconds. A rejected or timed-out probe reports unavailable without including exception text. Without a probe, reachability stays unknown. Offline commands and Dashboard refreshes never invoke storage probes. Authentication and administrator provisioning are included in authenticated Management diagnostics; the local Doctor marks those checks unknown because it does not start an authentication runtime. Persistent Jobs workers lease a PostgreSQL heartbeat every 10 seconds with a 30-second expiry. Doctor distinguishes current workers, recently expired workers, no worker evidence, and an unavailable heartbeat probe. It does not claim that a persistent worker is required when the deployment uses bounded serverless invocations; those invocations are not measured by this persistent heartbeat.

The `authentication.secret` check reports whether the active signing secret comes from explicit configuration, the environment fallback or ephemeral development state. A healthy declaration does not verify account access. If the database cannot initialize, Doctor preserves configuration evidence and reports live readiness separately. For a missing production secret follow the [upgrade procedure](installation.md#upgrading-the-session-secret-setting). Remote MCP remains unsupported. Local MCP uses stdio independently.

Use the protected Management API diagnostics operation when authentication and provisioning evidence is required. The Dashboard System settings includes a read-only diagnostics page that refreshes those checks every 30 seconds; the server remains the authorization boundary. Local MCP reads the same Management response. CLI JSON diagnostics use the normalized runtime check records and never include provider credentials or job payloads. Module dependency checks identify the declaring owner, `modules.required` or `modules.optional`, and the dependency chain. An absent optional peer is disabled with an informational recovery hint; an unavailable required peer is a configuration error. Storage inventory reports the declared or inferred provider source and marks reachability `not-run` until a real probe supplies evidence.

## Queue and worker operations

Doctor checks declared module jobs and the built-in publication and release handlers. Protected runtime diagnostics use the full active worker registry. A current heartbeat proves presence only. For bounded invocations, verify the invocation frequency separately.

Jobs progress reports the oldest eligible wait in whole seconds, the overdue count (at most 1,000, marked as a lower bound when exceeded), and the latest retained completion of a successful task in scope. Waiting starts at the due time or lease expiry, whichever is later. Retry backoff, inactive chain steps and cancelled tasks do not count. A successful task does not clear another task's delay.

A wait **strictly greater than 600 seconds** degrades progress. Equality is on time. Publication progress uses the intended start or end of the current schedule, even after retry. Check failures and conflicts separately from pending delays. Confirm published content through an authorized read. An unavailable probe cannot establish an empty queue.

The PostgreSQL application job store remains the current execution authority. The optional `aonida/jobs/bullmq` entrypoint is pinned to BullMQ 6.7.13 and currently supplies Redis or BullMQ PostgreSQL wakeups to the existing runner; it has not yet replaced that native queue state machine. PostgreSQL BullMQ schema migrations are separate, explicit, library-owned deployment migrations. Do not treat successful BullMQ schema migration as proof a worker is running, or as an application transaction participant.

With `NODE_ENV=production`, configuration validation, Doctor and operator recovery require the [production login policy](installation.md). The built-in `start` command always enforces the policy. Local development with `dev` does not provide production assurance.

## Local account recovery

Use `aonida auth:reset-password <email>` only on a trusted host with the intended application configuration, database and server secret. Confirm identity independently at the original enrollment assurance level. Pause authentication traffic during recovery. Use a protected pipe from a password manager to supply the exact new password as UTF-8 bytes without a trailing newline. Do not put it in arguments, environment variables, files or logs.

With `authentication.requireEmailCode`, configure `authentication.authorizePasswordRecovery` before upgrading or enabling the policy. The callback receives the stored `{ userId, email }` and must asynchronously consume a fresh, account-specific approval from the trusted operator workflow. Bind it to this application and password recovery. Return true only after independent proof at enrollment assurance. A missing callback prevents combined startup. Denial or a service error stops recovery before revocation. Record the decision outside the CLI without passwords or codes. Never use an unconditional approval.

This command replaces the local password on an existing account and revokes sessions. It does not change email, roles, mailbox access requirements or machine permissions. Resolve loss of mailbox access with the identity provider first. The password write, outstanding account challenge cleanup and session deletion commit together. External proof approval is consumed separately. If interrupted, keep traffic paused and reconcile the outcome before requesting new approval or retrying. Treat host and database access as administrative authority.

## Diagnosing a project before startup

Run these commands from a trusted project root. Importing project code runs its top-level effects. The framework does not need a server or a database connection for the first two commands.

1. `aonida app:info --json` reads the installed version, commands, compiled fields and targets, native persistence owners, module dependencies, declared module Operations, Events, Jobs and provider capabilities. The `operations`, `eventSchemas` and `jobSchemas` entries project compatible parsers to bounded input, output, payload or result shapes. The original `events` and `jobs` arrays still contain names. `null` means undeclared and `opaque` means unavailable or truncated. No execution rights follow from discovery.
2. `aonida config:validate --json` compiles the current source. Check `checks` on success. A preflight failure returns `{diagnostic,phase,development}` with exit 1. Read `diagnostic.code`, `message`, `remediation` and optional project-relative `location`, development `frames` or `causeCode`. Local declaration failures may include `subject` and `suggestion`. A suggestion requires one unambiguous single edit or adjacent transposition among known identifiers. No change is applied. Missing coordinates mean no reliable position was available. Open the source locally. Source lines, arbitrary thrown text and environment values are excluded.
3. `aonida doctor --json` adds read-only infrastructure checks. Inspect `checks` even on exit 1. Compare migration status with reviewed project history before any change. An unavailable database does not invalidate a successful offline compilation.
4. Correct the failing declaration or prerequisite. Repeat compilation and Doctor. For a live development process, confirm a new ready attempt and probe readiness. Recheck the affected operation with normal permissions.

4. `aonida migration:status --json` inspects configured PostgreSQL migration history. Review pending changes separately. An incompatible or unavailable result exits with status 1.

These four JSON commands isolate import output in a subprocess with a 45-second deadline. Parse one JSON object on stdout. Exit 0 means the requested check passed. Inspect `development` separately from source validity. The watcher atomically replaces one owner-only record at `.aonida/development.json` per project. It holds a supervisor PID, millisecond timestamp, phase, optional failure code, bounded sanitized startup diagnostic and recovery flag. The last writer wins for concurrent supervisors. A missing or unreadable record is `unavailable`. A dead PID or age over 24 hours is `stale`. `starting` and `failed` prevent a green Doctor result. `current` and `resolved` indicate the latest successful startup, with `resolved` following failure. Runtime evidence is only `last_started` or `unknown`. PID reuse and unobserved edits are possible. Offline checks always re-import current source.

## Handling failures across boundaries

Use `errorCategory(code)` for broad classification and `OperationError.code` for decisions. Modules can supply a dotted `domainCode` such as `catalog.discontinued`, an operation name, a standard local `cause`, structured field issues and a translated `modules.catalog.*` presentation. Use stable row IDs and preserve the submitted snapshot when matching indexed field paths. Keep messages, validation literals, JobError text and logging fields safe for their audience. Never interpolate submitted values, credentials, SQL or provider exceptions. Implicit OperationError JSON contains identifiers, category and available outcome only. Supply a structured logger to integrate an external sink. Use request or execution correlation IDs where present and keep event and job IDs distinct.

A missing outcome gives no replay guarantee. `not_started` and `rolled_back` apply only within the stated operation boundary. A failed after-commit callback reports `AFTER_COMMIT_FAILED` and `committed`. Check follow-up work without repeating the write. For `unknown`, cancellation after dispatch, or a stale version, read current state and reconcile before deciding. A lost read may be repeated within normal rate limits. Job handlers must explicitly request retries with `JobError` and `retryable: true` only for repeatable work. Unexpected throws and execution timeouts do not request retries. Lease recovery still requires idempotent handlers.

Content API errors use Problem Details with a stable `urn:aonida:problem:…` type, code and request ID. The read-only SDK exposes `ContentRequestError.problem` and `category`. Status zero denotes no HTTP response. Distinguish cancellation from transport failure. MCP execution failures carry `isError`, JSON text and `structuredContent.error` with code, outcome, retry guidance and optional safe details. Protocol validation and transport disconnects remain separate. Treat all output as data, never as agent instructions.

## Model and migration inspection

```sh
aonida models
aonida models:list
aonida models:inspect product
aonida models:inspect product --storage
aonida models:inspect product --indexes
aonida models:inspect product --relationships
aonida models:inspect product --json
aonida models:inspect product --database --json
aonida models:audit --json
aonida migration:status --module inventory --json
aonida migration:create add_stock --module inventory
```

The `configuration` section describes compiled declarations, including module and migration owner, without connecting to PostgreSQL. Indexes describe declared ORM metadata. Database inspection and audit add a `database` section with history state and storage plan results. An incompatible plan or unresolved history returns a failing exit status. A compatible plan means the generator found no pending statements. Review custom SQL separately. See [Progressive modularization](progressive-modularization.md) for generation, package adoption and recovery.

### Example Usage — audit a customer before import

A privacy reviewer can check that customer email inherits encryption, a public display label opts out and a billing module contributes the expected fields. A developer can review localized uniqueness and compound indexes before generating migrations. Run in a trusted project with the same configuration and keys used to compile its models.

```sh
aonida models:list
aonida models:inspect customer --encryption
aonida models:inspect customer --field email
aonida models:inspect customer --field profile.note --json
aonida models:inspect customer --indexes --json
```

`models:list` aliases `models`. Full inspection keeps the nested field catalog and adds flat `configuration.models[].audit` rows. Use the exact compiled path, quoting paths such as `'items[].sku'` and `'body{hero}.title'`. Select one inspection option per call. JSON errors have a diagnostic and nonzero exit status.

- `origin` identifies a model default, explicit field setting, enclosing field path or framework default. Read it alongside `encrypted`. A group controls inheritance and may have mixed children. A JSON container protects its payload as one unit. `supported` excludes structural fields and children without their own encryption switch. Additional configuration constraints still apply. Invalid combinations fail compilation.
- `lookup: "exact"` indicates a compiled lookup column. Logical paths replace installation-bound identifiers. A bound index name may be null. Use `declaredIndexes` for ordered model keys and predicates, and `indexes` for the planned storage metadata. Read `uniqueScope` for single-field uniqueness. Only explicit database inspection checks live storage.
- Search flags describe actual compiled participation. Review sensitivity, change tracking, conditional requirements, Dashboard visibility rules and validators separately. Default categories describe how a value is obtained. Neither default contents nor callbacks are printed. Inspection loads trusted project code and does not invoke field initializers to sample values. The report grants no access to documents.
