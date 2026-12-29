# Application testing

Import test utilities from the dedicated `aonida/testing` subpath. The normal `aonida` entrypoint does not export them.

```ts
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createTestApp, createTestDatabase } from 'aonida/testing'
import config from './app.config.js'

const database = await createTestDatabase({
  adminUrl: process.env.TEST_DATABASE_ADMIN_URL!,
  migrations: fileURLToPath(new URL('./migrations', import.meta.url)),
})
try {
  const app = await createTestApp({ ...config, database: { ...config.database, url: database.url } })
  try {
    assert.equal(app.fake.events.calls.all.length, 0)
    // Use app.as(authenticatedRequest, operation, input) for a registered Operation.
  } finally {
    await app.cleanup()
  }
} finally {
  await database.dispose()
}
```

`createTestApp()` uses the normal application composition and close lifecycle. `createTestDatabase()` creates a uniquely named database using the explicit PostgreSQL admin URL, applies the supplied application migration directory, and returns an idempotent disposer that can drop only that generated database. Use a dedicated disposable cluster. A loopback URL alone cannot establish that the instance is safe for testing. Apply separately registered owner histories through the project CLI before using those modules in a test. The admin URL must target the local `postgres` or `template1` database and cannot contain query options. The admin role needs `CREATEDB` and permission to drop the created database. Close every test app before disposing its database. It deliberately does not provide an in-memory database substitute. Each app instance owns its fake captures, object map, event listeners, database clients, and cleanup. Tests using an existing database URL remain responsible for choosing an isolated database and applying migrations; `createTestApp()` never runs or drops migrations itself.

Email, storage, translation, notifications, queue dispatch, event emission, and external upload transport are replaced or disabled at their public provider/capability boundaries by default. Supply `providers` in the options to explicitly replace a fake with a real adapter or upload transport. Do not pass production credentials to test applications.

The fakes expose captured calls through `.calls.all` and can be reset with `.calls.clear()`. `fake.email` records recipient count and body-presence flags without retaining addresses, subject, or message content. Use `fake.email.failNext(error)` to reject exactly the next delivery; the following call succeeds unless another failure is configured. `fake.translation` requires an explicit `respondWith()` result. `fake.queue` captures enqueue/schedule requests and never invokes job handlers; it does not verify BullMQ, retries, or worker behavior. Transaction-bound jobs created directly by domain operations remain governed by their real PostgreSQL transaction and are not represented by the public queue fake. `fake.events` records valid `app.events.emit()` calls while the application's in-process handlers still execute. `fake.notify` avoids persistence and checks registered type names and basic input shape, but it does not exercise IAM recipient resolution, preference persistence, idempotency constraints, or delivery.

`TestApp.as(request, operation, input, options)` authenticates the request with the application's real authentication boundary before executing the typed Operation. It accepts `locale` and `idempotencyKey` execution options. Do not construct or pass an actor object to bypass authentication. Use a disposable authenticated session for permitted-operation assertions and an unauthenticated request to verify denial.

Use the fakes for isolated operation and module tests. Use provider-contract tests for adapter behavior, PostgreSQL integration tests for schema, transaction, authorization, persistence, and concurrency semantics, real BullMQ integration tests for queue guarantees, and end-to-end tests for complete authenticated workflows.

The entrypoint uses only ordinary TypeScript and async cleanup; it does not import a test runner. It can be used from Bun's test runner, Vitest, Node's test runner, or another runner that supports ESM and Web APIs. Fakes capture interactions at provider boundaries and do not replace PostgreSQL, authentication, operation authorization, or real queue/provider contract tests.

## Build deterministic fixture data

Use a fresh factory run for each scenario. Building a record only returns data. It does not open a database, run hooks or assign a database ID.

```ts
import { Model } from 'aonida'
import { text } from 'aonida/fields'
import { factories } from 'aonida/testing'

const author = Model({ name: 'author', schema: { name: text() } })
const run = factories({ seed: 42, now: '2026-01-01T00:00:00Z' })
const authors = run.define(author, ({ sequence }) => ({ name: 'Author ' + sequence }))
const sample = authors.build({ name: 'Editor' })
const batch = authors.buildMany(20)
```

Each result contains a logical key such as `author:1`, the model name and typed data. Recipes receive the key, a per-model sequence, the fixed UTC timestamp and a repeatable `random()` function. Use these inputs instead of reading the system clock or global random state. Overrides replace whole top-level fields, including ordered arrays. A batch builds at most 10,000 records.

### Persist fixtures in a disposable database

