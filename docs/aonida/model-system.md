# Model declarations and migration

Import `Model` from `aonida` and field factories from `aonida/fields`. Each example below is a separate file. Register the imported declarations in the application's `models` list or in the owning module's `models` list. Keep the same logical names when moving files.

## Start with a record

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export default Model({ name: 'categories', schema: { title: text() } })
```

An ordinary declaration starts with CRUD, both timestamps, no localization, no automatic public read, no drafts and no revision history. The name is also the registry ID. Existing prefixes and physical names are part of the stored identity. A field key supplies the field name. See the [field matrix](field-inventory.md) for storage, query and editor differences.

## Apply application policy

```ts
import { Config, Model } from 'aonida'
import { text } from 'aonida/fields'

const Category = Model({
  name: 'categories',
  lifecycle: { actions: { delete: true } },
  schema: { title: text() },
})

export default Config({
  database: { url: process.env.DATABASE_URL! },
  defaults: { model: {
    timestamps: true, localization: false,
    lifecycle: { drafts: false, revisions: { max: 100 }, actions: { delete: false } },
  } },
  models: [Category],
})
```

The example keeps history and permits deletion for categories. Access policy still applies. Resolution runs separately for each application. Only `timestamps`, `localization` and `lifecycle` are defaults. Omit an option to inherit it. Explicit `false` clears the feature. At the lifecycle root this resets action overrides too. Inspect effective settings and their origins with `bun run aonida models:inspect categories`.

Use `localization: true` for field localization with localized fields by default. Set `localized: false` for shared values. Explicit `'field'` preserves the earlier opt-in field convention. Explicit `'document'` preserves document localization. Neither fallback strings nor translated labels establish a unique key.

## Declare a publication

```ts
import { Model } from 'aonida'
import { boolean, integer, relationship, slug, text, textarea } from 'aonida/fields'

export default Model({
  name: 'articles',
  localization: true,
  lifecycle: {
    drafts: { autosave: { debounce: 1200, maxWait: 5000 } },
    revisions: { max: 100 },
    actions: { delete: false },
  },
  schema: {
    title: text().trim().min(3).max(200),
    slug: slug({ computed: ({ data }) => data.title, unique: true }),
    summary: textarea().max(500).optional(),
    category: text({ index: true }),
    featured: boolean({ default: false, localized: false }),
    priority: integer({ default: 0, localized: false }),
    authors: relationship({
      model: 'reviewers', multiple: true, localized: false,
      validate: ({ schema }) => schema.min(1).max(5),
    }),
  },
  indexes: [{ on: ['featured', 'priority'] }],
})
```

Register a separate business model named `reviewers` with these examples. An Auth identity is a separate contract. The target is an ID on write. With `multiple: true` supply an ordered list. Omit a key to keep current edges during a patch. An explicit list replaces them. For polymorphic targets use `model: ['articles', 'categories']` and entries with `model` and `id`. Add a keyed `schema` to a multiple single-target relationship to store rows with `target` and `metadata`. Retain row IDs on edits.

The composite index uses two shared scalar columns. A localized key cannot share a PostgreSQL index with a shared key. The following non-localized declaration also demonstrates an existence predicate. The predicate tests SQL nullness. Whitespace and empty strings are values.

```ts
import { Model } from 'aonida'
import { datetime, text } from 'aonida/fields'

export default Model({
  name: 'inventory',
  localization: false,
  timestamps: { createdAt: true, updatedAt: false },
  schema: {
    collectionCode: text(), inventoryNumber: text(), category: text({ index: true }),
    externalId: text({ unique: true }).optional(), archivedAt: datetime().optional(),
  },
  indexes: [
    { on: ['collectionCode', 'inventoryNumber'], unique: true },
    { on: ['category', 'createdAt'], where: { field: 'archivedAt', exists: false } },
  ],
})
```

## Validate values

```ts
import { Model } from 'aonida'
import { array, email, group, text } from 'aonida/fields'

