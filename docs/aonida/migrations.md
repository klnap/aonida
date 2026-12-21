# PostgreSQL and migrations

PostgreSQL is the supported persistence foundation. On a new database, apply the framework migrations bundled with the installed package before generating application-model migrations. Then create and review application-owned migrations explicitly:

```sh
bun run aonida migrate
bun run aonida migration:create add_articles
bun run aonida migration:status
bun run aonida migrate
```

Application migration files live in `migrations/orm/`. Startup never applies migrations. Keep applied migration identities and SQL stable; add forward migrations for schema changes. Use a disposable PostgreSQL database for local verification, not the normal application database.

## Native installations and upgrades

Provision PostgreSQL with `pg_trgm` and `unaccent` in `public` or permit the migration role to install them. Hierarchy also uses `ltree`. The migration role must be able to create and change the managed schemas and objects.

1. Pin the framework and application revisions separately. Review generated starter changes, configuration, permissions and worker compatibility. Preserve existing project history. Rehearse on an isolated paired restore with delivery blocked.
2. Apply pending, reviewed native and registered owner prerequisites before generating new model changes. Run `bun run aonida migration:create <name>` on that copy. Inspect SQL, lock scope and data conversions. Stop on a changed reference projection and reconcile explicitly. An up-to-date journal cannot detect a missing generation step.
3. Apply the reviewed files to the copy and repeat generation to check for drift. Test existing identities, both content stages, locales, references, object bytes, module records and pending work. Commit the reviewed migration with the application.
4. Quiesce production writers and consumers, take a paired backup and run `bun run aonida migrate` once from the matching project. Check every history with `bun run aonida migration:status --json`. Start and verify the replacement before enabling traffic and workers. Roll back binaries only if the previous version can safely read and write the resulting schema and durable state. Otherwise use a reviewed forward correction or coordinated restore.

The current framework requires the complete native baseline. A historical SQL journal alone can be replayed for inspection but cannot start a current App. The bundled starter history is used for bare installations. Preserve your original project history and add the reviewed missing framework migrations when upgrading an older project.

Stop older writers and workers. Test the upgrade on a restored database first. Check for custom SQL targeting public native tables, including pending application migrations. After the managed Media migration, `bun run aonida migrate` transfers the enumerated native tables in place and records each transition in that schema's MikroORM history. Auth and IAM share `auth`. Other native schemas use `aonida_<id>`. Run `bun run aonida migration:status --json` and inspect each owner before starting the App. Reconcile duplicate tables or missing history against the backup. Never insert migration rows manually.

Native adoption is forward-only. Keep a restorable backup. Required domains stay installed. Hierarchy installs on demand and retains its state if its models are removed. Adding hierarchy to an existing project requires running `migrate` before generating the model diff. Rebuild derived search after the transition and check Media usage, revisions and reference integrity before resuming writes.

## Independent owner migrations

The framework also exposes owner-scoped migrations through `aonida/database/postgres` and `aonida/migrations`. A stable module or model identifier receives its own PostgreSQL schema, `aonida_owner_<sha256-prefix>`, and its own MikroORM `mikro_orm_migrations` history:

```ts
import { migrateOwner, ownerMigrationStatus, rollbackOwnerMigration } from 'aonida/migrations'

const owner = { url: process.env.DATABASE_URL!, owner: 'module:catalog', folder: 'migrations/owners/catalog' }
await migrateOwner(owner)
const status = await ownerMigrationStatus(owner) // read-only; does not create schema/history
await rollbackOwnerMigration({ ...owner, migration: 'Migration20261212000000_initial' })
```

Owner folders contain only `orm/*.ts` MikroORM migrations; they must not copy or adopt the application-wide Drizzle journal. Unqualified DDL runs with the owner's schema as its search path. The migration runner compares PostgreSQL catalog snapshots before and after each migration and checks catalogued dependencies in both directions. A detected external structural change or cross-owner dependency throws inside the migration transaction, rolling back both DDL and owner history. `DROP ... CASCADE` is rejected. Rollback is explicit, limited to the latest owner migration, and requires that migration to implement `down()`; otherwise the operation is reported as irreversible. Reinstalling after rollback reruns that owner's unchanged history without changing another owner's schema.

The owner guard compares complete qualified catalog identities and definitions in deterministic order. An `OWNER_SCHEMA_BOUNDARY_VIOLATION` aborts the transaction. Stop concurrent schema administration, inspect the owner, dependencies and external objects, then confirm the recorded history before considering any rerun. Keep the error detail private. A missing or empty change list alone does not establish that a failed migration is safe.

