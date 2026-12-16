# Models, modules, and providers

Declare each model with `defineModel()` and register it in `app.config.ts` or a module. Use a singular camelCase name. The filename convention is `article.many.ts` or `homepage.single.ts`. Only the declaration determines cardinality. Set `single: true` for one logical document across locales.

New IDs use the snake_case model prefix. Set `idPrefix: 'prd'` to override it. Use distinct prefixes of 1–63 lowercase letters with optional internal underscores. Existing IDs stay unchanged. A change to a model name or field key needs a reviewed migration. Keep the existing registration until data, references and historical snapshots have been reconciled.

## Module-owned field types

Use `defineField` to register a **type** in the module's `fields`. Use the type name in the model's keyed field declaration. For example, a venue can share its code across locales while translating its title and linking to the starter's article model.

```ts
import { defineField, defineModel, defineModule, reference, text } from 'aonida'
import { z } from 'zod'

const venueCode = defineField({ type: 'venueCode', dataType: 'string', referenceFree: true })
const venue = defineModel({
  name: 'venue',
  fields: {
    title: text({ required: true }),
    code: { type: 'venueCode', localized: false, rules: z.string().regex(/^V[0-9]+$/) },
    story: reference({ to: 'article' }),
  },
})

export const catalog = defineModule({ name: 'catalog', fields: [venueCode], models: [venue] })
```

Register `catalog` in the application's `modules` and keep `article` registered. Only declare `referenceFree: true` for values that never contain document references. Review and apply the generated migration before editing the model. For a custom Dashboard editor, register the same type in the browser extension's `fields` array with its `component`. The server still validates submitted values.

## Validation

Use Zod 4 schemas for field rules, cross-field model rules, Operations, Events, and Jobs. A field's `required` flag remains a model semantic: it is enforced by publication and other completeness checks, while drafts can be saved incomplete. Field rules validate values supplied for that field; model rules validate the assembled document. For rules that should run while a draft is incomplete, model schema keys must allow omission (for example with `.optional()`), while field `required` and publication checks continue to enforce completeness. Localized rules run against the selected locale without materializing fallback values.

```ts
import { defineModel, text, integer } from 'aonida'
import { z } from 'zod'

const article = defineModel({
  name: 'article',
  fields: {
    title: text({ required: true, rules: z.string().min(3) }),
    start: integer(),
    end: integer(),
  },
  dashboard: { layout: { primary: ['title', ['start', 'end']] } },
  rules: z.object({ start: z.number().optional(), end: z.number().optional() }).superRefine((value, context) => {
    if (value.start !== undefined && value.end !== undefined && value.end < value.start) {
      context.addIssue({ code: 'custom', path: ['end'], message: 'End must be after start.' })
    }
  }),
})
```

Rules validate the original value; parsed output is discarded and is never written back to model data. Use schemas that validate the value as stored rather than relying on coercion to define persistence. Keep database constraints and transactions for authoritative integrity. Validation failures expose stable structured issue codes, paths, and messages; input values and arbitrary Zod metadata are not returned to callers.

Register modules explicitly in `modules`. Set `modules: { required: ['media'], optional: ['notifications'] }` on a module to order its dependencies. Explicitly register every required module. Omit the dependency object when empty. Register each model once, either standalone or in its owning module. Document references do not determine startup order. A module may contribute models, field types, model extensions, `defineOperation()` operations, lifecycle hooks, translations, jobs, events, permissions, and Dashboard contributions when those contracts are implemented by the module. Operation names are unique across the resolved module graph.

```ts
import { defineModule, defineOperation } from 'aonida'
import { z } from 'zod'

const lookup = defineOperation({
  name: 'catalog.lookup',
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
  access: { permission: 'documents:read' },
  run: ({ input }) => ({ id: input.id }),
})

const catalog = defineModule({ name: 'catalog', operations: [lookup] })
```

