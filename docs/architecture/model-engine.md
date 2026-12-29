# Model Engine decisions

Scope approved for Framework Foundation and Model Engine on base `75817349`. Keep one logical compiler, one registry and one PostgreSQL mapping. Preserve existing grant checks, paths, history and wire identities. Use the [field inventory](../aonida/field-inventory.md) for all 99 factories, including presentation variants. Use [migration review](../aonida/migrations.md) before applying any physical change.

## Declaration decisions

Unless marked inherited, an omitted option is local, absent and has no implicit migration or Dashboard effect. Literal keys survive declaration inference. The same rules apply to directly registered and packaged models. An enabled operation still requires permission.

| Option and decision | Type, default and applicability | Execution and type effect | Persistence, migration and Dashboard |
| --- | --- | --- | --- |
| name · accepted | Required literal string | Stable id for operations, grants, routes and inferred keys | Derives table and TypeID prefix. Preserve old kebab names. A rename requires explicit migration |
| fields → schema · renamed | Required keyed field map | Compiles once into named fields. Keys drive documents | Columns, links and editors follow field capabilities. Keep keys when extracting |
| singleton · consolidated | Boolean, false, local only | One logical document, no collection creation, duplication or deletion | Unique logical root, many locale rows. Check cardinality before conversion. Single editor |
| technical · accepted | Boolean, false | Opt out of editorial inheritance, reject editorial capabilities | No translation or history storage. Never infer from module membership |
| timestamps and audit · deferred | System managed, always present | Creation and update metadata underpin ordering and concurrency | Existing columns and audit paths remain mandatory. No ineffective switch |
| localization · accepted | Inherited boolean or document, field, none. Default document | True means document, false means none. Field selects mixed scopes | Translation tables and locale controls depend on scope. Moving data between scopes requires migration |
| lifecycle · accepted | Inherited actions, drafts, revisions. Both capabilities off | Merge actions per key. Explicit booleans replace capability settings. Autosave belongs to drafts, retention to revisions.max | History independent of publication. Review snapshots before disabling. Dashboard gates actions |
| publicationCompleteness · accepted | all-locales or started-locales, localized drafts only | Enforces publication checks across affected locales | No new storage. Publication feedback |
| validate · accepted | Zod schema or contextual factory | Async candidate checks after field projection, never grants access | No storage rewrite from validation callbacks. Path diagnostics |
| indexes · accepted | Array of model indexes | Declared field paths and ordering | Explicit DDL. Review duplicates before uniqueness. No implicit public filters |
| tableName, idPrefix · accepted | Optional strings | Stable physical and document identities | Changing either needs migration review, including existing links |
| migrations · accepted | Directory string or file URL | Explicit model history takes precedence over module history | Ordinary extraction keeps application history. Adding an owner manifest is an explicit migration decision |
| encrypted · accepted | Boolean with configured encryption | Protected field defaults and restricted projections | Review key provisioning, indexes and backfill. No plaintext in schema output |
| access · accepted | Record rules per operation | Conditions further restrict grants | Query and action visibility. No new columns |
| content · accepted | Object with public boolean, private by default | Public projection also requires field opt-in | No automatic exposure from registration |
| search · accepted | Weighted fields or false | Index eligibility, permission filtered | Rebuild derived representations after changes. Search controls separate |
| upload · module-owned | Boolean or MIME and size limits. Collections only | Files integration excludes localization and history | Preserve asset keys and Media editor |
| hierarchy, path · accepted | true and slug or path mode. Full paths require hierarchy | Parent and routing checks on ordinary collections | Hierarchy storage and tree controls. Verify existing paths |
| orderable · accepted | true on ordinary collections | Runtime ranking scopes | Separate rankings and Dashboard ordering. manualOrderField remains internal for old records |
| dashboard, label, labels, description · presentation-owned | Layout, localized copy and labels | Normalize layout for the Dashboard | No effect on identity, authorization or schema DDL |
| allowExtensions · accepted | Optional module allowlist | Restricts third-party contributions. Application composition is trusted | Owner reviews additive fields and data retention before removal |
| hooks · module-owned | Explicit module registrations | Transaction and post-commit boundaries stay with the operation | Never derive permission from hook registration |
| rules, publishing, admin, id · removed from authoring | Rejected | Use validate, lifecycle.drafts, dashboard and name | No automatic physical changes |

## Ownership and execution

A model can start in `Config.models` and move to `Module.models`. Both paths use the same registry, logical compiler, PostgreSQL mapping, authorization and HTTP contracts. Keep the name, table mapping, TypeID prefix, field keys, access policy, effective defaults and migration owner stable. See the [application examples](../aonida/model-engine.md).

