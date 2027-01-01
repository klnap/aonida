# Models, modules, and providers

Use `Model()` for a collection and `singleton: true` for one logical document across locales. Prefer singular camelCase names. Existing IDs such as `articles` and `site-settings` keep their spelling. File suffixes such as `.many.ts` and `.single.ts` are optional. Import each model explicitly and register it once, either in the application's `models` or through a module.

## Application configuration

Use [providers.cache](caching.md) for optional Memory, local persistent SQLite, PostgreSQL, Redis or Valkey result storage. SQLite only stores disposable cache data. The application database remains PostgreSQL.

This complete `app.config.ts` uses one registry for both kinds. Split the declarations into files and import them directly as the project grows.

```ts
import { Config, Model, Module } from 'aonida'
import { boolean, group, reference, richText, text } from 'aonida/fields'

const author = Model({ name: 'author', schema: { name: text({ required: true }) } })
const article = Model({
  name: 'article',
  allowExtensions: ['review'],
  localization: 'field',
  lifecycle: { drafts: true, revisions: true },
  access: { delete: false },
  schema: {
    title: text({ required: true, localized: true }),
    body: richText({ required: false }),
    featured: boolean({ required: false, defaultValue: false, localized: false }),
    author: reference('author', { required: true }),
    related: reference('article', { required: false, many: true }),
    seo: group({ required: false, fields: { description: text({ required: false }) } }),
  },
})
const homepage = Model({
  singleton: true,
  name: 'homepage',
  lifecycle: { actions: { delete: false } },
  schema: { title: text({ required: false }), lead: reference('article', { required: false }) },
})
const editorial = [author, article] as const
export const review = Module({
  name: 'review',
  blocks: [{ id: 'notice', fields: { message: text() } }],
  extensions: [article.extend({ schema: { reviewed: boolean().optional() } })],
})
export default Config({
  database: { url: process.env.DATABASE_URL! },
  models: [...editorial, homepage],
  modules: [review],
})
```

Writable schema fields are required by default. Set `required: false` for an optional field. Identifier requiredness is managed by the compiler. Computed and generated fields are read-only. Complete writes and publication enforce requiredness. Incomplete drafts may omit fields.

To migrate existing declarations, replace the collection constructor with `Model`, add `singleton: true` for a single record and rename the outer field map to `schema`. Keep nested `fields`, model names, field keys, table names, migration ownership and ID prefixes unchanged. Explicitly mark formerly optional fields, including nested fields and contributions. Run type generation and inspect a schema diff before applying migrations.

Field keys supply names and declaration order. Use the same keyed form in groups, array items, blocks and module extensions. Keep ordered alternatives and table columns as lists. A reference takes a target ID or a nonempty tuple of targets, then optional settings. String IDs support circular relationships. The registry checks target existence when the application compiles.

Keep inferred declarations and use `as const` for grouped registrations. Passing the result of `Config` to `createApp` preserves model names, field selections, nested input types and registered module APIs. A broad `Model[]` annotation discards literal information. The example shares the featured flag across locales. The article access rule denies deletion and the homepage lifecycle disables the action itself. See [authorization and publication](authorization-publication.md) for those independent checks.

New IDs use the snake_case model prefix. Set `idPrefix: 'prd'` to override it. Use distinct prefixes of 1–63 lowercase letters with optional internal underscores. Existing IDs stay unchanged. A change to a model name or field key needs a reviewed migration. Keep the existing registration until data, references and historical snapshots have been reconciled.

## Module-owned field types

Use `FieldType` to register a **type** in the module's `fields`. Use the type name in the model's keyed field declaration. For example, a venue can share its code across locales while translating its title and linking to the starter's article model.

```ts
import { FieldType, Model, Module } from 'aonida'
import { reference, text } from 'aonida/fields'
import { z } from 'zod'

const venueCode = FieldType({ type: 'venueCode', dataType: 'string', referenceFree: true })
const venue = Model({
  name: 'venue',
  schema: {
    title: text({ required: true }),
    code: { type: 'venueCode', localized: false, validate: z.string().regex(/^V[0-9]+$/) },
    story: reference('article', { required: false }),
  },
})

export const catalog = Module({ name: 'catalog', fields: [venueCode], models: [venue] })
```

Register `catalog` in the application's `modules` and keep `article` registered. Only declare `referenceFree: true` for values that never contain document references. Review and apply the generated migration before editing the model. For a custom Dashboard editor, register the same type in the browser extension's `fields` array with its `component`. The server still validates submitted values.

## Reusable field presets

### Example Usage

A distributor can apply the same stock code rules to products and spare parts. A preset is a function that returns an existing field declaration.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const sku = (options: { unique?: boolean; required?: boolean; maxLength?: number } = {}) =>
  text({ maxLength: 64, trim: true, case: 'upper', ...options })

export const part = Model({
  name: 'part',
  localization: 'none',
  schema: { code: sku({ unique: true, required: true }) },
})
```

Submitting `" ab-1 "` stores `"AB-1"`. A second record with `"AB-1"` conflicts with the unique index. The preset retains the standard text editor, field permissions, revision behavior and scalar filtering. Register a module-owned field type when the application needs a separate editor or storage contract.

## Validation

Replace `rules` with `validate` on fields and models. Existing Zod schemas can be reused unchanged. The old key is rejected at initialization.

Use Zod 4 schemas for field rules, cross-field model rules, Operations, Events, and Jobs. A field's `required` flag remains a model semantic: it is enforced by publication and other completeness checks, while drafts can be saved incomplete. Field refinements and model checks run against the assembled document, including unchanged values. For rules that should run while a draft is incomplete, model schema keys must allow omission (for example with `.optional()`), while field `required` and publication checks continue to enforce completeness. Localized rules run against the selected locale without materializing fallback values.

```ts
import { Model } from 'aonida'
import { text, integer } from 'aonida/fields'
import { z } from 'zod'

const article = Model({
  name: 'article',
  schema: {
    title: text({ required: true, validate: z.string().min(3) }),
    start: integer({ required: false }),
    end: integer({ required: false }),
  },
  dashboard: { layout: { primary: ['title', ['start', 'end']] } },
  validate: z.object({ start: z.number().optional(), end: z.number().optional() }).superRefine((value, context) => {
    if (value.start !== undefined && value.end !== undefined && value.end < value.start) {
      context.addIssue({ code: 'custom', path: ['end'], message: 'End must be after start.' })
    }
  }),
})
```

Rules validate the original value; parsed output is discarded and is never written back to model data. Use schemas that validate the value as stored rather than relying on coercion to define persistence. Keep database constraints and transactions for authoritative integrity. Validation failures expose stable structured issue codes, paths, and messages; input values and arbitrary Zod metadata are not returned to callers.

## Application modules

A CMS can omit `modules`. Import definitions directly from a local file, a workspace or an installed npm package. Named exports can share one package. Importing still requires the package to exist, even for a disabled registration. A name in a dependency list does not import, install or enable its implementation.

```ts
import { createApp, Config, Module } from 'aonida'
import { z } from 'zod'

export const inventory = Module({
  name: 'inventory',
  title: 'Inventory',
  description: 'Stock limits',
  version: '1.0.0',
  author: 'Example team',
  license: 'Proprietary',
  options: z.strictObject({ limit: z.number().int().positive().default(30) }),
  services: {
    stock: ({ options }) => ({ permits: (units: number) => units > 0 && units <= options.limit }),
  },
  api: ({ services }) => ({ available: (units: number) => services.stock.permits(units) }),
})

// These types can also be imported from a lightweight contracts package.
type Peers = {
  inventory: { available(units: number): boolean }
  calendar: { open(): Promise<boolean> }
}
export const loans = Module<Peers>()({
  name: 'loans',
  modules: { required: ['inventory'], optional: ['calendar'] },
  api: ({ modules }) => ({
    async canLend(units: number) {
      const open = await modules.optional('calendar', calendar => calendar.open())
      return open !== false && modules.get('inventory').available(units)
    },
  }),
})