Execute the registered operation with `await app.api.execute('catalog.lookup', input, { actor })`. Named execution uses the same Zod input validation, Actor checks, authorization, transaction propagation, output validation, and error handling as passing `lookup` directly. An output schema is optional; when supplied, a mismatch fails the operation before commit and returns a safe `INVALID_OPERATION_OUTPUT` error without exposing the invalid value. With a concrete module registry, the literal name infers the input and result. A dynamic string returns `Promise<unknown>`. Pass the Operation object to retain inference when the registry has been widened. Registration does not create an HTTP route or grant authorization.

Modules initialize in dependency order after the App has been composed. Use `setup({ app, signal })` for resources owned by one App instance and return an async disposer; shutdown aborts the signal, drains in-flight application work, and invokes disposers in reverse order before closing database and provider resources. If setup fails, the same cancellation and drain precede disposal of initialized modules. A setup function that throws before returning its disposer must release its own partial acquisitions. Keep module-owned services in the module's own closure and pass dependencies explicitly to module factories; the framework does not provide a service locator or a per-module container. Declare Event contracts in `events`. Each `subscriptions` entry registers listeners on one App and may return a disposer. Native contributions retain their stored identities across code moves.

Select adapters in the optional `providers` object in `defineConfig`.

| Provider | Configuration |
| --- | --- |
| `email` | Email adapter, such as `smtpAdapter(...)`. The console sink remains the default. |
| `storage` | Use one adapter or a map of named adapters. Uploads use `media`, then `default`, then Local Storage when neither is configured. `private` can hold private transfer artifacts; `archive` is available for application-owned archival workflows. Production local uploads require an explicitly configured durable filesystem adapter. |
| `translation` | Translation adapter, such as `deeplTranslationProvider(...)`. Set limits and external-content opt-in in the separate `translation` policy. |
| `upload` | Optional direct upload transport settings for a compatible storage adapter. |

Provider credentials stay in server configuration. PostgreSQL owns native job state, and the optional BullMQ runner is started explicitly with the native Jobs API.

Built-in server modules live in `packages/modules/`. Identity and Access Management owns access policy and role resolution, Content owns document operations and publication, Media owns assets and references, Jobs owns execution records and scheduling, Notifications owns the inbox and comments, and Localization owns project language policy and translation. Ordering, taxonomy, and redirects each own their records and operations. PostgreSQL composition supplies the same connection and transaction to module repositories.

Use `author: reference({ to: 'author' })`, `categories: reference({ to: 'category', many: true })` or `destination: reference({ to: ['article', 'page'] })`. Register every target. Requiredness governs absence. Managed Content operations check assigned targets transactionally. Resolve incoming dependencies before removing a target. For legacy weak edges, inventory missing targets by document, locale, stage and field path. Restore, reassign or explicitly detach each unresolved value before changing the declaration. Retain historical snapshots and verify both draft and published content. Run `aonida references:reindex <model> --json` after remediation. It verifies live links in batches and rolls back the rebuild on failure. Legacy weak metadata remains available for diagnosis and no longer exempts a live reference from integrity checks.

App composition accepts declarations and provider instances; importing module or provider declarations does not activate unrelated application resources. App supplies the supported built-in defaults for a normal consumer application.

The optional import/export module owns JSON, CSV and XLSX import and export, plus its background jobs. Register `importExportModule` in `modules`. Background operations require the native PostgreSQL job store and explicitly private, durable `providers.storage.private`; without it, bounded synchronous operations remain available and background operations are not advertised.

Authentication is the native `auth` module. Better Auth is composed internally by that module; projects configure authentication policy through `authentication` and should not register a separate authentication provider. `app.auth` exposes the application authentication boundary, while IAM operations remain permission-checked through the Admin API and module operations.

