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

## Implementation ledger

- Clean base, isolated checkout, frozen Bun install. Existing ModelRegistry and compileLogicalSchema already feed persistence, publication, API and Dashboard. Auth sessions use dedicated Auth storage, outside ordinary model defaults.
- Next checks cover declaration migration, effective options, extension conflicts, validation, PostgreSQL, installed consumer inference and regression qualification.
- Baseline package build passed 13 tasks, focused model/application tests passed 207 and PostgreSQL passed 17. Added a synchronized first-write barrier test and verified the existing PostgreSQL singleton check and unique constraint with competing transactions.
- Defaults resolve inside the registry for both active and retained models. Offline Config accepts an absent environment URL. Opening the PostgreSQL runtime still requires a valid URL.
- For a source migration on a clean branch run `bun scripts/migrate-models.mjs path/to/model.ts` with explicit files. Review the diff, especially preset factories, shared block declarations and dynamic options. The script supports named imports and inline keyed declarations. Dynamic shapes require manual review. It never connects to a database.