const payments = Module({
  name: 'payments',
  options: z.strictObject({ apiKey: z.string().min(1) }),
})
const config = Config({
  database: { url: process.env.DATABASE_URL! },
  modules: [loans, inventory({ limit: 12 }), payments({ enabled: false })],
})
const app = await createApp(config)
try {
  const available = await app.services.loans.canLend(5)
  console.log(available, app.services.payments !== undefined)
} finally {
  await app.close()
}
```

For separate files, use ordinary imports such as `import inventory from './modules/inventory.js'` for a default export or `import { inventory, loans } from '@example/modules'` for named exports. Keep registration explicit and module files free of startup side effects.

Use a unique camelCase name. Metadata strings other than the name are optional. A license can be proprietary. Keep secrets in server options. The framework reserves `enabled`, rejects unknown options and validates active registrations with a synchronous Zod object. Supply plain data, including any environment values, and use Zod defaults or transforms for the factory's parsed options. The input type controls configuration calls. With defaults, `inventory`, `inventory()` and `inventory({ enabled: true })` are equivalent. A required key must be supplied for an active registration. Disabling skips operational option parsing, so it needs no live credentials.

### editorial-workflows

Import `editorialWorkflowsModule` from `aonida` and register it once in `modules`. The module is optional. Registration alone does not enforce approval before publication.

The deprecated `editorialModule` and `reviewsModule` exports refer to the same registration. Keep `reviews` as the runtime dependency and operation namespace for compatibility. If your application declares its own `reviews` or `editorial` module, resolve that naming conflict before adding editorial-workflows. Do not rename stored grants or replay migrations. The owner remains `module:editorial`, and `editorial:administer` and `editorial:participate` remain separate permissions.

Use `editorialWorkflowsModule({ allowedModelIds: ['articles', 'products'] })` to restrict the eligible models. Each model must already support drafts, publishing, and the create, update and publish actions. The module leaves lifecycle settings unchanged. Choose `independent` or `joint` language review when any selected model uses localization.

Editors use the approval icons next to Publish in the document toolbar. Expand **Review history** to see the authorized decisions, steps, reasons and rounds. For an unbound definition, start a run with `reviews.startRun` and its explicit definition ID. A joint review of retained translations supplies `source: { kind: 'revision', ids: { en: englishRevisionId, pl: polishRevisionId } }`, with one revision ID for each sorted locale in `locales`. Use `reviews.getRun` for current permissions and `reviews.actOnRun` with the returned version for a decision. A change to the selected content requires resubmission. An approval alone has no public effect.

An authenticated human with `editorial:administer` can use `reviews.list`, `reviews.read` and `reviews.validate`. Use `reviews.create` with `expectedVersion: 1` to seed a draft. Use `reviews.saveDraft` and `reviews.setBindings` with the current draft version. Omitting `languageReview` from `setBindings` keeps the current choice. Pass `null` to clear it explicitly. On conflict, read the latest version and reconcile local edits before retrying. Reviewer selectors resolve against active users with `editorial:participate`. Validation counts distinct eligible users across teams, roles and direct selections.

`reviews.clone` creates an unbound draft. `reviews.archive` requires both draft and active bindings to be clear. Binding edits affect only the draft. `reviews.activate` revalidates an unbound definition and makes it available for explicit selection by ID. Open runs keep their original definition version. Activation rejects changes to publication bindings until publication enforcement is available. Registration starts no review workers.

If an existing active binding cannot resolve, suspend publication for the affected model. Restore the module registration, model identity and reviewer access, then validate the definition again. Preserve the active version and its history. Do not delete binding rows or treat an unresolved binding as approval.

### Resolution and ownership

Required edges determine initialization order. Missing or disabled requirements, duplicate names or edges, self-dependencies and required cycles fail startup. Optional edges apply at runtime only. This permits mutual optional dependencies and a required edge with an optional return edge. During startup only already initialized direct requirements can be looked up. Call public methods after startup. Optional lookups during setup fail explicitly, even if registration order happens to put the target first.

Each App has a distinct registry. Keep the inferred config type for autocomplete. A module uses `Module<Peers>()` for independently compiled peer contracts. A name without a supplied peer contract gives `unknown`. Check the contract against its implementation in integration tests. Only direct dependencies are visible, including through the module's `app.modules` and operation's `ctx.app.modules`. Undeclared access throws even for `has`. These boundaries prevent accidental coupling in trusted code. They cannot isolate arbitrary JavaScript or prevent direct imports.

- `get(name)` returns a ready facade synchronously or throws. Even a contributions-only module has a frozen empty facade.
- `has(name)` checks the ready registry without constructing private services. Dynamic activation can change between App instances.
- `optional(name)` returns the facade or `undefined` for a missing or disabled target. The two-argument form calls the callback once if present and returns its result, including a Promise. Initialization, authorization and callback failures propagate. Closed resolvers and retained facade methods reject access.

Private service entries are per-App factories. Use a closure or return a class instance from a factory. Reading a service constructs it on first use. Return a synchronous plain object of own methods from `api`. Methods may be async. Register cleanup immediately with `onDispose` for each acquired resource. For async initialization use `setup({ app, services, options, signal, onDispose })`, which can also return a disposer. Subscriptions may return unsubscribe functions. Shutdown aborts the signal and drains tracked work. Cleanup runs in reverse required order, last registration first within each module, before provider shutdown. Failed setup also releases registered resources.

Module access grants no domain permission. Use your module's registered Operations for protected work. Inside a transaction, nested `app.api.execute`, `find` and `create` reuse the execution context and PostgreSQL transaction. Do not retain request data in singleton services. Invoke another module through its facade. Use durable events for independent post-commit effects, with stable handler IDs and idempotent handlers. Ordinary in-process listeners do not run inside document transactions.

### Disable, remove and reactivate

Stop and drain all previous web and worker instances before changing ownership or activation. A local configuration change does not fence another deployment. Never reassign an old job name, durable listener ID, permission or persistence identity to unrelated code.

- Disable with `enabled: false`. Contributions disappear from the active registry, including Dashboard extensions gated by the module name. Retained models and extensions still inform physical migration planning. Inactive owner directories are excluded from runnable migrations. Resolve active references to disabled models before startup.
- Removing the import and registration loses the definition. Existing tables and migration histories stay in place. The planner blocks automatic drops and renames of uncertain ownership, including constraints on removed extension fields. The legacy foreign key cutover requires a catalog check and a declared reference column. A foreign key on an omitted extension column blocks generation even if the table still belongs to an active model. Keep migration files and review generated SQL before applying it. Restore missing declarations to reconcile conflicts. No purge command or automatic cleanup is provided.
- Queue claims and schedule advancement skip unavailable definitions. Outbox deliveries for absent subscribers stay pending without consuming attempts. A shared workflow resume worker refuses startup if another pending definition is missing. Restore it and reconcile first. With all workflows off the shared handler is absent.
- Reactivation validates options, dependencies and migration state again. Apply reviewed pending migrations explicitly. Existing assignments are retained and can take effect again. Review dormant grants before reactivation. A role containing unavailable grants cannot be overwritten by a filtered role editor.

### Registered Operations

```ts
import { Module, Operation } from 'aonida'
import { z } from 'zod'

const lookup = Operation.query({
  name: 'catalog.lookup',
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
  access: { permission: 'documents:read' },
  run: ({ input }) => ({ id: input.id }),
})

