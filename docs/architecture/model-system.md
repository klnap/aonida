# Model system engineering handbook

Working implementation at the checkout based on `758173498a389ec5d07da2c9d0ef5b72f1b55674`. These decisions describe the implementation and its [qualification limits](model-qualification.md). Historical release reports do not certify this change. See the [package reference](../aonida/model-system.md) for executable declarations.

## Ownership and execution order

| Boundary | Code | Responsibility |
| --- | --- | --- |
| Public package | `aonida/src/framework.ts`, `fields.ts`, `models/declarations.ts`, `fluent.ts` | Lower immutable keyed input to named fields. Keep persistent ids and extension metadata including symbol keys. |
| Application | `application/config.ts`, `models/registry.ts`, `defaults.ts` | Resolve models against the application and enabled contributions. Reject conflicts and unknown option keys. Skip external tables. |
| Compiler | `models/schema.ts`, `indexes.ts`, `lifecycle.ts` | Build per-app descriptors, rules and service capabilities. Separate private DDL inputs from automatic discovery. Inspection exposes resolved clocks and provenance. |
| Database | `database/postgres/schema.ts`, `entities.ts`, `migrations.ts`, `modules/content/postgres/documents.ts` | Map physical paths and relationship storage. Generate and review diffs. PostgreSQL owns locks, constraints and atomic writes. |
| Content | `modules/content/local-api.ts`, `validation.ts`, `aonida/src/models/validation.ts` | Resolve model and scope, check action, actor and record policy, merge current values with allowed input, normalize and validate, write the candidate and manage its history. |
| Application access | `application/instance.ts`, `document-api.ts`, `api/admin-api.ts`, `modules/content/public` | Scope calls, preserve target access checks, project metadata and require explicit Content access. A hidden column grants no access. |
| Browser | `dashboard/models/editor-form.tsx`, `components/model-form.tsx`, Playground `models/articles.rules.ts` | Use one TanStack form, static schemas, discovered browser rules and server acknowledgements. Never bundle server resolvers. |
| Native modules | `modules/auth/models`, `modules/media`, `modules/content-transfer`, Jobs, Workflows | Keep token and asset storage, import policy, delivery and retry behavior with their owners. No implicit audit user or job on a model. |

### ADR 1 · Use staged type inference