- The registry applies defaults to active and retained models. Technical records and uploads skip editorial inheritance. Auth sessions have dedicated storage. Omitting database configuration allows offline declarations. Opening an instance requires a PostgreSQL URL.
- Model additions are immutable. Application extensions are trusted composition. Module fields need owner consent and a direct dependency when the owner is a different module. Module extension points parse named contributions with synchronous Zod schemas before resource acquisition. Exact owner versions prevent silent drift. A contribution grants no access to the owner's services.
- The Framework owns generic CRUD and lifecycle execution in [model operations](../../packages/aonida/src/execution/model-operations.ts). It coordinates authorization, transactions and hooks. [Document data](../../packages/aonida/src/execution/model-data.ts) handles composition, patching and nested row ownership. [History](../../packages/aonida/src/execution/model-history.ts) owns revision persistence, summaries and redaction. The coordinator remains large and still calls native helpers through [reviewed import boundaries](native-module-boundaries.md).
- Each App Instance owns its module services. `app.withRequest` authenticates before supplying the original request and scoped native services. `app.run` supplies background services. Calls cannot fall back to another running instance. A scoped module can resolve only declared peers.

## Writes and persistence

- Native Zod schemas retain identity and metadata. The six chainable scalar factories expose `inputSchema` for Standard Schema consumers. The server normalizes submitted input once and checks stored candidates separately. Contextual validation, authorization, relationships and publication checks stay on the server.
- Group patches merge recursively. Arrays and blocks replace their rows. A supplied row ID must already belong to that parent and block type. Complete writes enforce required keys and model validation. Drafts may be incomplete until publication.
- A required nullable field accepts explicit null. A missing key remains missing in a new draft snapshot. The PostgreSQL draft projection distinguishes JSON null from an absent key without new DDL. Old snapshots that already contain a materialized null cannot establish whether the author originally omitted the field. Review affected records before enforcing a stricter presence rule.
- The singleton constraint protects one logical root across locales. Competing initializers must handle a conflict. The [concurrency test](../../packages/aonida/postgres-test/singleton-editing.test.mjs) synchronizes two first writes. Relationship storage retains the existing source and target pairs and transactional reverse index.

## Migration and extraction

For a source migration on a clean branch run `bun scripts/migrate-models.mjs path/to/model.ts` with explicit files. Review preset factories, shared block declarations and dynamic options. The script supports named imports and inline keyed declarations. Dynamic shapes require manual review. It never connects to a database.

The Playground, starter, examples and consumer fixtures use keyed declarations and explicit optionality. The [populated CRM test](../../packages/aonida/postgres-test/model-engine.test.ts) compares generated contracts, the empty SQL diff, permissions and live HTTP projections before and after extraction. It verifies existing rows, revision snapshots and uniqueness while adding and validating a third-party field. Renaming a model, moving a migration manifest or changing physical storage still requires a reviewed migration.

## TypeScript and scale

Strict consumers cover nested writes, required keys, conditional services, independent extensions, typed reads and enabled lifecycle actions. A single inferred export containing 1,000 nested model declarations exceeded TypeScript's declaration serialization limit. Export models separately, keep the inferred configuration local and annotate the runtime default export with `AppConfig` if necessary. Only callers using the local configuration retain all literal types.

The [scale probe](../../tooling/maintainers/model-scale.mjs) measures configuration construction and a synthetic TypeScript Language Service project. It checks all model name completions, a field completion, diagnostics and declaration emission. Compiler samples open no database. Local observations on TypeScript 5.9.3 with a typed runtime default export follow.

| Models | Config | Diagnostics | Field completion | Model completion | Type instantiations | Declaration bytes | Process RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 minimal | 84 ms | 4,852 ms | 21 ms | 142 ms | 329,300 | 237,111 | 579 MiB |
| 1,000 nested | 263 ms | 16,025 ms | 37 ms | 1,508 ms | 959,749 | 1,651,111 | 793 MiB |