const catalog = Module({ name: 'catalog', api: { lookup } })
```

Execute the registered operation with `await app.api.execute('catalog.lookup', input, { actor })`. Named execution uses the same Zod input validation, Actor checks, authorization, transaction propagation, output validation, and error handling as passing `lookup` directly. An output schema is optional; when supplied, a mismatch fails the operation before commit and returns a safe `INVALID_OPERATION_OUTPUT` error without exposing the invalid value. With a concrete module registry, the literal name infers the input and result. A dynamic string returns `Promise<unknown>`. Pass the Operation object to retain inference when the registry has been widened. Registration alone keeps the operation private. See [business operations](business-operations.md) for controlled writes, receipts and opt-in Management routes.



Select adapters in the optional `providers` object in `Config`.

| Provider | Configuration |
| --- | --- |
| `email` | Email adapter, such as `smtpAdapter(...)`. The console sink remains the default. |
| `storage` | Use one adapter or a map of named adapters. Uploads use `media`, then `default`, then Local Storage when neither is configured. `private` can hold private transfer artifacts; `archive` is available for application-owned archival workflows. Production local uploads require an explicitly configured durable filesystem adapter. |
| `translation` | Translation adapter, such as `deeplTranslationProvider(...)`. Set limits and external-content opt-in in the separate `translation` policy. |
| `upload` | Optional direct upload transport settings for a compatible storage adapter. |

Provider credentials stay in server configuration. PostgreSQL owns native job state, and the optional BullMQ runner is started explicitly with the native Jobs API.

Identity and Access Management owns access policy and role resolution, Content owns document operations and publication, Media owns assets and references, Jobs owns execution records and scheduling, Notifications owns the inbox, Comments owns discussions, and Localization owns project language policy and translation. Ordering, taxonomy, and redirects each own their records and operations. PostgreSQL composition supplies the same connection and transaction to module repositories.

Use `author: reference('author')`, `categories: reference('category', { many: true })` or `destination: reference(['article', 'page'])`. Register every target. Requiredness governs absence. Managed Content operations check assigned targets transactionally. Resolve incoming dependencies before removing a target. For legacy weak edges, inventory missing targets by document, locale, stage and field path. Restore, reassign or explicitly detach each unresolved value before changing the declaration. Retain historical snapshots and verify both draft and published content. Run `aonida references:reindex <model> --json` after remediation. It verifies live links in batches and rolls back the rebuild on failure. Legacy weak metadata remains available for diagnosis. Content still validates reference additions. For legacy weak relationships to Media assets, see [usage and retirement behavior](application.md#archive-and-reactivate-an-asset).

App composition accepts declarations and provider instances; importing module or provider declarations does not activate unrelated application resources. App supplies the supported built-in defaults for a normal consumer application.

The optional import/export module owns JSON, CSV and XLSX import and export, plus its background jobs. Register `importExportModule` in `modules`. Background operations require the native PostgreSQL job store and explicitly private, durable `providers.storage.private`; without it, bounded synchronous operations remain available and background operations are not advertised.

For reviewed Management imports, submit the same file and configuration to validation and confirmation. Pass the successful validation response’s `reviewId` as a multipart field to import or queue the file. The reference belongs to the current actor and server instance, expires after 15 minutes and is consumed once. Validate again after a restart, routing change, eviction or failed submission. A queued job keeps its original decisions across restarts and checks permissions again at execution.

A changed target produces `IMPORT_REVIEW_CONFLICT` without overwriting the intervening edit. Other documents can succeed. To review only remaining conflicts, send their one-based logical document numbers in ascending order as the comma-separated `reviewItems` validation field. Translations grouped by ID count as a single document. Confirm the new review only after checking its counts. Reconcile unknown commit outcomes before any further import. Programmatic imports without a review match documents at execution time.

Background transfers record the initiating editor’s permissions and role IDs when queued. Execution uses only grants still held by that editor. A later promotion cannot expand an existing request. Imports recheck access between document transactions. Losing access stops subsequent writes and leaves committed documents intact. Submit a new request to use additional permissions. Jobs queued before grant capture cannot run safely. Drain them before upgrading or review and submit them again.

The transfer owner must still have access to retrieve an export. Metadata and download requests regenerate the selection under the restricted grants and compare it with the private artifact. Changes to exported values make the original unavailable. This route streams bytes without issuing a provider URL. Revocation cannot recall copies already downloaded.

Authentication is the native `auth` module. Configure [browser sessions and access](authorization-publication.md#authentication-and-session-management) through `authentication`. The module owns human and machine credentials. Use `app.run(({ auth }) => auth.authenticate(request))` at the application boundary. IAM operations still require permission through the Admin API and module operations.

The scoped `notifications` service owns persistent in-app notifications. Configured email delivery uses a durable job per recipient and rechecks preferences and visibility before sending. Direct `app.email.send(...)` waits for provider acceptance. A missing adapter uses a development sink.

### Application email branding

Set `providers.email.branding` alongside `adapter` and `from` to share a visual identity across account messages and notifications. Use a readable sender name even when an email client blocks the logo.

```ts
const branding = {
  name: 'Northwind',
  logoUrl: 'https://assets.example.org/northwind.png',
  theme: {
    accentColor: '#1946ad',
    button: { backgroundColor: '#1946ad', foregroundColor: '#ffffff', borderRadius: 6 },
  },
}
```

Use six-digit hex colors with sufficient contrast and an HTTPS image URL without credentials, query or fragment. The application validates and snapshots these settings. Templates own action destinations, labels, code validity and security guidance. Keep codes as strings to preserve leading zeroes.

### Email transport outcomes

Configure `providers.email` with a server-side adapter and a sender. The same rendered message works with SMTP, Resend and custom adapters.

```ts
import { resendAdapter } from 'aonida/email'

const email = {
  from: 'notices@example.com',
  adapter: resendAdapter({ apiKey: env.RESEND_API_KEY! }),
}
```

| Adapter | Evidence | Retry policy |
| --- | --- | --- |
| SMTP | Per-address replies where available | Retry only proven temporary pre-submission failures or explicit temporary recipient rejection. A lost connection after DATA requires reconciliation. |
| Resend | Aggregate submission and optional message ID | Reuse the same delivery key for throttling or a concurrent keyed request. Timeouts and server errors remain unknown. |
| Custom | Explicit `disposition` and optional `outcomes` | Retry only addresses explicitly marked `retryable`. A negative boolean alone carries insufficient evidence. |
| Console | Skipped | No external send. Cannot enable account recovery. |

Acceptance is a provider submission, not a delivery receipt. The notification worker sends to one destination per job and keeps the delivery key stable for bounded automatic retries. Never retry a whole partially accepted message. A terminal rejection needs correction. For an unknown outcome, reconcile with the original provider before any further submission. Provider deduplication windows are finite. A delivery key alone cannot make a late retry safe.

### Opt-in notification channels

Register a server adapter in a module's `notificationChannels` and include its ID in the notification definition's `channels`. Use `sms` or an owner-scoped ID such as `orders:chat`. Composition rejects duplicate IDs, foreign prefixes and missing adapters. The Dashboard exposes the available channels for each category. Extension delivery requires an explicit enabled preference, durable jobs and delivery storage.

Resolve the current verified destination in `resolve(recipientId)`. Return `null` when unavailable. Implement `validate(destination)` for the transport. SMS also requires an international number with a leading plus sign. The worker rechecks consent before calling `send`. Keep destinations and provider credentials out of notification data. Honor the supplied abort signal.

Return `accepted` for submission, `retryable` only for a proven pre-submission failure, `terminal` for permanent rejection and `unknown` for an ambiguous response. Throws and interrupted attempts remain uncertain. The worker records an attempt before external I/O. Inbox acknowledgement, email and each extension have independent outcomes.

After authenticating a provider receipt, pass the original `{ deliveryId, channel, attemptId }` from the send callback to the server's `notifications.confirm`. Inspect `notifications.delivery({ deliveryId, channel })` for the current attempt, count and state. A stale receipt cannot confirm another attempt. Skipping an opted-out recipient adds no attempt.

### Localized notification email

Place English and optional translated dictionaries under the module's `notifications/emails/i18n/` directory. Bind the module's email catalog from the generated server map. Use the same template for preview and the notification definition's `email` property.

```ts
import { localizedEmail, renderNotificationEmail } from 'aonida/notifications'
import { catalogs } from '../../.aonida/i18n-server'

type Order = { number: string }
const email = localizedEmail(catalogs['module:orders:email'],
  ({ data, t }: { data: Order; t: import('aonida/i18n').Translator<typeof catalogs['module:orders:email']> }) => ({
    subject: t('subject', { number: data.number }),
    preview: t('preview'),
    body: t('body', { number: data.number }),
    action: { label: t('action'), url: 'https://shop.example/orders/' + encodeURIComponent(data.number) },
  }))
const preview = await renderNotificationEmail('orders.shipped', email, {
  locale: 'pl-PL', data: { number: 'A17' }, resource: null,
})
```

The worker reads `profile.locale` from the active recipient's profile. Missing or invalid language tags use English. The translator falls back per key through the language parent to English. Use the callback's `locale` and an explicit time zone for dates. Supply optional `expiry` as localized text. Build HTTPS links from a trusted origin. Preview renders HTML and plain text without contacting a transport. Existing `subject` and `render` callbacks receive the same resolved locale.

The scoped `locale` service combines project locale management and optional translation suggestions. Localized content remains available without a translation provider; translation requests fail explicitly when no translation adapter is configured. A timeout or cancellation stops the local wait and signals the adapter. The provider may still process or bill the request. The framework does not retry or save suggestions automatically.

Browser processing, media storage, upload transport, and optional server processing remain separate capabilities.

Assign `createServerMediaProcessor(...)` from `aonida/media/server-processing` to `media.serverProcessor` to enable explicit server conversion. Browser processing remains the default. Image processing uses the optional Sharp dependency. Audio, video and poster processing use administrator-provisioned FFmpeg and ffprobe executables. Cancellation observed before the processor returns prevents rendition creation. Once persistence begins, check the stored result before retrying. Processing policy belongs to `media`; storage and upload transport remain independent provider selections.

Each server processor instance accepts one conversion or poster capture at a time. A busy instance rejects the next call immediately. Reuse the instance across requests. Two instances in each of three workers can run six operations at once. Budget for source and output buffers, native image allocations, FFmpeg or ffprobe memory and temporary files across all active instances.

The server image processor accepts up to 25 MiB and limits both decoded input and resized output to 20 megapixels. It applies embedded orientation and requested rotation before cropping. Output uses sRGB without the original metadata. The original remains unchanged. Video output requires even dimensions. When only one dimension is specified, the other rounds to the nearest even pixel.

Existing media and renditions retain their stored provider IDs and object keys. Keep the existing provider ID and backend when updating the configuration. If an installation has media on several providers, move those objects and update their references before switching to a single provider.

## Managed Media

Register an upload model, for example `Model({ name: 'asset', upload: true, localization: 'none', schema: { title: text({ required: false }) } })`. Declare `cover: media()` or `images: media({ many: true })`. With multiple upload models specify `to: 'asset'`. The single value is a managed usage and the ordered form uses rows with an `asset` usage. Inside an authorized execution use `await media.upload({ file })`. At the request boundary supply the authenticated Actor as the second argument `{ actor }`. Pass `model` when the destination is ambiguous. Use the same Actor options for reads and deletes. Role-authorized list calls must specify the upload models in `models`. The Local API reserves reconciliation, direct transfer lifecycle and server-side rendition processing for authenticated Super Admins. These native maintenance operations do not carry a record-scoped context.

### Resumable multipart uploads

The built-in direct upload path remains the default. Configure a compatible adapter and the `s3-multipart-v1` protocol to enable resumable transfers. The S3 adapter keeps its upload ID and confirmed part evidence on the server. Editors can retry a missing part after reconnecting, and finalization verifies the complete object before publishing one asset. Incomplete bytes remain inaccessible through Media reads. Cancelling a transfer aborts only its provider upload. A failed abort remains recorded and a repeated cancellation retries cleanup. Expired transfer grants are rejected.

Use Cases include resuming a large video after a laptop reconnects, retrying only missing archive parts after a network interruption, and cancelling a draft upload before its asset is visible.

```ts
import { Config } from 'aonida'
import { s3Storage } from 'aonida/storage/s3'

