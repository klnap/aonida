# PostgreSQL and migrations

See [encryption and data protection](encryption.md) for protected field, index, cache and migration rules.

PostgreSQL is the supported persistence foundation. On a new database, apply the framework migrations bundled with the installed package before generating application-model migrations. Then create and review application-owned migrations explicitly:

```sh
bun run aonida migrate
bun run aonida migration:create add_articles
bun run aonida migration:status
bun run aonida migrate
```

Application migration files live in `migrations/orm/`. Startup never applies migrations. Keep applied migration identities and SQL stable; add forward migrations for schema changes. Use a disposable PostgreSQL database for local verification, not the normal application database.

## Review migration impact

Capture a baseline on the trusted prior revision with `bun run aonida migration:review --json > prior.json`. Without a prior report the command emits the current baseline and exits 2 because it cannot compare changes. Retain the report with the release. Its digest detects accidental changes. Verify its provenance separately.

On the proposed revision run the following commands in order.

```sh
bun run aonida migration:review prior.json
bun run aonida migration:review prior.json --database --json
bun run aonida migration:create require_headline --baseline prior.json
```

The first review compares compiled field declarations, storage tables and migration owners offline. Only `--database` runs read-only aggregate probes. Neither review executes migration files. Exit 0 means no blockers were identified for the measured changes. Exit 1 indicates a blocker or command error. Exit 2 indicates unresolved evidence. Check each change before proceeding.

For supported scalar fields becoming required, review counts missing published values by logical record and locale variant. Current draft gaps are reported separately and historical revisions are excluded. Timeouts and unsupported storage leave counts unknown. Backfill missing live values and repeat the review. Type changes, removals, uniqueness changes and localization changes require separate analysis. When changing a supported localized scalar to shared storage, connected review counts logical records with conflicting published translations. Resolve conflicts explicitly. A zero count leaves the conversion unresolved until you review the rewrite.

For a new required field on an existing model, add the field as optional first. Apply that migration, backfill published data, then capture the optional baseline and review the required constraint separately. Use the same sequence when converting a field and making it required. Generation with a baseline rejects a combined change that cannot safely check the old storage.

Pass the same trusted baseline to generation. The generated owner migration locks each affected table and checks live gaps again inside the apply transaction. A new gap aborts that migration and its history entry. A clean preview cannot authorize a later write. Generation without a baseline cannot infer earlier application-level required flags. Keep writers stopped through migration and application cutover.

## Native installations and upgrades

Provision PostgreSQL with `pg_trgm` and `unaccent` in `public` or permit the migration role to install them. Hierarchy also uses `ltree`. The migration role must be able to create and change the managed schemas and objects.

1. Pin the framework and application revisions separately. Review generated starter changes, configuration, permissions and worker compatibility. Preserve existing project history. Rehearse on an isolated paired restore with delivery blocked.
2. Apply pending, reviewed native and registered owner prerequisites before generating new model changes. Run `bun run aonida migration:create <name>` on that copy. Inspect SQL, lock scope and data conversions. Stop on a changed reference projection and reconcile explicitly. An up-to-date journal cannot detect a missing generation step.
3. Apply the reviewed files to the copy and repeat generation to check for drift. Test existing identities, both content stages, locales, references, object bytes, module records and pending work. Commit the reviewed migration with the application.
4. Quiesce production writers and consumers, take a paired backup and run `bun run aonida migrate` once from the matching project. Check every history with `bun run aonida migration:status --json`. Start and verify the replacement before enabling traffic and workers. Roll back binaries only if the previous version can safely read and write the resulting schema and durable state. Otherwise use a reviewed forward correction or coordinated restore.

The current framework requires the complete native baseline. A historical SQL journal alone can be replayed for inspection but cannot start a current App. The bundled starter history is used for bare installations. Preserve your original project history and add the reviewed missing framework migrations when upgrading an older project.

### Shared storage upgrade

Drain all versions of the App, schedulers and workers. Fence older binaries until verification finishes. Set an exclusive maintenance window for schema administration. PostgreSQL takes exclusive locks during table moves. Test a paired restore first. Inventory custom views, functions, grants, search paths, extension membership, history and application SQL that embeds a former schema name. Reconcile collisions and custom SQL before proceeding. Use a migration role with ownership rights and a separate runtime role with schema usage and only required table, sequence and routine privileges. Restrict CREATE on public to trusted administrators. Verify grants after the move. Aonida does not provision roles.

Run `aonida migrate`. The immutable native history still passes through its historical namespaces during bootstrap. The forward step verifies native manifests and moves the enumerated tables, indexes, owned sequences and histories into public. The application keeps `mikro_orm_migrations`. Native histories use `mikro_orm_migrations_native_<id>`. Existing names such as `cms_users` stay stable. Tags use `aonida_tags` and `aonida_tag_assignments`. Search and Cache use `aonida_search_*` and `aonida_cache_*`. Keep independent cache databases separate and prepare those stores with their maintenance role. Historical namespaces can remain empty. Leave unrelated objects and extensions in place.

