# Framework and Model Engine

## Use Cases

- Register an application model before extracting a reusable package.
- Add a field to a package in one application while other instances keep their original schema.
- Reuse browser-safe input checks while retaining server validation and publication rules.

## Example Usage — start with one model

The following snippets form one application. Keep them together or move each primary declaration to its own file with a default export. Only the registered declarations participate in the app.

```ts
import { Config, Model, Module, createApp } from 'aonida'
import { z } from 'zod'
import { boolean, decimal, reference, text, textarea } from 'aonida/fields'

const title = text().trim().min(1)
const articleForm = z.object({ title: title.inputSchema })
const Article = Model({ name: 'articles', schema: { title } })
const minimal = Config({ models: [Article] })
```

Config validates offline. Opening an App Instance requires a PostgreSQL connection, normally supplied by DATABASE_URL, and a migrated installation. Follow [installation](installation.md) and [migration review](migrations.md). Never start an HTTP request with an unverified actor.

## Extract a module and extend a package

```ts
const Exhibit = Model({
  name: 'exhibit',
  allowExtensions: ['museum'],
  schema: {
    title: text().trim().min(1).max(200),
    description: textarea().optional(),
    price: decimal().optional(),
    featured: boolean().default(false),
    related: reference('exhibit', { many: true, required: false }),
  },
})
const Atlas = Module({ name: 'atlas', models: [Exhibit] })
const Inventory = Exhibit.extend({ schema: { inventoryNumber: text().optional() } })
const installed = Config({ models: [Article], modules: [Atlas] })
const customized = Config({ models: [Article], modules: [Atlas], extensions: [Inventory] })

const Museum = Module({
  name: 'museum',
  modules: { required: ['atlas'] },
  models: [Article],
  extensions: [Inventory],
})
const reusable = Config({ modules: [Museum, Atlas] })
```

A model name is the stable permission, storage and route identity. Preserve names, table mapping, field keys, access rules, migration ownership and defaults when moving a declaration. A plain move should produce an empty migration plan. Renaming a field, changing scope or moving migration manifests is a separate operation.

An application may compose its own extensions. A contributing package needs the model owner's allowlist and a direct dependency on the owning module. Missing targets, duplicate keys and repeated contributions fail during compilation. Install a nullable or optional addition first and backfill populated tables before making it mandatory. Review stored values, snapshots and indexes before removing an extension. Disabling a package does not authorize dropping its data.

## Defaults, technical records and history

```ts
const Settings = Model({ name: 'settings', singleton: true, schema: { siteName: text() } })
const Session = Model({ name: 'sessionRecord', technical: true, schema: { key: text() } })
const config = Config({
  database: { url: process.env.DATABASE_URL! },
  defaults: { model: { localization: true, lifecycle: { drafts: false, revisions: true } } },
  models: [Settings, Session],
  modules: [Atlas, Museum],
})
export default config
```

An omitted option inherits its category. Localization accepts true for document scope, false for none, or the scope names document, field and none. Lifecycle actions merge per key. A boolean replaces the corresponding drafts or revisions policy. Draft options inherit omitted keys. Revision retention belongs to revisions.max. Arrays and validation callbacks stay on their owners. Defaults reject unsupported keys including singleton. Technical records and upload collections skip editorial defaults. Native Auth sessions use dedicated Auth storage.

A singleton has one logical identity across translations. A read may return null. The first valid update initializes it. Concurrent initializers must handle a conflict by reading again. Supply the current expected version for subsequent changes. Creation, general deletion and duplication are unavailable. History is independent of publishing. Enabling an action still requires authorization.

## Module Services

```ts
const Reporting = Module({
  name: 'reporting',
  version: '1',
  extensionPoints: { exporters: z.strictObject({ name: z.string(), copies: z.number().int().positive().default(1) }) },
  api: ({ contributions }) => ({ names: () => contributions.exporters.map(item => item.name) }),
})
const Labels = Module({
  name: 'labels',
  extensions: [Reporting.extend({ exporters: [{ name: 'labels' }] })],
})
async function run() {
  const app = await createApp(Config({ ...config, modules: [...config.modules, Reporting, Labels] }))
  try {
    return app.services.reporting.names()
  } finally {
    await app.close()
  }
}
```