const config = Config({
  models: [asset],
  providers: {
    storage: { media: s3Storage({ bucket: 'cms-media', region: 'us-east-1', accessKeyId, secretAccessKey }) },
    upload: { id: 'media-multipart', storage: 'media', protocol: 's3-multipart-v1' },
  },
})
```

The Dashboard creates and resumes transfers through the authenticated Admin API. Keep provider credentials and upload IDs server-side. The transfer ticket is bound to the authenticated actor, model, selected destination, declared size and expiry. Multipart completion evidence identifies provider parts and does not stand in for a whole-file digest. For S3 deployments, configure a bucket lifecycle rule to abort abandoned multipart uploads as a backstop for clients that never reconnect or cancel.

### Restrict upload destinations

Use separate upload collections when fields need different storage policies. For example, point `cover: media({ to: 'photo' })` at a collection with `upload: { destinations: ['images'], mimeTypes: ['image/*'] }`. Point `attachment: media({ to: 'document' })` at a collection with `upload: { destinations: ['documents'], mimeTypes: ['application/pdf'] }`. Grant upload access separately for each collection. Private collections only offer named providers that declare `publiclyReadable: false`. Reserve the `private` provider for transfer artifacts.

With multiple destinations, pass a permitted name in `media.upload({ model: 'photo', file, destination: 'images' })`. An omitted choice uses the compatible default or the sole eligible destination. An empty list disables new uploads. Existing objects retain their provider ID and object key. Keep provider IDs stable and restore a missing provider under the original ID to regain access.

The Dashboard applies the same choice to dropped files, video poster uploads and captured frames. When several destinations are available without a default, choose one before uploading. A restricted collection cannot redirect uploads to a different writable collection.

### Example Usage — upload an editorial attachment

An authenticated editor can attach a file to the configured upload collection. Keep the field declaration distinct from the server upload.

```ts
import { media } from 'aonida'
import { media as mediaField } from 'aonida/fields'

const cover = mediaField()
const uploadCover = (file: File) => media.upload({ file, model: 'asset' })
```

### Private delivery and revocation

Use the authenticated file route for immediate revocation. Each GET or HEAD checks the current actor and the selected original or rendition before revealing length or reading bytes. Revocation affects the next request. Responses use `private, no-store`, support a single byte range, and omit validators. Conditional headers are ignored and never grant access. Cancelling a download releases the storage stream.

Server code may call `app.media.signRead({ model, id, renditionId, ttlSeconds: 30 }, options)` with the viewer's authorization context when a short revocation delay is acceptable. Omit `renditionId` for the original. The provider must guarantee private storage, immutable representation keys and HTTPS read-only grants. A capability flag alone cannot issue a grant. A missing or unready representation or unsupported provider returns `null`. Keep the requested representation when falling back to authorized streaming.

Treat the returned URL as a bearer credential. Never log or cache it. After a role change, a previously issued link can remain usable until the returned `expiresAt` (Unix milliseconds), at most 300 seconds from issuance. The application rechecks access for every new grant. Provider implementations must enforce the exact requested key and expiry.

## Raw storage

Use `providers: { storage: localStorage() }` for one store. For separate destinations, assign stable provider IDs and distinct directories.

```ts
import { Config, createApp, localStorage, storage } from 'aonida'

