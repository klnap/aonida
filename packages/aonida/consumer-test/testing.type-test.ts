import { reference, text } from 'aonida/fields'
import { Model, Module, Operation } from 'aonida'
import { createTestApp, createTestDatabase, factories, fakeEmail } from 'aonida/testing'
import { z } from 'zod'

declare function verify<T>(value: T): void
declare const request: Request
declare const adminUrl: string

const operation = Operation.mutation({
  name: 'testing.record',
  workflow: 'transactional',
  idempotent: true,
  access: { permission: 'documents:read' },
  input: z.object({ value: z.string() }),
  output: z.object({ value: z.string(), actor: z.string() }),
  authorizeReplay: ({ actor, result }) => actor.id === result.actor,
  run: ({ input, ctx }) => ({ value: input.value, actor: ctx.actor.id }),
})
const owner = Module({
  name: 'testing',
  modules: { optional: ['calendar'] },
  operations: [operation],
})

const fake = fakeEmail()
fake.failNext(new Error('controlled fixture failure'))
const call = fake.calls.all[0]
if (call) {
  verify<number>(call.recipients)
  verify<boolean>(call.hasText)
  // @ts-expect-error call records do not expose message content
  verify(call.text)
}

const author = Model({ name: 'author', schema: { name: text() } })
const article = Model({ name: 'article', schema: { title: text(), author: reference('author') } })
const run = factories({ seed: 42, now: '2026-01-01T00:00:00Z' })
const authors = run.define(author, ({ sequence }) => ({ name: 'Author ' + sequence }))
verify<string>(authors.build({ name: 'Example' }).data.name)
// @ts-expect-error a text field cannot receive a numeric override
authors.build({ name: 123 })
// @ts-expect-error undeclared fields are not fixture overrides
authors.build({ title: 'Unknown' })

const migrations = './migrations'
const database = await createTestDatabase({ adminUrl, migrations })
try {
  const app = await createTestApp({ models: [author, article], modules: [owner], database: { url: database.url, migrations } }, { fixtures: database })
  try {
    verify<string>((await app.createFixture(request, authors.build())).id)
    const writer = authors.build({ name: 'Example' })
    const articles = run.define(article, ({ key }) => ({ title: key, author: writer.key }))
    const posts = articles.buildMany(20, { title: 'Linked example' })
    for (const post of posts) {
      verify<string>(post.data.title)
      verify<string>(post.data.author)
    }
    // @ts-expect-error a reference field cannot receive a numeric override
    articles.build({ author: 123 })
    const report = await app.applyFixtures(request, { scenario: 'blog', records: [writer, ...posts] })
    for (const row of report) if (row.status === 'created') verify<string>(row.id)
    const result = await app.as(request, operation, { value: 'sample' }, { idempotencyKey: 'fixture-record-1' })
    verify<string>(result.actor)
    // @ts-expect-error execution results remain inferred
    verify<number>(result.value)
    // @ts-expect-error operation input stays schema-inferred
    await app.as(request, operation, { value: 1 })
  } finally { await app.cleanup() }
} finally { await database.dispose() }

// @ts-expect-error PostgreSQL setup requires an explicit migration directory
await createTestDatabase({ adminUrl })