Active registered owners with historical hashed schemas require their original files and matching nonempty histories. Review all objects there before transfer. A retained inactive owner needs the same review on reactivation. Unsupported routines, unrelated dependencies, missing files and destination collisions require manual reconciliation. PostgreSQL follows OIDs in views but cannot repair arbitrary string literals or dynamic SQL. Review user functions separately. Rebuild derived search, verify cache invalidation, reference order and Media usage and compare document, session, revision and pending execution IDs before reopening traffic.

Application and native work commits before the independent histories. Each owner runs under the common advisory lock with transactional catalog checks. An interrupted later step can leave earlier owners committed. Keep traffic stopped, check `aonida migration:status --json`, correct the cause on an isolated copy and rerun. Startup applies no migrations. Keep a restorable backup for forward-only changes. For operations requiring execution outside a transaction, schedule separately reviewed maintenance with its own recovery checks.

## Independent owner migrations

By default all application models share application history. A module manifest adds an independent history. An explicit model manifest takes precedence. String directories are relative to the application migration directory. File URLs resolve relative to the exporting package. Include exactly one implementation per immutable basename under `orm/` as TypeScript or compiled JavaScript. Share the installed `aonida/migrations` base class. Preserve the full sorted manifest, including during upgrades. Never reuse the application SQL journal in an owner folder.

Registered histories use a bounded, readable owner fragment and a digest of the exact owner ID. Aonida compares the compiled models with the live catalog for the selected owner. There is no shared file snapshot to refresh. Target a package source with `aonida migration:create add_stock --module inventory`. Untargeted generation considers the application and traditional relative directories. Never generate in installed dependencies.

```ts
import { migrateOwner, ownerMigrationStatus, rollbackOwnerMigration } from 'aonida/migrations'

const owner = { url: process.env.DATABASE_URL!, owner: 'module:catalog', folder: 'migrations/owners/catalog' }
await migrateOwner(owner)
const status = await ownerMigrationStatus(owner) // read-only; does not create schema/history
await rollbackOwnerMigration({ ...owner, migration: 'Migration20261212000000_initial' })
```

The owner guard checks external catalog definitions, history and dependencies inside the migration transaction. It distinguishes relation names, table-local constraints and triggers, and routine signatures. Reject cascading drops. Keep model references logical across owners. Review staged DDL when physical dependencies would cross histories. Required module order alone cannot resolve cycles in physical SQL. Avoid dependencies on optional storage. Migration code is privileged, including imports and custom SQL. Review data writes, external effects and dynamic SQL separately. Catalog guards cannot sandbox arbitrary code. An `OWNER_SCHEMA_BOUNDARY_VIOLATION` requires investigation before retrying.

Only the latest registered migration with an explicit `down()` may be reversed using `aonida migration:rollback module:catalog MigrationName`. Adopted baselines are forward-only. Keep the recorded application history intact. Follow [Progressive modularization](progressive-modularization.md) to prepare, verify and commit an adoption. Do not copy dependent tables or seed history manually.

## Reference migration

Generate and review a forward migration against an isolated copy. Apply it in one transaction. Migrated models use source-owned model-pair tables for current domain links. The field path and source perspective separate occurrences, ordered links and publication states. The document and ordered-field views project these links for existing SQL queries. Direct dependencies on the replaced tables or columns require review. Keep revision snapshots intact.

For registered owners, search provisioning attaches the synchronization trigger to the owner’s backing records. Rebuild derived search after a change of physical ownership. Managed Media projections read central usage rows through owner-local functions with caller privileges. The managed Media migration renames the existing resource and reference tables in place and preserves provider keys. The generated model migration moves supported Media field usages to `media_reference`. Resolve missing targets before proceeding. Check the generated plan carefully for disabled targets, custom schemas and nested fields. A changed projection that the generator cannot reconcile needs a reviewed forward migration. Never bypass these checks by editing historical SQL.

Before cutover, pause writers and workers, back up database and objects together and rehearse restoration. Compare source and target IDs, positions, both publication perspectives, Media provider keys and revision snapshots. Resolve missing targets from authoritative data. Check that failed transfers leave history unchanged. Review before retrying.

## Historical recovery and mixed versions

`migrate()` refuses to apply a manifest entry that is older than already-applied history. After reviewing the exact immutable migration artifact and running it against an isolated copy, apply only that named entry with `aonida migration:recover <exact-name>` or `migrate({ ..., recoverOutOfOrder: ['<exact-name>'] })`. The recovery command does not also apply newer pending migrations. Processes running an older manifest then fail closed because the database records a migration they do not recognize; deploy compatible code before resuming them.