The owner declares synchronous Zod schemas for named contributions. Each name is unique within its point. Versions must match exactly, including an omitted version. Contributions supply data before setup and confer no runtime permission to call another service. An absent contribution gives the owner an empty list. Dependencies in modules.required control setup order. An initialization cycle fails with a path. Circular model references need no circular module dependencies.

Register cleanup with onDispose as resources are acquired. The host unwinds failed setup and drains work before normal shutdown. Use app.withRequest for authenticated requests, app.run for explicit background scopes and app.services for inferred public methods. Never assume a process-wide default app. Private module services stay in their owner's closure.

## Validation and data

Fields are required by default. The zero-argument text, textarea, number, integer, decimal and boolean builders support optional, nullable, nullish, default and refine. Finish with one presence or default modifier. Nullable requires a key and accepts null. Optional permits omission and rejects explicit null. Legacy option objects with required set to false retain their previous null behavior. Decimal values use exact strings. Numeric bounds apply to number and integer. String trim and synchronous string transformations normalize submitted values once. String constraints preceding a transformation check the input. Later constraints and asynchronous refinements check the resulting candidate. A field's validate schema checks values without replacing persisted data. Use model validate for cross-field checks. Run server checks even when Dashboard form validation succeeds.

### TanStack Form and Standard Schema

Use a shared, browser-safe field declaration for client validation. The six chainable builders expose a native Zod 4 `inputSchema` for submitted values. In TanStack Form, use `defaultValues: { title: '' }` and `validators: { onChange: articleForm }` with the first example. Choose `onChangeAsync` for asynchronous refinements. Form validation does not replace the submitted values. Send the original input to the server so a transform runs only once on the write path. Keep transformations pure. Defaults are assigned by the server, so a field with a default accepts omission in the form.

Keep contextual validation, secrets and database access on the server. Never import an application configuration into a form. For an option-object field, share a standalone Zod schema through `validate` when its checks are safe for the browser. The form covers only shared input rules. Authorization, relationship integrity, uniqueness and publication checks still run on the server.

### Inference and scale

Groups merge by key on update. An optional group can still have required children. A submitted array or block list replaces the whole list, so each row must be complete on a non-draft model. Preserve row IDs under their original parent and block type. Drafts may omit required values until publication. Publication distinguishes a missing nullable key from an explicit null.

Read shapes permit omitted and redacted values. Write types distinguish required keys, defaults and explicit nulls. Keep literal declarations through Config to infer model names, extension fields, select values and available actions. At large scale, export models individually and compose `const config = Config({ models })` inside the application. The TypeScript compiler can exceed its declaration serialization limit when exporting an inferred configuration with 1,000 nested model declarations. This is a compiler limit on a particular declaration shape.

If a host requires a default export, import `type AppConfig` from `aonida`, declare `const runtimeConfig: AppConfig = config` and use `export default runtimeConfig`. Call `createApp(config)` locally to keep exact completions. A consumer importing the widened default sees only the general configuration contract. Keep the ordinary inferred export for smaller apps where the complete declaration fits.

Use [the field inventory](field-inventory.md) for all factories and their restrictions. Use reference for one target or ordered multiple values. Field identity distinguishes two links to the same target. Preserve field paths when migrating. Permissions still restrict expansion. See [models and providers](models-modules-providers.md) for custom fields, renderers, localization and package contracts.

## Migrate existing applications

Replace the collection constructor with Model and the singleton constructor with Model plus singleton set to true. Rename the top-level keyed fields option to schema. Keep nested fields maps. Explicitly mark formerly optional writable fields, including children. Review presets and custom builders. Replace module lookups on a created app with named app.services properties. Use app.run or a request scope for native services. Regenerate SDK declarations and compare the SQL plan against a populated copy before deploying.