`app.notifications` owns persistent in-app notifications. Notification email is not currently a registered delivery channel. `app.email.send(...)` performs synchronous provider delivery and resolves with the provider's acceptance result; it does not enqueue mail. Queue delivery must be explicitly scheduled by the calling feature, and a missing email adapter uses a development sink rather than blocking unrelated application startup.

`app.locale` combines project locale management and optional translation suggestions. Localized content remains available without a translation provider; translation requests fail explicitly when no translation adapter is configured. A timeout or cancellation stops the local wait and signals the adapter. The provider may still process or bill the request. The framework does not retry or save suggestions automatically.

Browser processing, media storage, upload transport, and optional server processing remain separate capabilities.

Assign `createServerMediaProcessor(...)` from `aonida/media/server-processing` to `media.serverProcessor` to enable explicit server conversion. Browser processing remains the default. Image processing uses the optional Sharp dependency. Audio, video and poster processing use administrator-provisioned FFmpeg and ffprobe executables. Cancellation observed before the processor returns prevents rendition creation. Once persistence begins, check the stored result before retrying. Processing policy belongs to `media`; storage and upload transport remain independent provider selections.

Existing media and renditions retain their stored provider IDs and object keys. Keep the existing provider ID and backend when updating the configuration. If an installation has media on several providers, move those objects and update their references before switching to a single provider.

## Managed Media

Register an upload model, for example `defineModel({ name: 'asset', upload: true, localization: 'none', fields: { title: text() } })`. Declare `cover: media()` or `images: media({ many: true })`. With multiple upload models specify `to: 'asset'`. The single value is a managed usage and the ordered form uses rows with an `asset` usage. Inside an authorized execution use `await app.media.upload({ file })`. At the request boundary supply the authenticated Actor as the second argument `{ actor }`. Pass `model` when the destination is ambiguous. Use the same Actor options for reads and deletes. Role-authorized list calls must specify the upload models in `models`. The Local API reserves reconciliation, direct transfer lifecycle and server-side rendition processing for authenticated Super Admins. These native maintenance operations do not carry a record-scoped context.

## Raw storage

Use `providers: { storage: localStorage() }` for one store. For separate destinations, assign stable provider IDs and distinct directories.

```ts
const config = defineConfig({
  database: { url: env.DATABASE_URL! },
  providers: {
    storage: {
      default: localStorage(),
      backups: localStorage({ id: 'backups', directory: './data/backups' }),
    },
  },
})
const app = await createApp(config)
try {
  await app.storage.put('exports/report.pdf', bytes)
  const backup = app.storage.use('backups')
  await backup.put('report.pdf', bytes)
} finally {
  await app.close()
}
```

The raw API supports byte arrays and streams. Use `get`, `stat`, `exists`, `delete` and asynchronous `list({ limit, after })` on the selected store. The default limit is 100 and the maximum is 1,000. Pass the last key from the previous page as `after`. Managed-only providers can reject unsupported raw operations. Unknown names fail explicitly. Providers must implement an isolated `raw` adapter to support raw operations. LocalStorage keeps managed objects inaccessible to raw keys, limits logical keys to 140 UTF-8 bytes and rejects empty or relative path segments. Use `app.media` for managed resources.

## Registered migrations

Set `migrations: 'owners/product'` on a model or `migrations: 'owners/catalog'` on a module to register an independent manifest. Paths are relative to the application migration directory. Put reviewed MikroORM migrations in the owner's `orm/` subdirectory. Owner IDs are `model:product` and `module:catalog`. Use unqualified table names in owner SQL. A model manifest must create its complete physical schema. Application migration generation excludes those models.

Use `aonida migration:status --json` to inspect histories and `aonida migrate` to apply reviewed changes. Each owner commits separately. Reverse only a latest reversible migration with `aonida migration:rollback module:catalog MigrationName`. Removing a registration preserves stored data. Reinstall with the original identity and immutable manifest. A public table collision blocks owner readiness. Do not switch an existing public model to owner storage until an explicit reviewed data migration has reconciled its tables.