Reproduce either case with `node tooling/maintainers/model-scale.mjs 1000 minimal` or `node tooling/maintainers/model-scale.mjs 1000 nested` after building the distribution. Timings are single observations on a shared host. They establish neither an editor latency guarantee nor production capacity. See the [qualification register](outstanding-qualification.md#engineering-limitations) for remaining constraints.

Run `node tooling/maintainers/model-scale.mjs --sizes 10,100 --kinds minimal,nested --runs 2` for a smaller paired matrix. The default sizes are 10, 100, 300, 500 and 1,000 models. Each JSON line records a fresh process sample. Compare bounded and inferred exports only when the input hash, toolchain and fixture match. Keep failed samples in the report. An expected TS7056 result still records a failed inferred declaration. A bounded failure or unexpected compiler error makes the matrix exit unsuccessfully after collecting the remaining cases.

Declaration bytes and their gzip sizes cover emitted types only. Peak RSS covers the sample process including TypeScript. These measurements do not establish host readiness, application memory at idle, browser transfer size or a performance trend.

### API host samples

After building the packages, set `AONIDA_TEST_POSTGRES_ADMIN_URL` to an isolated loopback PostgreSQL cluster that allows disposable databases. Add `--runtime-sizes 10,100,300,500,1000 --runtime-kinds minimal,nested --runtime-runs 2` to the matrix command. Run one host sample with `node tooling/maintainers/model-scale.mjs --runtime 100 nested 1`. Each process provisions fresh tables before creating the host. Compare setup separately from imports, model construction, config resolution, readiness and the first locale response. The idle sample follows that response by 250 ms. This probe does not exercise authorized model reads or Dashboard navigation.

At revision `c9a03ab0` on a shared host, two samples per shape reached readiness at 10, 100, 300 and 500 models. Both initial 1,000-model attempts failed during schema provisioning with PostgreSQL 18 error `53200` and a lock-table capacity hint. A separate disposable cluster with `max_locks_per_transaction=1024` allowed two successful samples of each 1,000-model shape. Preserve the failed rows and record cluster settings alongside comparisons. These runs establish fixture behavior only.

### Installed contracts

After building packages, run `node tooling/maintainers/consumer.mjs bun`. The external consumer expands shipped wildcard targets and checks each advertised runtime with Node and Bun and each declaration with TypeScript NodeNext. Its temporary `installed-exports.json` records package versions, paths and audience. Dashboard implementation files, module adapters, model and execution wildcards and internal PostgreSQL helpers remain compatibility imports for existing staged code. Prefer documented entry points in application code. The optional server media entry must load without Sharp, and the SDK must remain dependency-free.

The consumer checks model, field and service completions before and after registration changes. A private content field must be absent from public query metadata, generated SDK types and completion results. The negative cases check diagnostic codes and positions so a broken import cannot satisfy them.

Run `node tooling/maintainers/model-scale.mjs 1000 nested --inferred-export` to reproduce TS7056 at the inferred runtime export on TypeScript 5.9.3. Repeat without the flag to emit the bounded contract. The annotation loses the exact model tuple and per-model literal keys through the default export. Locally inferred Config and separate model exports retain them.

## Local verification boundary

The original baseline recorded 13 build tasks, 207 focused checks and 17 PostgreSQL checks. The model branch builds 14 tasks. The following focused runs cover different and sometimes overlapping sets of tests. Their counts are independent.

| Scope | Evidence |
| --- | --- |
| Persistence | 94 tests across 16 PostgreSQL files, including singleton initialization, history, locale publication, reference integrity, transactions, encryption and populated extraction. All 21 migration tests and seven integration tests passed. |
| Instances and services | 18 tests across application lifecycle, authenticated documents, module runtime and facades. Six further presence and conditional management tests passed after changing example imports. |
| Public package | Packed Bun and pnpm consumers verified strict NodeNext and Bundler declarations. TypeScript 5.9.3 resolved completions, literal hovers and typo diagnostics in an installed fixture. A browser bundle and a TanStack Form Core 1.33.6 submission probe exercised a shared Zod 4 input schema. |
| Playground | A disposable administrator session loaded a document, saved an edit and read it back after reload. The two base-reproduced browser failures are tracked under DASH-2 and DASH-3. |
| Dependency audit | The inherited React Email chain blocks release. See [DEP-1](outstanding-qualification.md#engineering-limitations) for the time-limited development decision. Both advisories remain visible. |

These observations cover the development scope on isolated fixtures. They do not establish deployment readiness, throughput, complete browser behavior or the compatibility of arbitrary modules.

### Packed consumer readiness

Build the framework distribution through the package build, then run `node tooling/maintainers/packed-readiness.mjs`. The harness packs the staged `aonida` package into a temporary archive, installs it into a fresh isolated Bun consumer, and reports archive size, installed package size, full installed dependency footprint and install time separately. A fresh Node process measures host readiness and the first locale response. A second fresh process repeats that fixture with an ESM loader to record the actual resolved module graph; its instrumentation time is separate from the runtime wall time. When `AONIDA_TEST_POSTGRES_ADMIN_URL` points to a disposable loopback PostgreSQL cluster, each process creates and removes its own test database and provisions the generated model schema after baseline migrations. Without that URL it still verifies the packed install and module imports, but reports database readiness as unavailable. Failed packaging, installation and runtime samples remain explicit failed rows.

This compares one packed API host, not the SDK-only, CLI, Jobs or browser profiles. It does not measure Dashboard initial/deferred transfer or parsing. The module graph shows package-to-package imports loaded in the measured runtime process; it is not an installation inventory. No package is published.