export default Model({
  name: 'addresses', localization: false,
  schema: {
    address: group({ schema: { city: text(), postcode: text().trim().min(1) } }),
    contacts: array({
      schema: { name: text(), email: email(), backup: email().optional() },
      validate: ({ schema }) => schema.max(20),
    }),
  },
})
```

Required fields must be supplied on complete writes unless generated or defaulted. Use `.optional()` to allow omission, `.nullable()` to allow null and `.nullish()` for both. In scalar SQL columns an unset nullable value and explicit null have the same physical representation. A non-nullable column with SQL NULL represents absence on read. For mandatory nonblank text use `.trim().min(1)`. Zero and false are present values.

Use static field chains before presence wrappers. A contextual `validate` receives the native schema and asserts the resulting candidate. Return a schema, including one with asynchronous refinements. Output-changing assertions fail. A model-level direct Zod object must preserve undeclared keys if it validates a subset. Prefer a model factory for cross-field rules. For a conditional requirement, check the owning object so missing values are visible.

```ts
import { Model } from 'aonida'
import { email, integer, relationship, text, textarea } from 'aonida/fields'

export default Model({
  name: 'reservations', localization: false, lifecycle: false,
  schema: {
    code: text({ unique: true }).trim().min(1),
    seats: integer().min(1),
    notes: textarea().max(800).optional(),
    externalCode: text().nullable(),
    contact: email().nullish(),
    minGuests: integer().min(1),
    maxGuests: integer().min(1),
    organizer: relationship({ model: 'reviewers' }),
    attendees: relationship({ model: 'reviewers', multiple: true, validate: ({ schema }) => schema.max(50) }),
  },
  validate: ({ schema }) => schema
    .refine(data => data.minGuests <= data.maxGuests,
      { path: ['maxGuests'], error: 'Maximum must cover the minimum.' })
    .refine(data => !data.attendees.includes(data.organizer),
      { path: ['attendees'], error: 'The organizer cannot also be an attendee.' }),
})
```

Inline factories are server code. Use [browser-safe rule modules](forms.md#shared-field-rules) and `withRules` for inferred sibling keys and client behavior. A model validator sees the complete declared field map. Standalone builder callbacks cannot infer all sibling keys from a future application config. The advanced `validate.shared` and `validate.server` pair executes in order on the server. It does not distribute closures to the browser. For typed server projections pass the imported target declaration as `model` with the advanced validator. The resolver accepts only candidate IDs, performs scoped reads and returns the selected fields in input order. Eligibility is checked during assignment. Continuous eligibility needs an additional rule on target changes.

A stored scalar `computed` callback reads candidate data. Return undefined for incomplete dependencies. Supply no user value for an automatically calculated field. A slug resolver normalizes its result. The existing publication slug mode supports manual overrides and regeneration. General resettable scalar overrides are unavailable.

## Choose a profile

- Use `singleton: true` for one identity across locales. Open the editor directly. Initialize via the singleton write path. Collection duplication, ordering, hierarchy and upload configuration do not apply.
- Use `dashboard: false` to suppress automatic Dashboard discovery for an ordinary model. It does not grant or revoke API access.
- Use `internal: true` for infrastructure metadata. Omit timestamps, localization, lifecycle, content and Dashboard options entirely. The model skips app defaults and automatic document discovery. Provide private access through an authorized module service with its own persistence operations. There is no automatic private CRUD API. External Auth tables stay under Auth migrations.
- Use `lifecycle.revisions: true` for history without drafting. A maximum of zero keeps unbounded history. Use false to disable history. Draft autosave defaults to 800 ms debounce and 5000 ms maximum wait. Timings are integers with 250 ≤ debounce ≤ maxWait ≤ 60000 ms. Set autosave to false for manual saves.
- Register operation hooks on the owning module. Use durable work for external effects. See [module registration](models-modules-providers.md), [permissions](authorization-publication.md) and [workflows](workflows.md).

## Upgrade existing declarations

1. Record effective locale mode, lifecycle, IDs, table names, defaults, requiredness, public grants and active provider names before conversion. Preserve every existing explicit public opt-in. Avoid adding a new public field by inheritance.
2. Replace `Model.collection` and `Model.singleton` with `Model` and the singleton flag where applicable. Rename model, group, array and association `fields` to `schema`. Block definitions and module extensions retain their own `fields` contract. Replace `reference(to, { many })` with `relationship({ model: to, multiple })`. Keep Media options separate.
3. Replace `defaultValue` with `default`, and index `fields` with `on`. Explicitly mark formerly optional fields. Review existing nulls, empty collections and nested rows. Check every validator that used to transform its input. Revisit slug source configuration and existing URL overrides. Choose debounce and maximum wait deliberately when converting periodic saves.
4. Review the [migration plan](migrations.md) against populated disposable data. Verify anonymous and authorized reads, conflicts, drafts, historical edges and restore. Preserve old storage until checks pass. Disabling timestamps excludes clock index keys. The underlying document store still maintains clocks for ordering and versioned reads.