If the artifact or ledger diverges, do not edit an applied migration or insert fabricated history. Restore the exact artifact from the matching source/release, compare its SQL and expected schema to an isolated database copy, then use explicit recovery. If that cannot be established, stop migrations and create a reviewed forward repair from the actual schema. Schema rollback does not recover deleted data; irreversible changes require a separate data recovery plan.

Current schema diffs preserve tables belonging to models absent from the active configuration. For databases created by earlier releases, migration generation includes data-preserving removal of model reference foreign keys while retaining IDs and creating the scalar Content reverse-reference index. The starter also has an additive migration removing legacy cross-module notification-recipient constraints. Review generated migrations and verify them against an isolated copy before applying them. Existing model data is not silently rewritten during migration; until a model's reference index is explicitly rebuilt and fingerprinted, integrity checks continue to use the existing bounded scan. Reindexing takes a transaction-scoped model lock, verifies every source row, and commits rows plus readiness marker atomically. If a stored reference shape cannot be interpreted, the transaction rolls back and the model remains on scan-based checks. Drain pre-isolation application and worker processes before applying migrations that remove the old constraints; those processes do not maintain the transactional reverse index.

Run `bun run aonida references:reindex <model> --json` as a trusted maintainer after migration. This verifies live targets and rebuilds the derived incoming dependency index atomically. Resolve reported references explicitly. Reindexing does not move storage or restore historical data.

The framework's application migration history uses the coordinated history maintained by the installed version; owner histories are independent histories in public described above. Do not edit historical applied migrations or run schema-update/fresh operations against a real database.

The Super Admin is the single protected grant created during initial setup. Existing installations retain the same grant in `cms_administrators` with its historical `first-administrator` origin. Existing credentials and user IDs remain valid, and no data migration or repeat setup is required for this change.

When upgrading a project from the former framework package, update its existing TypeScript migration imports to `aonida/migrations`. Keep the migration filenames, classes and SQL unchanged. History matching uses the existing migration names and verifies legacy SQL hashes.

## Recovering application data and media

1. Stop admission, scheduled invocations and workers. Await App closure and finish or reconcile outstanding transfers. Keep writes paused across both snapshots. A PostgreSQL dump alone cannot capture stored objects.
2. Save a custom-format PostgreSQL dump and a matching copy or versioned snapshot of the complete storage namespace. Record the application revision, owner histories and object checksums. Protect both copies and retain the required configuration and encryption keys separately.
3. Restore into an empty isolated database with `pg_restore --exit-on-error --single-transaction`. Restore objects under the same keys in an isolated storage root. Keep outbound delivery and worker polling disabled. Preserve the originals if a restore fails.
4. Use the matching application build. Compare migration histories and run `bun run aonida migration:status --json`. Investigate pending or divergent histories before starting traffic. Check Doctor, readiness, a fresh sign-in and representative authorized downloads against saved bytes.
5. Compare pending Jobs, Outbox deliveries and Workflow receipts with downstream records before restarting workers. Restoring an older snapshot can make a delivered effect appear pending again. Reconcile uncertain outcomes using stable identifiers. Resume traffic only after verifying progress and data consistency.

After an interrupted migration, inspect both schema and recorded history before rerunning a pending step. A lost connection during commit leaves the outcome unknown. A confirmed rollback permits a reviewed retry. Never edit applied migrations to force history to match.

## Example Usage — enforcing catalog identity on an existing installation

A retailer adding the [brand and SKU constraint](models-modules-providers.md)
should rehearse the change against a disposable restore. Check duplicates
after applying the intended trimming and case rules. Review conflicts with
the catalog owner before changing any rows. Include retained rows and use
the locale when checking a localized key. A missing component can still
pass a PostgreSQL unique index.

1. Reconcile conflicting data with a separate, reviewed change. Adding text
   normalization only affects submitted values. It cannot repair history.
2. Generate the application migration with
   `bun run aonida migration:create catalog_identity`. Inspect the ordered
   columns, any null predicate, table ownership and expected write lock.
3. Apply the migration on the restore and repeat generation. Expect an empty
   model diff. Verify a concurrent duplicate write fails and both locales
   remain readable. For drafts, test the conflict at publication too.

For a new measurement, migrate the source JSON and canonical comparison
column together. Do not copy the numeric part of a mixed-unit value directly
into the comparison column. Rehearse a validated rewrite from each original
value and unit and compare sorted results before routing queries to the key.
Changes to the meaning of a custom unit require a new version and an explicit
conversion plan for historical values.

Making a field sensitive changes exposure policy. Inventory and restrict
existing exports, logs and backups separately. The declaration leaves stored
plaintext intact. See [field restrictions](field-inventory.md).