const config = Config({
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
  await storage.put('exports/report.pdf', bytes)
  const backup = storage.use('backups')
  await backup.put('report.pdf', bytes)
} finally {
  await app.close()
}
```

The raw API supports byte arrays and streams. Use `get`, `stat`, `exists`, `delete` and asynchronous `list({ limit, after })` on the selected store. The default limit is 100 and the maximum is 1,000. Pass the last key from the previous page as `after`. Managed-only providers can reject unsupported raw operations. Unknown names fail explicitly. Providers must implement an isolated `raw` adapter to support raw operations. LocalStorage keeps managed objects inaccessible to raw keys, limits logical keys to 140 UTF-8 bytes and rejects empty or relative path segments. Use `media` for managed resources.

### S3-compatible storage

Install the optional peer `@aws-sdk/client-s3` in the server application. Import `s3Storage` from `aonida/storage/s3`. Give each application a distinct single-segment prefix and restrict credentials to its bucket prefix.

```ts
import { s3Storage } from 'aonida/storage/s3'

const assets = s3Storage({
  id: 'assets',
  endpoint: 'https://s3.eu-central-1.amazonaws.com',
  region: 'eu-central-1',
  bucket: 'application-assets',
  prefix: 'catalog',
  accessKeyId: env.S3_ACCESS_KEY_ID!,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
})
```

Register the adapter under a stable name in `providers.storage`. Managed and raw operations use separate paths under the prefix. Uploads stream into a private temporary file within the configured byte limit so the request has a known content length. Allow enough temporary disk space for concurrent uploads. Reads support inclusive byte ranges. Direct uploads, signed delivery and transformations are unavailable. Public readability depends on bucket policy.

For Cloudflare R2, use `compatibility: 'r2'`, region `auto` and the HTTPS account endpoint `https://<account-id>.r2.cloudflarestorage.com`. The contract suite exercises simulated R2 requests, including signing scope and range responses. It does not certify a live account.

## Stable physical storage

The model name determines the default snake_case table name. Keep the same name when moving a declaration between files, modules or packages. Set `tableName: 'catalog_products'` on a collection or singleton only to choose a different stable storage identity. Review renames of existing storage explicitly. This setting leaves the public name and document ID prefix alone. Module registration by itself leaves migrations with the application.

## Registered migrations

A package can resolve its manifest with `migrations: new URL('./migrations/', import.meta.url)`. Include the compiled migration files relative to the distributed module. See [Progressive modularization](progressive-modularization.md) for generation, adoption and replay.

Set `migrations: 'owners/product'` on a model or `migrations: 'owners/catalog'` on a module to register an independent manifest. Paths are relative to the application migration directory. Put reviewed MikroORM migrations in the owner's `orm/` subdirectory. Owner IDs are `model:product` and `module:catalog`. Use public-qualified names for private entities and keep identifiers unique across installations. A model manifest must create its complete physical schema. Application migration generation excludes those models.

Use `aonida migration:status --json` to inspect histories and `aonida migrate` to apply reviewed changes. Each owner commits separately. Reverse only a latest reversible migration with `aonida migration:rollback module:catalog MigrationName`. Removing a registration preserves stored data. Reinstall with the original identity and immutable manifest. A public table collision blocks owner readiness. Do not switch an existing public model to owner storage until an explicit reviewed data migration has reconciled its tables.

## Unique array rows

### Example Usage

```ts
import { array, text } from 'aonida/fields'

const variants = array({
  uniqueBy: ['country', 'sku'],
  fields: { country: text({ required: true }), sku: text({ required: true }) },
})
```

Use `uniqueBy: 'sku'` for one key. Dot paths such as `region.code` can traverse groups to a scalar. Each array value is checked independently in one pass over its projected rows. A missing or null component skips the tuple. Empty strings, zero and false participate. Equality uses the stored scalar representation, with case-sensitive strings. The error identifies the later row. Row IDs and ordering remain independent of the key. This provides no uniqueness across documents.

## Model validation factories

### Example Usage

```ts
import type { ZodType } from 'zod'
import { Model } from 'aonida'
import { datetime } from 'aonida/fields'

export const reservation = Model({
  name: 'reservation',
  schema: { start: datetime({ required: true }), end: datetime({ required: true }) },
  validate: ({ schema }): ZodType => schema.refine(({ start, end }) =>
    typeof start !== 'string' || typeof end !== 'string' || Date.parse(end) > Date.parse(start),
    { path: ['end'], message: 'End must follow start.' },
  ),
})
```

When exporting models from a TypeScript package, an explicit `ZodType` return annotation keeps the emitted declaration independent of the installed path to Zod. Application code can omit the annotation.

A model factory receives the Zod namespace `z`, a reusable JSON record `schema`, and an isolated snapshot `document` of the effective candidate. Narrow JSON values before comparing them. The example compares instants and allows incomplete drafts. Supply explicit offsets for timestamps. A factory must return a Zod schema. The factory runs synchronously. Its returned schema may use async refinements. Keep them local and bounded because writes validate in the mutation transaction. Coercion, preprocessing, defaults, transforms and unknown-key stripping inside Zod affect validation only. The framework discards the parsed result.

## Normalizing submitted text

### Example Usage

```ts
import { text } from 'aonida/fields'

export const sku = () => text({
  required: true,
  unique: true,
  localized: false,
  unicode: 'NFC',
  trim: true,
  case: 'upper',
  normalize: value => value.replaceAll(' ', '-'),
})
```

For text and textarea, the Content create and update paths process submitted strings after before-hooks. The order is Unicode normalization (NFC, NFD, NFKC or NFKD), whitespace trimming, locale-independent case conversion (lower, upper or preserve), then the synchronous custom function. Checks and generated fields see the result. Unset options leave the string alone. Null and non-string values go directly to existing field checks. Write pure, deterministic, idempotent functions. Submitting a whole array resubmits its rows. This pass does not backfill old data, process omitted defaults or rewrite stored snapshots on read, publication or restoration.

## Contextual field validation

### Example Usage

A catalog can reject a discount when a PATCH changes only the regular price.

```ts
import type { ZodType } from 'zod'
import { Model } from 'aonida'
import { number, text } from 'aonida/fields'

export const product = Model({
  name: 'product',
  schema: {
    price: number({ required: false, min: 0 }),
    discount: number({
      required: false,
      min: 0,
      validate: ({ schema, document }): ZodType => schema.refine(value =>
        typeof document.price !== 'number' || value < document.price,
        'Discount must be lower than the regular price.',
      ).optional(),
    }),
    sku: text({ required: false, validate: ({ z }): ZodType => z.string().min(3).optional() }),
  },
})
```

Factories receive `z`, the logical value schema, the current `value`, the effective `document`, the containing `parent` object, and the diagnostic `path`. In array and block children, parent is the current row. A table cell uses the row's cells. The `model` is the model ID, `locale` is the selected locale when present, and `operation` is create, update, publish, discard or restore. The optional `previousDocument` is the prior working state on update, revision restore or draft discard. Snapshots are frozen copies. Native constraints remain independent. Missing values skip field checks on incomplete drafts. For optional values use an optional factory result if omission is valid at publication. Explicit null reaches validation.

Each candidate runs field checks sequentially, then the model check. Return a schema with `schema.refine(async value => ...)` for asynchronous checks. Do not call remote services or issue per-row queries from refinements. A shared document can have multiple publication candidates. Keep error messages free of private values.

## Initial values and immutable assignments

### Example Usage

A warehouse can issue an inventory number after intake. Once assigned, changing the number would invalidate references printed on labels.

```ts
import { Model } from 'aonida'
import { text, currency } from 'aonida/fields'

export const inventory = Model({
  name: 'inventory',
  schema: {
    inventoryNumber: text({ required: false, immutable: true, unique: true, trim: true, case: 'upper' }),
    currency: currency({ required: false, defaultValue: ({ locale }) => locale === 'pl' ? 'PLN' : 'EUR' }),
    shippingCode: text({ required: false }),
    billingCode: text({ required: false, defaultFrom: 'shippingCode' }),
  },
})
```

Defaults supply missing properties during creation after before-hooks. Sibling dependencies resolve before text normalization, independent of declaration order. Null, empty strings, false, zero and empty arrays are supplied values. A synchronous default can read the model ID, field path, locale and a limited actor identity (type and nullable ID). It must return JSON or undefined. Defaults are suggestions. Never rely on them to establish ownership or permissions. Explicit-only locale creation skips initialization. Ordinary updates and restoring or discarding a draft do not invoke initializers.

An immutable value is protected after the first non-null assignment, including false, zero and empty strings. An equivalent normalized assignment is allowed. Within arrays and blocks, the original row ID identifies each protected value. Reordering is allowed. Removing a protected row or changing its block type is rejected. A new locale has its own localized assignments. Restoration and discard must preserve assigned values. There is no administrator override.

## Conditional field behavior

### Example Usage

A business registration form can keep an invoice identifier when an editor temporarily switches the customer category.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

const business = { and: [
  { field: 'category', equals: 'company' },
  { field: 'country', in: ['PL', 'CZ'] },
] }

export const customer = Model({
  name: 'customer',
  schema: {
    category: text({ required: false }),
    country: text({ required: false }),
    status: text({ required: false }),
    taxNumber: text({
      required: business,
      dashboard: { condition: business, readOnly: { field: 'status', equals: 'approved' } },
    }),
  },
})
```

A path starts at the containing object. Prefix it with `$root.` to start at the document. Combine `and`, `or` and `not` with equals, notEquals, in, notIn, exists, string contains and numeric greaterThan, greaterThanOrEqual, lessThan or lessThanOrEqual. Null and absent values fail exists. Zero and false are present. Initialization checks the paths, comparison shape, cycles and condition tree bounds (depth 12 and 128 nodes).

A synchronous `required: ({ document }) => document.category === 'company'` predicate runs only on the server. Requirements apply on ordinary writes without drafts and on publication for publishing models. The conditional read-only setting controls the editor. It grants no permissions. The older boolean read-only setting retains its existing server checks.

## PostgreSQL indexes

### Example Usage

A catalog may reuse a supplier SKU across brands. A compound unique constraint protects the pair even when two workers insert concurrently.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'

export const catalogItem = Model({
  name: 'catalogItem',
  indexes: [
    { fields: ['brand', 'sku'], unique: true },
    { fields: ['status', 'createdAt'], where: { field: 'sku', exists: true } },
  ],
  schema: {
    brand: text({ required: true }),
    sku: text({ required: true }),
    status: text({ required: false, index: true }),
  },
})
```

Field-level `index: true` requests a B-tree. A unique field already supplies an index. Model indexes retain the declared column order. Use dot paths for scalar group children. Localized keys include locale first. All keys and the optional predicate must live on one physical table. The predicate supports IS NOT NULL (`exists: true`) and IS NULL (`exists: false`). Structured JSON, virtual values, nested array rows and relationship pairs cannot be keys.

PostgreSQL permits multiple nulls in a unique key. Require every component for mandatory uniqueness. Constraints apply to physical rows, including retained rows. Publishing collections enforce them when writing the published table. Separate draft and historical snapshots do not reserve values.

Generate and review the migration. Resolve any existing duplicate data explicitly before applying a unique constraint. Removal and renaming remain subject to the existing destructive migration ownership guard. Do not edit historical migrations.

## International telephone numbers

### Example Usage

A customer directory can accept local Polish numbers while allowing international numbers from several markets.

```ts
import { telephone } from 'aonida/fields'

export const businessPhone = () => telephone({
  defaultCountry: 'PL',
  countries: ['PL', 'DE', 'GB'],
  types: ['mobile', 'fixedLine'],
  extension: true,
  unique: true,
})
```

With no default country, supply an international number beginning with +. Never infer a country from the interface language. The server parses the entire input using libphonenumber-js/max and checks full numbering-plan validity. This establishes neither ownership nor reachability. National and international forms normalize to the same E.164 string. With extensions enabled, the additional suffix `;ext=003` preserves digits including leading zeros. Uniqueness compares the entire stored string, including that suffix. Empty optional strings remain empty.

Allowed types are mobile, fixedLine, fixedLineOrMobile, tollFree, premiumRate, sharedCost, voip, personalNumber, pager, uan and voicemail. An ambiguous classification matches only fixedLineOrMobile. Non-geographic numbers can pass without a country allowlist. Country restrictions require an identified country.

The Dashboard loads its telephone editor and full metadata when needed. Use dashboard.preferredCountries to order the selector, showFlags to include country flags and format to choose national or international display. Preferred countries never supply a missing default. Search by country name or calling code. Entering a valid international number selects its country automatically.

Before migrating an installation, audit existing values and potential canonical duplicates. Resolve national numbers using trusted country data and review invalid values individually. Existing rows are not rewritten on read or unrelated scalar PATCH. Resubmitted values, including complete nested rows and publication candidates, must pass the new checks. Backfill explicitly before relying on canonical uniqueness.

## Converting units

### Example Usage

A storefront can show both metric and imperial weights without changing the product record.

```ts
import { convert } from 'aonida/units'

const pounds = convert('10', 'kg', 'lb', { precision: 2 }) // '22.05'
const fahrenheit = convert('0', '°C', '°F') // '32'
```

Supply a decimal string up to 128 characters. Conversion uses rational arithmetic and rounds the final output half-even to at most 32 fractional digits by default. Choose 0–100 places with precision. Output omits insignificant trailing zeros. Radians use a fixed 50-decimal approximation of pi. Unit names are case-sensitive. Use gal-US or gal-imp for gallons, oz for ordinary ounces and ozt for troy ounces. B is a byte, bit is a bit, and KiB differs from kB. Torque and energy remain distinct even when their dimensions coincide. Packaging requires a product-specific conversion policy.

Conversion references include [NIST SP 811 Appendix B](https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors/nist-guide-si-appendix-b8) and [NIST binary prefixes](https://physics.nist.gov/cuu/Units/binary.html).

## Measurements

### Example Usage

A shipping service can store the weight printed on a supplier label while comparing packages in one order across units.

```ts
import { measurement } from 'aonida/fields'

const weight = measurement({
  unit: 'kg', units: ['g', 'kg', 'lb'], min: 0, precision: 3, index: true,
})
// In a shipment collection with this field
await app.api.create({ model: 'shipment', data: { weight: { value: '500.00', unit: 'g' } } })
await app.api.find({
  model: 'shipment', sort: 'weight',
  where: { weight: { lessThan: { value: '1', unit: 'kg' } } },
  units: { weight: 'lb' },
})
```

The required reference unit defines the scale for min and max. Omitting units allows just that unit. Submit a decimal string with at most 48 integer and 32 fractional digits. Original strings and unit symbols survive round trips in JSONB. PostgreSQL also stores an exact integer comparison key in a NUMERIC(180,0) column with the suffix _base. The adapter writes both together. Only the server supplies the key. An index targets that key. Draft queries derive the key from the working snapshot. Conversions for top-level Local API find results use precision (0–32, default 32) and bind the chosen units to the cursor. Omitting units returns the original representation. HTTP response conversion and aggregate conversions are unavailable. Changing unit families requires explicit data migration and revalidation of historical snapshots.

The Dashboard loads the measurement control on demand. Search the unit list by symbol. Switching units previews a conversion from the source without changing the saved value or sending a request. Editing the number commits the displayed unit to the form. Enter decimals without grouping, using a dot or comma as the decimal separator.

## Module-defined unit families

### Example Usage

A film archive counts frames and defines a standard reel as exactly 2,400 frames. Export the definition from the module that owns the films. Each field carries its own definitions, with no global registry.

```ts
import { Model, Module } from 'aonida'
import { defineUnitFamily } from 'aonida/units'

export const reels = defineUnitFamily('film.v1', { frame: '1', reel: '2400' })
const film = Model({
  name: 'film',
  schema: {
    length: reels.measurement({ required: false, unit: 'frame', precision: 3, min: 0, index: true }),
  },
})
export const archive = Module({ name: 'archive', models: [film] })

const length = { value: '1.50', unit: reels.unit('reel') }
const frames = reels.convert(length.value, 'reel', 'frame') // '3600'
```

The stored unit is `film.v1:reel`. Use `reels.unit('frame')` in filters and Local API output options. Family IDs end in a positive version. Supply 2–32 named units, including a base with scale `'1'`. Scales are positive decimal strings with up to 18 digits on each side of the decimal point. Adding a unit preserves the comparison keys of existing units. Never redefine an existing scale in place. Introduce a new version, migrate stored values and regenerate keys before switching queries. Conversion between families is unavailable. Use quantity fields when a package has no fixed conversion.

## Dimensions and packaged stock

### Example Usage

A parts catalog can compare diameters in millimetres even when suppliers use centimetres. Keep packaging separate because the number of pieces per box varies by product.

```ts
import { dimensions, quantity } from 'aonida/fields'

const size = dimensions({ unit: 'mm', units: ['cm', 'mm'], axes: ['diameter', 'thickness'] })
const stock = quantity({ units: ['piece', 'box'], defaultUnit: 'piece', min: 0 })
```

Both helpers create groups with ordinary nested fields and group localization. Dimensions default to width, height and depth. Configure 1–32 distinct camelCase axes. Each required axis holds a nonnegative measurement, for example `{ value: '1.50', unit: 'cm' }`. Filter by a path such as `size.diameter`. Quantity contains a required decimal string and a required unit from the declared list. Creation fills a missing unit in supplied stock. The decimal uses the framework default of 18 fractional places. Optional min and max are safe integers. Filter by unit as well as value to avoid mixing package types.

## Calendar presets

### Example Usage

A museum can record an approximate creation year without assigning an invented January date. A restaurant can record wall-clock opening times and a publisher can expand a short series of UTC events.

```ts
import { isOpenAt, occurrences } from 'aonida'
import { partialDate, year, month, schedule, recurrence } from 'aonida/fields'

const origin = partialDate({ approximate: true, uncertain: true })
const edition = year()
const issue = month()
const timezone = 'Europe/Warsaw'
const openingHours = schedule({ timezone, exceptions: true, multipleIntervals: true })
const available = isOpenAt({
  weekly: { fri: [{ start: '22:00', end: '02:00' }], sun: 'closed' },
  exceptions: { '2027-01-01': 'closed' },
}, timezone, new Date())
const series = recurrence({ frequencies: ['monthly'], exceptions: true })
const dates = occurrences({ start: '2027-01-31T12:00:00Z', frequency: 'monthly', count: 4 }, 4)
```

The [EDTF subset](https://www.loc.gov/standards/datetime/edtf.html) accepts years 0001–9999, year-month and calendar dates. Limit precision with an array of year, month and day. Closed intervals such as 1980/1989 are enabled unless intervals is false. Enable approximate for ~ and uncertain for ?. Enabling both allows %. The year and month presets accept a single unqualified YYYY or YYYY-MM respectively. These text fields keep literal input. Filters and sorting use database text comparison, without interval intersection semantics.

Schedule stores weekly keys sun through sat. An omitted day starts no intervals. Use closed, allDay or up to 48 non-overlapping start-inclusive, end-exclusive HH:mm intervals. Multiple intervals and up to 366 date exceptions require their respective switches. An exception replaces starts on that date. An overnight interval continues from the preceding date. Use the same IANA zone for the declaration and evaluation. Both repeated local times match and skipped times never occur.

Recurrence implements a [subset of RFC 5545](https://www.rfc-editor.org/rfc/rfc5545#section-3.3.10) with daily, weekly, monthly and yearly frequencies. Use UTC timestamps at second precision, an optional interval of 1–1000 and either count or inclusive until. Invalid calendar occurrences are skipped before counting. Up to 512 optional exceptions are removed after counting. Request 1–1000 results per call. Expansion stops at year 9999 or fails after 10,000 candidates. Add an IANA timezone to the stored rule to repeat at the same local time. Nonexistent times are skipped before counting. Repeated times use the earlier instant, except that the explicit start is always preserved. Boundaries, exceptions and output remain UTC instants. Arbitrary RRULE text is unsupported.

### Example Usage

A Warsaw shop runs a daily demonstration at 10:00 local time. The UTC hour changes when summer time begins.

```ts
import { occurrences } from 'aonida'

const demonstrations = occurrences({
  start: '2026-03-28T09:00:00Z', timezone: 'Europe/Warsaw', frequency: 'daily', count: 2,
}, 2)
// ['2026-03-28T09:00:00Z', '2026-03-29T08:00:00Z']
```

Schedules and recurrences use existing JSON fields and Zod validation. They retain group-level localization when nested. They have no specialized editor, server-side occurrence query or automatic scheduling side effects.

## Media usage presets

### Example Usage

A product team can require a landscape cover while keeping the same upload collection available to other users.

```ts
import { image, gallery, video, audio, file } from 'aonida/fields'

const cover = image({ aspectRatio: '16:9', minWidth: 1200, focalPoint: true, requireAlt: true })
const slides = gallery({ min: 2, max: 20 })
const trailer = video({ maxDuration: 300 })
const podcast = audio({ maxDuration: 7200 })
const attachment = file({ accept: ['application/pdf'], maxSize: 10_000_000 })
```

Use the ordinary media usage object with model and assetId. Optional to selects the upload collection. Gallery uses ordered array rows with an asset property and the existing item identity. Set localized on the parent. Upload authorization, deletion protection and revision storage follow the underlying fields.

Reference checks use the server media record. A configured constraint fails when required metadata is unavailable. Limits use bytes, seconds and pixels. MIME values are exact lowercase types. Image and video dimensions and aspectRatio describe the source before cropping. Set crop or focalPoint to false to forbid that framing override. By default they are allowed. requireAlt checks usage text. Audio and file usages do not support framing or posters. File accepts the file asset kind. The presets do not process or fetch files. Existing references are checked at publication. Changing a field restriction does not retroactively rewrite assets or historical snapshots.

## Interactive media data

### Example Usage

A catalog photograph can link multiple products without copying the product records. An editorial video can be represented by a provider URL without accepting arbitrary HTML.

```ts
import { embed, imageMap, reference, text } from 'aonida/fields'

const clip = embed({ providers: ['youtube', 'vimeo'] })
const scene = imageMap({ shapes: ['point', 'rectangle', 'polygon'],
  fields: { product: reference('product'), title: text() } })
```

Embed accepts a strict pair such as `{ provider: 'vimeo', url: 'https://vimeo.com/123' }`. Select YouTube watch, shorts, embed or short links, Vimeo numeric links, Spotify track, album, playlist, episode or show links, SoundCloud artist/track paths or Figma file, design or proto paths. Use lowercase provider names. Remove tracking parameters. Validation performs no network access and makes no availability guarantee. Consumers must construct trusted player URLs for their own renderer.

Image maps contain a source image usage and up to 500 ordered markers. Each marker has a stable array ID, metadata from the supplied fields and geometry. Use `{ type: 'point', x: 0.2, y: 0.5 }`, add width and height for rectangles, or supply a polygon with 3–128 distinct points in the points array. Polygons close implicitly. Coordinates are fractions of the oriented original before crop. A consumer must map them through the current crop. Polygon validation checks bounds and nonzero signed area without proving simplicity. Both presets use standard localization and existing JSON, group and array storage. In the Dashboard, select the image in the source field. Place markers on the full image or enter fractional coordinates. Select a numbered marker to edit its coordinates or remove it. Edit metadata and references in the matching ordered row. The editor uses the original image, not a cropped preview.

## Rich text policies

### Example Usage

A localized editorial summary can allow short paragraphs, selected headings and HTTPS links while retaining the configured Tiptap extensions.

```ts
import { richText } from 'aonida/fields'

const summary = richText({
  localized: true, minWords: 5, maxLength: 600,
  allowedNodes: ['heading', 'paragraph', 'text'], headingLevels: [2, 3],
  allowedMarks: ['bold', 'link'], linkProtocols: ['https'],
})
```

Allowed nodes exclude the mandatory doc root. Include text for prose. Empty allowedMarks forbids marks. Link protocols can include http, https, mailto, tel, cms and relative. Existing link safety and reference rules still apply. The schema checks node and mark structure. Text limits use ProseMirror textBetween with a newline between blocks, matching plain text extraction. Length counts UTF-16 code units and words are non-whitespace runs. Attributes and IDs do not contribute. Minimum counts apply to complete writes. Maximum counts and structure apply to drafts as well. The policy does not change toolbar configuration or storage.

## Structured links

### Example Usage

Use a stable identity for a call to action that should survive a page slug change.

```ts
import { link } from 'aonida/fields'

const website = link()
const cta = link({
  types: ['internal', 'external', 'media', 'email', 'telephone', 'anchor'],
  models: ['page', 'article'], label: true, target: true, rel: true,
})
```

Simple links keep their string representation and ordinary localized label. The types list opts into a group with required href. Enable optional label text, target (_self or _blank) and rel choices separately. Switching an existing scalar field to this shape requires a data migration. Use the existing cms:ref/model/id URI for internal and media links. Models limits internal targets and media accepts registered uploads. Other destinations are absolute HTTP(S) without credentials, a single simple mailto address, canonical international tel URI or fragment. Existing reference checks still apply. The group supports standard localization. Applications rendering new tabs should enforce safe opener behavior independently of supplied attributes.

## Relationship metadata

### Example Usage

A publisher can assign different credits to the same author on different books. The author stays in the author collection and only the credit belongs to the book.

```ts
import { reference, percentage, text } from 'aonida/fields'

const authors = reference('author', {
  many: true, minItems: 1, maxItems: 12,
  fields: { role: text({ required: true }), contribution: percentage() },
})
```

Supply an ordered array of entries like `{ target: authorId, metadata: { role: 'editor', contribution: 25 } }`. Keep each returned item id on edits. Duplicate targets are rejected. The helper expands to an array with a required single reference and a required metadata group. Localization and authorization apply to the owning array. Drafts, publication and revision snapshots use ordinary array semantics. Whole-array writes use the source document version. Reference integrity, dependency inspection and deletion checks follow the nested target. After projection migration, the existing source-target pair table stores the referenced ID under a path incorporating the stable item ID. JSONB stores the row structure, ordering and authored metadata.

Use a separate intermediate model for reverse collection queries, independent access control, independent lifecycle, metadata indexing, inverse fields, assignment constraints or filtered relationship pickers. Changing a simple many reference to this shape requires an explicit migration assigning item identities and metadata.

## Geographic regions

### Example Usage

A delivery service can keep its service boundaries in a localized JSON field without requiring PostGIS.

```ts
import { geoJSON } from 'aonida/fields'

const deliveryArea = geoJSON({ geometry: ['Polygon', 'MultiPolygon'], maxPositions: 5000 })
```

The [RFC 7946](https://www.rfc-editor.org/rfc/rfc7946) subset accepts all seven geometry forms by default, including GeometryCollection, and accepts Feature and FeatureCollection wrappers. Restrict geometry at every level. Features require a non-null geometry and object or null properties. Positions use longitude then latitude in degrees and optional finite altitude. Polygon rings require at least four positions with identical first and last positions. This checks structure and bounds. It does not prove topology or winding. Bounding boxes, foreign members and alternate coordinate systems are unsupported.

Input and output retain the same JSON shape. The default limits are 1 MiB UTF-8, 20,000 positions, 100,000 values and 24 nesting levels. Reduce the first two with maxBytes and maxPositions. Ordinary JSONB persistence, access, revision and editor behavior apply. No spatial predicates or indexes are provided.

## Business presets

### Example Usage

A bookseller can retain leading zeros in identifiers, validate a publisher reference and keep visual branding as data.

```ts
import { barcode, isbn, postalCode, colorPalette, orcid } from 'aonida/fields'

const code = barcode({ required: true, unique: true })
const edition = isbn()
const researcher = orcid()
const destination = postalCode({ country: 'PL' })
const swatches = colorPalette()
```

Scalar presets use text storage and editors with existing localization, index and uniqueness semantics. Validation preserves the accepted string. Use trim or case explicitly where appropriate. Format checks never prove ownership, registration or identity. The [validator.js library](https://github.com/validatorjs/validator.js) loads on demand for supported formats.

- barcode accepts EAN-8, EAN-13 and EAN-14. qrCode stores a single-line text payload up to 2048 UTF-8 bytes. Generate the image in the presentation layer.
- isbn accepts ISBN-10 and ISBN-13. issn checks the serial checksum. orcid uses the [ORCID check digit](https://support.orcid.org/hc/en-us/articles/360006897674-Structure-of-the-ORCID-Identifier) and a hyphenated identifier. doi accepts the common 10. prefix, 4–9 registry digits and a restricted ASCII suffix. Historical exceptions may require custom validation.
- iban accepts compact uppercase IBAN with checksum. bic accepts BIC strings. taxId and postalCode require country PL, DE, GB or US. Tax rules follow validator.js pl-PL, de-DE, en-GB and en-US respectively. Their verification depth varies by jurisdiction. Use separate access controls. IBAN, tax ID and signature set trackChanges to false. This does not encrypt data or exclude it from storage, search or export.
- ipAddress validates IPv4 or IPv6 without zone identifiers. domain expects a fully qualified name and hostname allows a single label. uuid, semver and mimeType check their respective formats. cron parses five space-separated fields in UTC using the existing cron-parser package. It does not create a job.
- socialLink accepts canonical HTTPS profile paths without parameters on github.com, www.linkedin.com, www.instagram.com and x.com. Restrict hosts with a subset of those names. No network request is made.
- colorPalette stores 1–64 hex colors with six or eight digits and a leading #. gradient stores an angle from 0 to 360 and 2–32 ordered stops with color and position from 0 to 1. signature stores 1–64 graphical strokes, each with 2–512 normalized [x,y] pairs. These JSON presets use the standard JSON editor. A graphical signature provides no legal or cryptographic signing guarantee.

## Advisory validation

### Example Usage

An editor can save a long headline and review a localized warning before publication.

```ts
import { text } from 'aonida/fields'

const seoTitle = text({
  validate: ({ schema, warning, info }) => schema.superRefine(value => {
    if (value.length > 60) warning('Long title', { key: 'modules.catalog.longTitle', params: { limit: 60 } })
    if (!value.includes(' ')) info('Review the headline')
  }),
})
```

Both helpers are available to field and model factories. They do not add Zod issues. Quality inspection evaluates validators on saved values with publication requirements. It returns up to 50 advisory findings per candidate with stable row paths. Use a static message and optional module translation descriptor. Never interpolate protected values into messages or parameters. Review requires read access to the candidate fields. No requests are issued while typing.

The actor contains type and id, with unknown and null as fallbacks. The stage is draft for working changes to publishing models and published for final checks and direct writes. A signal is supplied where execution has a cancellation signal. Pass it to cancellable work. Validators run sequentially within the existing mutation scope. Avoid remote calls while locks are held.

## Contextual select options

### Example Usage

A delivery service can limit the cities available for a destination country.

```ts
import { select } from 'aonida/fields'

const country = select({ options: ['PL', 'DE'] })
const city = select({
  dependsOn: ['country'],
  options: async ({ document, signal }) => {
    signal?.throwIfAborted()
    return document.country === 'PL' ? [{ value: 'waw', label: 'Warsaw' }] : ['Berlin']
  },
})
```

A contextual source returns up to 500 distinct nonblank strings or labeled choices. The stored value is the selected string for `select`, `radioGroup`, `segmentedControl`, `buttonGroup` and `cardSelect`. Use `multiSelect` or `checkboxGroup` for an ordered list of unique strings. Contextual sources use the searchable Dashboard picker across these controls. Static sources keep their individual layouts. Declare up to 16 same-scope scalar dependencies using sibling paths or $root. references. Cycles fail initialization. A supplied selection requires all dependencies. The server checks membership on the effective document, including unchanged selections after a dependency changes. An unavailable choice must be replaced or cleared. Source failures fail closed. Do not mix contextual options with optionsFrom, which maps a sibling value to static lists locally.

The callback receives a frozen document and parent, path, model ID, actor, locale, optional cancellation signal and optional app with just the public module resolver. Module-owned declarations use their owner's dependency view. Outside an active host execution, or in shared block definitions, app may be absent. Use the same restrictions as for contextual validation. A declaration callback is trusted server code and must apply actor and locale permissions. Do not return private record data or perform remote calls under a mutation lock.

The Dashboard loads choices when the user opens a contextual select with all dependencies available. Search runs locally over this bounded list. After activation the list refreshes when a dependency changes, without clearing the current selection. The Dashboard sends only positional scalar values for declared dependencies, each string limited to 512 characters. At lookup time use `parent` for sibling paths in repeated rows and `document` for root dependencies. At save time the server validates against the effective candidate. The lookup is private to authenticated editors and does not expose a callback or accept a custom query.

### Example Usage — live form summaries

An editor can collapse the copy section and still review the current headline.
Use a row legend for a fieldset and add `collapsible` for a disclosure.
The controls read form values and keep the inputs mounted, including unsaved edits.

```ts
import { Model } from 'aonida'
import { text, percentage } from 'aonida/fields'

export const campaigns = Model({
  name: 'campaigns',
  schema: { headline: text({ required: false }), completion: percentage({ required: false }) },
  dashboard: { layout: { primary: [
    { type: 'row', legend: 'Copy', collapsible: true, fields: ['headline'] },
    { type: 'preview', id: 'summary', label: 'Headline', field: 'headline' },
    'completion',
    { type: 'progress', id: 'done', label: 'Complete', field: 'completion' },
  ] } },
})
```

Only `headline` and `completion` enter the document. Use `badge` for a short
scalar or `statistic` for a numeric value. Progress requires a percentage.
Summaries exclude sensitive and conditionally visible fields. They do not
grant read access, compute aggregates or add schema columns.

## Localization inheritance

### Example Usage

A catalog shares its SKU and price across languages. Its label and group of promotional fields follow the selected locale.

```ts
import { Model } from 'aonida'
import { decimal, group, text } from 'aonida/fields'

export const product = Model({
  name: 'product', localization: 'field',
  schema: {
    sku: text({ required: false }), price: decimal({ required: false }),
    name: text({ required: false, localized: true }),
    promotion: group({ required: false, localized: true, fields: { headline: text({ required: false }), summary: text({ required: false }) } }),
  },
})
```

Omitting `localization` selects `document`. Eligible values follow the locale by default, with `localized: false` for shared values. In `field` mode opt in with `localized: true`. Children inherit their group's choice. Array and block items follow their container's storage rules. Use `none` to prohibit localized fields. Review storage changes before changing a field's mode. See [simple models and additive extensions](external-modules.md).

## Preview a model or module declaration

Use these commands from the project root. Preview prints the source, path, owner, registration and a revision. Apply only the revision you reviewed.

```sh
bun run aonida model:create article --json
bun run aonida model:create article --apply <revision>
bun run aonida module:create editorial --move article --json
bun run aonida module:create editorial --move article --apply <revision>
```

The `files` list reports the declaration and configuration separately. For example, a `resume` preview shows the declaration as `unchanged` and the configuration as `update`. A `manual` or `conflict` plan writes neither file.

The move reuses the generated model file and replaces its root registration with a module that inherits model defaults. A computed configuration or unfamiliar import requires manual registration. Review the suggested import and array change before editing. A conflict leaves the existing file intact. The preview lists exact edits to `app.config.ts` in application order, with zero-based UTF-16 offsets and exclusive ends. After an interrupted write, preview again. A `resume` plan registers an identical declaration without rewriting it. Review and apply the new revision.

Generation runs offline. Review schema changes separately with the migration commands.

## Preview an operation declaration

Operation generation requires an existing static module declaration. Preview the operation, its input-validation test and module registration, including the explicit permission. Apply only the revision from the preview you reviewed.

```sh
bun run aonida operation:create requestReview --module editorial --permission editorial:requestReview --json
bun run aonida operation:create requestReview --module editorial --permission editorial:requestReview --apply <revision>
```

A manual or conflict plan writes nothing. The generated permission is declared by the module. Assign it to an authorized role separately before callers can execute the operation.

## Preview jobs, workflows and field types

Create a typed module declaration and register it in the module's static definition. Workflows require an explicit permission. Granting a permission to a module declares it, but does not assign it to any role.

```sh
bun run aonida job:create refreshIndex --module search --json
bun run aonida workflow:create publishArticle --module editorial --permission editorial:publishArticle --json
bun run aonida field:create barcodeLabel --module inventory --json
```

Apply only the revision from the preview you reviewed with `--apply <revision>`. A computed registration or conflicting file returns a manual or conflict plan without writes.

## Preview a standalone module test

Create a focused test next to an existing module declaration. The preview checks the module's current bytes and will not replace an existing `index.test.ts`.

```sh
bun run aonida test:create orders --json
bun run aonida test:create orders --apply <revision>
```

The generated test verifies the public module owner identity. It does not add registrations or start workers, migrations or delivery.

## Preview Dashboard pages and widgets

Generate a browser component and register it in an owner's Dashboard extension. The starter component returns `null` until you add its UI.

```sh
bun run aonida page:create inventory --module orders --json
bun run aonida widget:create salesSummary --module orders --json
bun run aonida page:create inventory --module orders --apply <revision>
```

Pages receive a module-scoped route. Widgets start in the `home.main` zone. Review the generated component and registration before applying. Browser extensions remain gated by the matching server module.

## Preview a notification email

Create an email-capable notification with a typed payload validator and register it in the module's notification collection.

```sh
bun run aonida email:create orderConfirmation --module orders --json
bun run aonida email:create orderConfirmation --module orders --apply <revision>
```

The generated declaration describes the notification and its email presentation. It does not enqueue a notification or send a message. Configure an email adapter and delivery integration separately.

## Preview provider adapters

Generate a typed email or storage adapter. An email starter explicitly does not deliver. A storage starter throws until its required methods are implemented. For a static `Config` call, the preview includes the exact `app.config.ts` registration edit. Unrecognized configuration requires manual wiring.

```sh
bun run aonida provider:create email --json
bun run aonida provider:create storage media --json
bun run aonida provider:create email --apply <revision>
```

The provider target is `providers/<name>.ts`. Applying a reviewed static registration uses the non-delivering or fail-closed starter. No worker starts and no email is sent during generation.