Pass the original, live `createTestDatabase` result as `fixtures` and use the same URL in the application configuration. The helper checks the target before opening the application. It rejects copies, disposed handles, production mode and provider overrides. Use a request with an authenticated session for that database.

```ts
const app = await createTestApp(config, { fixtures: database })
try {
  const saved = await app.createFixture(request, sample)
  const articles = run.define(article, ({ key }) => ({ title: key, author: saved.id }))
  for (const row of articles.buildMany(20)) await app.createFixture(request, row)
} finally {
  await app.cleanup()
}
```

Each call uses ordinary document creation with the authenticated actor. Pass `{ locale: 'en', mode: 'draft' }` as the third argument for a localized draft. Each successful call commits independently. The logical key is not a database ID or a deduplication token. Repeating a create can insert another record. Dispose the database after the test. Application hooks still run, so keep custom code free of external side effects.

### Retry a linked batch

Use logical keys for references in a batch. Register the models in the test application's model list. Planning checks required inputs and dependency order without authenticating, creating records or running field initializers.

```ts
const writer = authors.build({ name: 'Editor' })
const posts = run.define(article, ({ key }) => ({ title: key, author: writer.key })).buildMany(20)
const records = [...posts, writer]
const preview = run.plan(records)
const report = await app.applyFixtures(request, { scenario: 'blog', records })
```

To create a localized record, include its locale alongside the generated fields, for example `{ ...authors.build(), locale: 'pl' }`. Before the first write, the runner checks explicit locales against each model’s locale policy. It reads the same locale on retry. Changing the locale for a saved key reports a conflict. Use a separate key for a separate document.

For a model with drafts, add `stage: 'draft'` or `stage: 'published'` to a batch record. Publication requires an enabled publish action and the actor's permission. Creation and publication commit separately. If publication fails before it commits, retrying the same batch resumes publication against the saved version. An intervening edit produces a conflict.

For an upload model, add `file: { filename: 'cover.png', contentType: 'image/png', bytes: pngBytes }` to a batch record. Supply local bytes as a `Uint8Array`. The app uploads them through its media service and returns the document ID for dependent records. Omit `locale` and `stage` on file records. Retrying an unchanged file skips the upload. Changing the bytes under a saved key produces a conflict.

Each create commits independently. Retry with the same scenario, actor, logical keys and original live database handle. The runner remembers committed IDs and versions across test app restarts on that handle. It reports unchanged rows without writing. Changed inputs, missing records, manual edits and dependent rows whose references cannot be resolved produce conflicts. A failed operation reports its key without returning private error details. Independent rows can still succeed. A committed or uncertain write that returns no ID is marked `unresolved`. The runner blocks automatic retries of that key to avoid duplicates. Inspect the database before continuing or start a fresh disposable run.

The journal lives only in the test process and belongs to the disposable database handle. It does not survive process loss or support attaching to an existing database by URL. Use a fresh handle for an independent run.

### Preview a named scenario

Place trusted fixture recipes in `seeds/` at the project root. For example, save this recipe as `seeds/blog.ts` in a project that exports the two model declarations from `models.ts`.

```ts
import type { SeedScenario } from 'aonida/testing'
import { author, article } from '../models.js'

const blog: SeedScenario = run => {
  const writer = run.define(author, () => ({ name: 'Editor' })).build()
  const posts = run.define(article, ({ sequence }) => ({
    title: 'Post ' + sequence,
    author: writer.key,
  })).buildMany(20)
  return [writer, ...posts]
}
export default blog
```

Run `bun run aonida seed --list` or `bun run aonida seed` to list regular TypeScript files without importing them. Names start with a lowercase ASCII letter and contain up to 64 lowercase letters, digits and hyphens. The command ignores symlinks.

Run `bun run aonida seed blog --plan --seed 42 --json` to preview dependency order. The CLI imports only the selected recipe and its dependencies. Use pure recipes and model declarations because project code runs with your permissions. The planner uses seed zero by default and a fixed clock at `2000-01-01T00:00:00.000Z`. The report includes logical keys, model names, explicit locales and dependencies. Keep keys free of private data.

Planning checks the declared records without opening an application or verifying the installed database. It does not write records. In a test or local harness, pass the authenticated request to `TestApp.applySeedScenario(request, 'blog', { seed: 42 })`. The method requires the live `TestDatabase` handle used to create that app and checks it before loading the recipe and again before each write. It applies the same deterministic plan through normal ownership, validation, locale and publication services. Repeating the same scenario reconciles only its own unchanged records and reports manual edits as conflicts. Production execution is unavailable.