An independent `slug` call is checked before the surrounding object can supply its complete sibling map. The TypeScript 5.9.3 experiment showed no sibling completions for an independently generic callback with an unconstrained object. Use model-level validation or a schema followed by `withRules` for sibling-aware code. Inline computations expose JSON candidate data. Passing an imported target declaration gives a relationship resolver the selection keys. Arbitrary string model names remain runtime-checked. Adding a global augmentation would mix applications. [TypeScript inference changes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html#improved-function-inference-in-objects-and-methods) and the [Language Service API](https://github.com/microsoft/TypeScript/wiki/using-the-language-service-api) inform the executable editor probe.

### ADR 2 · Keep normalization separate from assertions

Static field normalization feeds the effective candidate. Validate supplied fields and nested rows, then run cross-field rules. For draft factories the current implementation defers model rules when a required root is absent. A present contextual rule operates on a snapshot. Reject a changed parse result and keep paths such as `document.credits[1].metadata.position`. Unsupported transformations must move to normalization. Zod 4.6.7 requires asynchronous parsing for async refinements. TanStack React Form 1.33.6 validates separately from submission. See [Zod parsing](https://zod.dev/basics) and [Form validation](https://tanstack.com/form/latest/docs/framework/react/guides/validation). An automatically shipped callback would cross the trust boundary. Discovery of explicit browser-safe modules remains the distribution mechanism.

### ADR 3 · Resolve targets in the write transaction

The resolver first restricts IDs to the candidate and checks model, field and locale access. It deduplicates IDs, sorts for consistent locking, locks up to 100 target rows per batch and reads the permitted projection. It restores input order or rejects the whole result. The limit per call is 1,000 IDs. PostgreSQL [row locks](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS) protect non-key eligibility changes through commit. A weaker key-only lock permits those changes. The test pauses the actual callback, tries a conflicting lock on another connection and checks SQLSTATE 55P03. This is assignment-time validation. Inverse lifetime eligibility and sharing requests across nested callbacks remain separate work. The [Payload relationship](https://payloadcms.com/docs/fields/relationship) and [Sanity reference](https://www.sanity.io/docs/studio/reference-type) contracts illustrate why picker filters, stored identifiers and target validity need separate checks.

### ADR 4 · Keep historical storage owners

The publication workflow owns manual slug mode, version, locale and snapshots. Scalar computed callbacks run via read tracking. Do not execute arbitrary callbacks to discover dependencies at boot. Runtime cycles report the dependency stack. A scalar with a stored computation differs from a virtual expression. The existing `regenerateSlugs` option and slug modes do not constitute a general override protocol. Localized column uniqueness adds locale to the key. Reject mixed-table indexes and unrepresentable predicates. PostgreSQL [partial indexes](https://www.postgresql.org/docs/18/indexes-partial.html) require the intended predicate. Preserve order and uniqueness when comparing indexes.

### ADR 5 · Retain registration and transaction boundaries

Keep hooks on modules. The existing write path runs authorized before hooks and checks protected input before persistence. Transactional after-hook failures roll back. Durable delivery belongs to the outbox or a job. Avoid doing network delivery inside a retryable database callback. [Medusa modules](https://docs.medusajs.com/learn/fundamentals/modules) and [Open Mercato dependencies](https://docs.openmercato.com/architecture/module-dependencies) informed the choice to retain explicit dependencies and module-owned fields. Native cross-imports in this checkout remain tracked under MOD-1.

## State transitions

Read each row with the current actor, current transaction, locale and action policy. Unsupported operations are omitted from compiled actions. Explicit false disables an otherwise supported operation. Never use a visible button as authority. A versioned mutation checks the expected version against the live baseline. Version and snapshot effects below apply to changes. Plain unversioned CRUD does not imply a versioned publication.

| Operation | Eligible starting state | Result and persistence | Failure or retry |
| --- | --- | --- | --- |
| Create | Absent collection record | Apply create defaults once. Draft if enabled, otherwise complete. Versioned documents start at 1. | Unique conflicts roll back the transaction. |
| Initialize singleton | Missing logical singleton, or a missing locale on that identity | Singleton write path retains one parent and separate variants. | Concurrent initialization must re-read the winner. |
| Manual edit | Existing record, draft, published or modified | Merge authorized patch. A versioned change advances the version. A live snapshot stays visible until publication. | Reconcile stale versions. Keep unsaved input. |
| Autosave | Editable draft with autosave enabled | Coalesce pending edits. Acknowledge the submitted baseline before sending the newer edit. History follows revision and autosave policies. | Retain dirty fields. Retry only after resolving an uncertain acknowledgement. |
| Publish | Complete draft or modified document with publish enabled | Check required locales, references and full candidate. Advance version and change the visible snapshot. Public change handling belongs to Content. | Missing fields, conflicts and permission failures prevent publication. |
| Unpublish | Live snapshot and unpublish enabled | Withdraw visibility. Disabling publish leaves existing live data intact and disables unpublish by default. | Reject unavailable operations. Explicit retraction still requires a live record. |
| Discard draft | Draft workflow and eligible saved snapshot | Revert pending changes using the stored snapshot and validate retained references. | No blanket deletion of an unpublished singleton. |
| Duplicate | Eligible collection source with duplicate and create enabled | New identity via authorized create. The source remains unchanged. | Resolve unique keys and inaccessible targets explicitly. |
| Delete | Eligible collection or supported locale removal | Apply reference, trash and publication guards. No whole-singleton deletion. | A blocking live dependency or stale version rejects the operation. |
| Revision restore | Retained revision, update and restore enabled | Restore into working state. With history alone, write the recovered values as a new version. | Reject missing targets or failed authorization. |
| Trash restore | Existing recoverable record | Separate recovery path. It can apply without revision history. | Recheck uniqueness and dependencies. |
| Scheduled action | Persisted request due for execution | Execute the requested transition with current policy and expected version. | Record conflict, never blindly overwrite a later edit. |
| Import and retry | Authorized importable values or reconciled operation | Use owning service rules. Job, operation and outbox identities belong to their execution owner. | Reconcile uncertain external effects and avoid replaying deliveries. |

With drafts only, keep working and live snapshots without retained historical rows. With revisions, a positive maximum applies to eligible history. Checkpoints, bound releases and required snapshots can exceed the nominal maximum. Zero means unbounded. See `postgres-test/lifecycle-options.test.ts` for all four combinations and protected snapshots. This transition table describes the contract. The qualification report distinguishes traces actually exercised.

## Migration procedure and failure boundary

Run `bun tooling/maintainers/migrate-models.mjs <paths...>` first. The command exits nonzero for pending changes or review items. With `--write`, only files without review items are changed. Dynamic syntax, historical optionality, slug mode and interval policy require owner review. Re-run after conversion and compare stable IDs and physical mappings. Generate the field and migration inventory with `bun tooling/maintainers/model-inventory.mjs`.

| Change | Disposition before switching |
| --- | --- |
| Source rename retaining physical identity | Expect empty SQL. Investigate any inferred drop. |
| Optional addition, scalar index | Inspect generated SQL and catalogs in a disposable copy. |
| Presence, null, default, rule or transform change | Examine omitted and null values, validate existing rows, backfill explicitly and verify counts. |
| New unique index | Group existing keys including locale and predicate. Resolve collisions before applying. |
| Target, cardinality, metadata, hierarchy, localization or singleton change | Require explicit identity and edge mapping, order and locale reconciliation, and verification of historical snapshots. |
| Internal, publication, history, clock, encryption, field provider or default change | Inspect every affected model. Keep old data and rollback readers. Review physical changes with the owning module. |
| Removal or type contraction | Separate reviewed operation only after expand, backfill, verification and cutover. |

These classifications are review guidance. Existing PostgreSQL and registered-owner planners handle supported diffs and reject unsupported transitions. No similarity-based rename or automatic destructive contraction is authorized. Persist before/after counts and migration IDs, inspect status after interruption, and reconcile uncertain application before resuming. [Drizzle migration review](https://orm.drizzle.team/docs/migrations) and the [Prisma expand-and-contract guide](https://www.prisma.io/docs/guides/database/data-migration) informed the staging guidance. Follow the [Aonida procedure](../aonida/migrations.md) for actual commands.