Register a relative `migrations` directory on a Model or Module to include its history in CLI migration, readiness and diagnostics. A module-owned Model inherits its Module's directory unless the Model declares an independent directory. Standalone Models without a directory retain application history. The directory must contain reviewed migrations for the complete physical storage of that owner. The application diff excludes these tables. Removing registration preserves both the namespace and history. Reinstall with the same identity and directory. A conflicting public table requires explicit reconciliation before moving ownership.

Import the base class from `aonida/migrations` in the same installation that runs the CLI and App. Owner discovery requires a real MikroORM Migration subclass. Use the same reviewed manifests in every process. If readiness reports unavailable history, check the installed package, directory and exports with `migration:status --json` before changing the database.

For a new project with no owner migrations yet, install the starter history before adding the owner declarations, then generate, review and apply the owner files. For an existing installation, keep the current registration until a reviewed transfer is ready. Test on a restored copy with writers stopped.

1. Inventory source tables, sequences, constraints, pair and backing tables, views, functions, search triggers and revisions. Record row counts, IDs, provider keys and history. Resolve cross-owner dependencies before transfer.
2. Use an explicit forward migration under the old application history to move the complete storage into the intended schema or into a retained staging schema. PostgreSQL schema moves preserve rows. Recreate schema-qualified routines and projections against their new locations. Never move the application history table.
3. Register the new owner with a reviewed initial migration that validates the transferred storage or copies from staging with explicit columns and stable IDs. Include fresh-install behavior. Apply through the migrator so its own history records the actual work. Generic generation deliberately refuses conflicting installations.
4. Compare identities and counts, check reference order, revisions and Media metadata, reindex references and reprovision search. Require an empty second diff and healthy readiness before resuming writers. Retain the backup and any staging data until separately reviewed.

## Reference migration

Generate and review a forward migration against an isolated copy. Apply it in one transaction. Migrated models use source-owned model-pair tables for current domain links. The field path and source perspective separate occurrences, ordered links and publication states. The document and ordered-field views project these links for existing SQL queries. Direct dependencies on the replaced tables or columns require review. Keep revision snapshots intact.

For registered owners, search provisioning attaches the synchronization trigger to the owner’s backing records. Rebuild derived search after a change of physical ownership. Managed Media projections read central usage rows through owner-local functions with caller privileges. The managed Media migration renames the existing resource and reference tables in place and preserves provider keys. The generated model migration moves supported Media field usages to `media_reference`. Resolve missing targets before proceeding. Check the generated plan carefully for disabled targets, custom schemas and nested fields. A changed projection that the generator cannot reconcile needs a reviewed forward migration. Never bypass these checks by editing historical SQL.

Before cutover, pause writers and workers, back up database and objects together and rehearse restoration. Compare source and target IDs, positions, both publication perspectives, Media provider keys and revision snapshots. Resolve missing targets from authoritative data. Check that failed transfers leave history unchanged. Review before retrying.

## Historical recovery and mixed versions

`migrate()` refuses to apply a manifest entry that is older than already-applied history. After reviewing the exact immutable migration artifact and running it against an isolated copy, apply only that named entry with `aonida migration:recover <exact-name>` or `migrate({ ..., recoverOutOfOrder: ['<exact-name>'] })`. The recovery command does not also apply newer pending migrations. Processes running an older manifest then fail closed because the database records a migration they do not recognize; deploy compatible code before resuming them.

If the artifact or ledger diverges, do not edit an applied migration or insert fabricated history. Restore the exact artifact from the matching source/release, compare its SQL and expected schema to an isolated database copy, then use explicit recovery. If that cannot be established, stop migrations and create a reviewed forward repair from the actual schema. Schema rollback does not recover deleted data; irreversible changes require a separate data recovery plan.

Current schema diffs preserve tables belonging to models absent from the active configuration. For databases created by earlier releases, migration generation includes data-preserving removal of model reference foreign keys while retaining IDs and creating the scalar Content reverse-reference index. The starter also has an additive migration removing legacy cross-module notification-recipient constraints. Review generated migrations and verify them against an isolated copy before applying them. Existing model data is not silently rewritten during migration; until a model's reference index is explicitly rebuilt and fingerprinted, integrity checks continue to use the existing bounded scan. Reindexing takes a transaction-scoped model lock, verifies every source row, and commits rows plus readiness marker atomically. If a stored reference shape cannot be interpreted, the transaction rolls back and the model remains on scan-based checks. Drain pre-isolation application and worker processes before applying migrations that remove the old constraints; those processes do not maintain the transactional reverse index.

Run `bun run aonida references:reindex <model> --json` as a trusted maintainer after migration. This verifies live targets and rebuilds the derived incoming dependency index atomically. Resolve reported references explicitly. Reindexing does not move storage or restore historical data.

The framework's application migration history uses the coordinated history maintained by the installed version; owner histories are independent schema-local histories described above. Do not edit historical applied migrations or run schema-update/fresh operations against a real database.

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
