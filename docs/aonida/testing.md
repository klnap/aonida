# Application testing

Import test utilities from the dedicated `aonida/testing` subpath. The normal `aonida` entrypoint does not export them.

```ts
import { defineOperation } from 'aonida'
import { createTestApp, createTestDatabase } from 'aonida/testing'
import { z } from 'zod'

const database = await createTestDatabase({
  adminUrl: process.env.TEST_DATABASE_ADMIN_URL!,
  migrations: new URL('./migrations', import.meta.url).pathname,
})
const app = await createTestApp({ ...config, database: { ...config.database, url: database.url } })
try {
  const operation = defineOperation({
    name: 'example.read',
    input: z.object({ id: z.string() }),
    access: { permission: 'documents:read' },
    run: async ({ input, ctx }) => ctx.documents.findById({ model: 'article', id: input.id }),
  })

  // Use a request authenticated through the ordinary Better Auth boundary.
  const result = await app.as(authenticatedRequest, operation, { id: 'article-1' })
  await app.jobs.enqueue('example.reindex', { id: 'article-1' })
  console.log(app.fake.queue.calls.all)
} finally {
  await app.cleanup()
  await database.dispose()
}
```

`createTestApp()` uses the normal application composition and close lifecycle. `createTestDatabase()` creates a uniquely named database using the explicit PostgreSQL admin URL, applies the supplied application migration directory, and returns an idempotent disposer that can drop only that generated database. The admin role needs `CREATEDB` and permission to drop the created database. Close every test app before disposing its database. It deliberately does not provide an in-memory database substitute. Each app instance owns its fake captures, object map, event listeners, database clients, and cleanup. Tests using an existing database URL remain responsible for choosing an isolated database and applying migrations; `createTestApp()` never runs or drops migrations itself.

Maintainer PostgreSQL suites normally use the labeled Playground container. To use a separate local disposable cluster, set `AONIDA_TEST_POSTGRES_ADMIN_URL` to a loopback PostgreSQL URL whose database is `postgres` or `template1`. The harness creates a UUID-named database for each test and drops only that generated database. It rejects remote hosts and URLs with query options. Never point it at an application database.

Email, storage, translation, notifications, queue dispatch, event emission, and external upload transport are replaced or disabled at their public provider/capability boundaries by default. Supply `providers` in the options to explicitly replace a fake with a real adapter or upload transport. Do not pass production credentials to test applications.

The fakes expose captured calls through `.calls.all` and can be reset with `.calls.clear()`. `fake.translation` requires an explicit `respondWith()` result. `fake.queue` captures enqueue/schedule requests and never invokes job handlers; it does not verify BullMQ, retries, or worker behavior. Transaction-bound jobs created directly by domain operations remain governed by their real PostgreSQL transaction and are not represented by the public queue fake. `fake.events` records valid `app.events.emit()` calls while the application's in-process handlers still execute. `fake.notify` avoids persistence and checks registered type names and basic input shape, but it does not exercise IAM recipient resolution, preference persistence, idempotency constraints, or delivery.

Use the fakes for isolated operation and module tests. Use provider-contract tests for adapter behavior, PostgreSQL integration tests for schema, transaction, authorization, persistence, and concurrency semantics, real BullMQ integration tests for queue guarantees, and end-to-end tests for complete authenticated workflows.

The entrypoint uses only ordinary TypeScript and async cleanup; it does not import a test runner. It can be used from Bun's test runner, Vitest, Node's test runner, or another runner that supports ESM and Web APIs. Fakes capture interactions at provider boundaries and do not replace PostgreSQL, authentication, operation authorization, or real queue/provider contract tests.
