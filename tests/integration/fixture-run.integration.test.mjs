import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { expect, test } from 'vite-plus/test'
import { OperationError } from '../../packages/aonida/src/errors.js'
import { applyFixtures } from '../../packages/aonida/src/testing/fixture-run.js'
import { createAppHost } from '../../packages/aonida/src/application/instance.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { diffSchema } from '../../packages/aonida/src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { Model, reference, text } from '../../packages/aonida/src/models/declarations.js'
import { memoryCache } from '../../packages/aonida/src/providers/cache/memory.js'
import { createTestApp, createTestDatabase, factories } from '../../packages/aonida/src/testing/index.js'
import {
  aonidaRepositoryRoot,
  playgroundAdminUrl,
  playgroundMigrations,
} from '../../tooling/testing/postgres/support.js'

async function runScenario(seed, reconcile = false, { beforeIsolationCheck, editFirstArticle = false } = {}) {
  const database = await createTestDatabase({ adminUrl: playgroundAdminUrl, migrations: playgroundMigrations })
  const author = Model({ name: 'fixtureRunAuthor', schema: { name: text({ required: true }) } })
  const article = Model({
    name: 'fixtureRunArticle',
    schema: { title: text({ required: true }), author: reference('fixtureRunAuthor') },
  })
  const notice = Model({ name: 'fixtureRunNotice', localization: 'field', schema: { title: text({ localized: true }) } })
  const release = Model({ name: 'fixtureRelease', localization: 'none', lifecycle: { drafts: true, revisions: true },
    schema: { title: text({ required: true }) } })
  const asset = Model({ name: 'fixtureAsset', localization: 'none', upload: { mimeTypes: ['application/pdf'] },
    schema: { title: text({ required: true }) } })
  const baseURL = 'http://127.0.0.1:4178'
  const checkIsolation = Boolean(beforeIsolationCheck || editFirstArticle)
  const config = {
    models: [author, article, notice, release, asset],
    database: { url: database.url, migrations: playgroundMigrations },
    authentication: { baseURL, secret: randomBytes(32).toString('hex') },
    ...(checkIsolation && { providers: { cache: memoryCache() } }),
  }
  let app
  let bootstrap
  try {
    const schema = compilePostgresSchema(compileAppSchema(config))
    const client = new Client({ connectionString: database.url })
    await client.connect()
    try {
      await client.query('BEGIN')
      for (const statement of await diffSchema({ url: database.url, schema })) await client.query(statement)
      await client.query('COMMIT')
    } finally {
      await client.end()
    }

    bootstrap = await createAppHost(config, { root: aonidaRepositoryRoot })
    const credentials = {
      name: 'Fixture scenario owner',
      email: `fixture-owner-${randomBytes(8).toString('hex')}@example.test`,
      password: randomBytes(24).toString('hex'),
    }
    await bootstrap.authentication.provisionSuperAdmin(credentials)
    const signedIn = await bootstrap.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin: baseURL, 'content-type': 'application/json' },
      body: JSON.stringify({ email: credentials.email, password: credentials.password }),
    }), '127.0.0.1')
    expect(signedIn.ok).toBe(true)
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
    const request = new Request(baseURL + '/', { headers: { cookie } })
    app = await createTestApp(config, { fixtures: database, root: aonidaRepositoryRoot })
    const authenticated = await app.auth.authenticate(request)
    expect(authenticated.status).toBe('ok')
    if (authenticated.status !== 'ok') throw new Error('Disposable fixture sign-in did not create an actor.')

    const run = factories({ seed, now: '2026-01-01T00:00:00Z' })
    const authorFixture = run.define(author, ({ key }) => ({ name: key })).build()
    const articleFixtures = run.define(article, ({ key, random }) => ({ title: key + '-' + random(), author: authorFixture.key })).buildMany(20)
    const batch = { scenario: 'blog', records: [...articleFixtures, authorFixture] }

    await expect(app.applyFixtures(new Request(baseURL + '/'), batch)).rejects.toThrow('authenticated')
    const created = await app.applyFixtures(request, batch)
    expect(created).toHaveLength(21)
    expect(created.every(result => result.status === 'created' && typeof result.id === 'string')).toBe(true)
    const createdByKey = new Map(created.map(result => [result.key, result]))
    const authorId = createdByKey.get(authorFixture.key)?.id
    expect(authorId).toBeDefined()
    const owner = await app.api.findById({ model: author.id, id: authorId }, { actor: authenticated.actor })
    const articles = []
    for (const fixture of articleFixtures) {
      const result = createdByKey.get(fixture.key)
      expect(result?.status).toBe('created')
      const stored = await app.api.findById({ model: article.id, id: result.id }, { actor: authenticated.actor })
      expect(stored).toMatchObject({ title: fixture.data.title, author: authorId })
      articles.push({ key: fixture.key, title: stored.title, author: owner.name })
    }

    const translated = { ...run.define(notice, () => ({ title: 'Ogłoszenie' })).build(), locale: 'pl' }
    const localized = { scenario: 'localized', records: [translated] }
    const invalid = { ...translated, locale: 'xx' }
    await expect(app.applyFixtures(request, { scenario: 'preflight', records: [authorFixture, invalid] }))
      .rejects.toThrow(translated.key + '.locale')
    expect(await app.api.count({ model: author.id }, { actor: authenticated.actor })).toBe(1)
    const [polish] = await app.applyFixtures(request, localized)
    expect(polish.status).toBe('created')
    const localizedNotice = await app.api.findById({ model: notice.id, locale: 'pl', id: polish.id }, { actor: authenticated.actor })
    expect(localizedNotice).toMatchObject({ title: 'Ogłoszenie' })
    expect(await app.applyFixtures(request, localized)).toEqual([{ ...polish, status: 'unchanged' }])
    expect(await app.applyFixtures(request, { ...localized, records: [{ ...translated, locale: 'en' }] }))
      .toEqual([{ key: translated.key, status: 'conflict' }])

    const fileFixture = { ...run.define(asset, ({ key }) => ({ title: key })).build(),
      file: { filename: 'fixture.pdf', contentType: 'application/pdf', bytes: new Uint8Array(Buffer.from('%PDF-1.4\nfixture')) } }
    const files = { scenario: 'files', records: [fileFixture] }
    const [uploaded] = await app.applyFixtures(request, files)
    expect(uploaded).toMatchObject({ key: fileFixture.key, status: 'created' })
    const storedFile = await app.media.stat({ model: asset.id, id: uploaded.id }, { actor: authenticated.actor })
    expect(storedFile)
      .toMatchObject({ filename: fileFixture.file.filename, contentType: fileFixture.file.contentType, size: fileFixture.file.bytes.length })
    const storedFileCalls = app.fake.storage.media.calls.all.filter(call => call.method === 'put').length
    expect(storedFileCalls).toBeGreaterThan(0)
    expect(await app.applyFixtures(request, files)).toEqual([{ ...uploaded, status: 'unchanged' }])
    expect(app.fake.storage.media.calls.all.filter(call => call.method === 'put')).toHaveLength(storedFileCalls)
    const changedFile = { ...fileFixture, file: { ...fileFixture.file, bytes: new Uint8Array(Buffer.from('%PDF-1.4\nchanged')) } }
    expect(await app.applyFixtures(request, { scenario: 'files', records: [changedFile] }))
      .toEqual([{ key: fileFixture.key, status: 'conflict' }])
    expect(app.fake.storage.media.calls.all.filter(call => call.method === 'put')).toHaveLength(storedFileCalls)
    await expect(app.applyFixtures(request, { scenario: 'null-file', records: [{ ...fileFixture, file: null }] }))
      .rejects.toThrow(fileFixture.key + '.file')
    await expect(app.applyFixtures(request, { scenario: 'invalid-file', records: [{ ...authorFixture, file: fileFixture.file }] }))
      .rejects.toThrow(authorFixture.key + '.file')
    await expect(app.applyFixtures(request, { scenario: 'file-locale', records: [{ ...fileFixture, locale: 'en' }] }))
      .rejects.toThrow(fileFixture.key + '.file')
    await expect(app.applyFixtures(request, { scenario: 'file-stage', records: [{ ...fileFixture, stage: 'published' }] }))
      .rejects.toThrow(fileFixture.key + '.file')

    if (checkIsolation) {
      const job = await app.jobs.enqueue(editFirstArticle ? 'fixture.editing' : 'fixture.peer', {})
      expect(job.status).toBe('queued')
      expect(await bootstrap.app.cache.get('fixture-scenario')).toBeUndefined()
      const cacheValue = editFirstArticle ? 'editing' : 'peer'
      expect(await bootstrap.app.cache.set('fixture-scenario', cacheValue)).toBe(true)
      const recipients = editFirstArticle ? ['first@example.test', 'second@example.test'] : ['peer@example.test']
      await app.email.send({ to: recipients, subject: 'Fixture evidence', text: 'Synthetic preview mail' })
      await beforeIsolationCheck?.()
      expect((await app.jobs.list()).results).toEqual([job])
      expect(await bootstrap.app.cache.get('fixture-scenario')).toBe(cacheValue)
      expect(app.fake.email.calls.all).toEqual([{ method: 'send', recipients: recipients.length, hasHtml: false, hasText: true }])
      const object = await app.media.get({ model: asset.id, id: uploaded.id }, { actor: authenticated.actor })
      expect(object).toMatchObject({ filename: storedFile.filename, size: storedFile.size })
      expect(new Uint8Array(await new Response(object.body).arrayBuffer())).toEqual(fileFixture.file.bytes)
      await expect(app.api.findById({ model: article.id, id: createdByKey.get(articleFixtures[0].key).id },
        { actor: authenticated.actor })).resolves.toMatchObject({ title: articleFixtures[0].data.title })
    }

    if (editFirstArticle) {
      const firstFixture = articleFixtures[0]
      const firstResult = createdByKey.get(firstFixture.key)
      const firstStored = await app.api.findById({ model: article.id, id: firstResult.id }, { actor: authenticated.actor })
      await app.api.update({
        model: article.id,
        id: firstStored.id,
        expectedVersion: firstStored.version,
        data: { title: 'Preview-only edit' },
      }, { actor: authenticated.actor })
      expect(await app.api.findById({ model: article.id, id: firstStored.id }, { actor: authenticated.actor }))
        .toMatchObject({ title: 'Preview-only edit' })
      articles[0].title = 'Preview-only edit'
    }

    const snapshot = {
      articles,
      notice: { key: translated.key, locale: translated.locale, title: localizedNotice.title },
      asset: { key: fileFixture.key, filename: storedFile.filename, contentType: storedFile.contentType, size: storedFile.size },
    }
    if (!reconcile) return snapshot

    const broken = { ...articleFixtures[1], data: { ...articleFixtures[1].data, title: 123 } }
    const interrupted = await app.applyFixtures(request, { scenario: 'retry', records: [authorFixture, articleFixtures[0], broken] })
    expect(interrupted).toEqual([
      { key: authorFixture.key, status: 'created', id: expect.any(String) },
      { key: articleFixtures[0].key, status: 'created', id: expect.any(String) },
      { key: broken.key, status: 'failed' },
    ])
    expect(app.fake.email.calls.all).toEqual([])
    expect(app.fake.queue.calls.all).toEqual([])
    await app.cleanup()
    app = await createTestApp(config, { fixtures: database, root: aonidaRepositoryRoot })
    const resumed = await app.applyFixtures(request, { scenario: 'retry', records: [authorFixture, articleFixtures[0], articleFixtures[1]] })
    expect(resumed).toEqual([
      { key: authorFixture.key, status: 'unchanged', id: interrupted[0].id },
      { key: articleFixtures[0].key, status: 'unchanged', id: interrupted[1].id },
      { key: broken.key, status: 'created', id: expect.any(String) },
    ])
    expect(interrupted[0].id).not.toBe(authorId)
    const unchanged = await app.applyFixtures(request, batch)
    expect(unchanged).toHaveLength(21)
    expect(unchanged.every(result => result.status === 'unchanged')).toBe(true)

    const refreshed = await app.auth.authenticate(request)
    if (refreshed.status !== 'ok') throw new Error('Fixture session was not retained.')
    expect(await app.api.count({ model: article.id }, { actor: refreshed.actor })).toBe(22)
    const concurrent = { scenario: 'concurrent', records: [authorFixture] }
    const runAs = actor => applyFixtures(database, database.url, config.models, app.api, actor, concurrent)
    const first = runAs(refreshed.actor)
    await expect(runAs(refreshed.actor)).rejects.toThrow('already running')
    const [saved] = await first
    expect(saved.status).toBe('created')
    await expect(runAs({ ...refreshed.actor, id: 'another-owner' })).rejects.toThrow('different actor')
    expect(await app.applyFixtures(request, concurrent)).toEqual([{ ...saved, status: 'unchanged' }])

    for (const outcome of ['committed', 'unknown']) {
      const scenario = 'interrupted-' + outcome
      const input = { scenario, records: [authorFixture] }
      let writes = 0
      const interruptedApi = {
        async create(...args) {
          writes++
          await app.api.create(...args)
          throw new OperationError(outcome === 'committed' ? 'AFTER_COMMIT_FAILED' : 'OUTCOME_UNKNOWN', 'private detail', { outcome })
        },
      }
      const result = await applyFixtures(database, database.url, config.models, interruptedApi, refreshed.actor, input)
      expect(result).toEqual([{ key: authorFixture.key, status: 'unresolved' }])
      expect(await app.applyFixtures(request, input)).toEqual(result)
      expect(writes).toBe(1)
    }
    const story = run.define(release, ({ key }) => ({ title: key }))
    const draft = { ...story.build(), stage: 'draft' }
    const live = { ...story.build(), stage: 'published' }
    const publishing = { scenario: 'publication', records: [draft, live] }
    const interruptedPublication = await applyFixtures(database, database.url, config.models, {
      create: (...args) => app.api.create(...args),
      publish: async () => { throw new Error('Interrupted before publication') },
    }, refreshed.actor, publishing)
    expect(interruptedPublication.map(row => row.status)).toEqual(['created', 'failed'])
    const publishedCount = () => app.api.count({ model: release.id, stage: 'published' }, { actor: refreshed.actor })
    expect(await publishedCount()).toBe(0)
    const retried = await app.applyFixtures(request, publishing)
    expect(retried.map(row => row.status)).toEqual(['unchanged', 'created'])
    expect(await publishedCount()).toBe(1)
    expect(await app.api.count({ model: release.id }, { actor: refreshed.actor })).toBe(2)
    expect(await app.applyFixtures(request, publishing)).toEqual(retried.map(row => ({ ...row, status: 'unchanged' })))
    await expect(app.applyFixtures(request, { scenario: 'invalid-stage', records: [{ ...authorFixture, stage: 'published' }] }))
      .rejects.toThrow(authorFixture.key + '.stage')

    const editedFixture = articleFixtures[0]
    const editedResult = createdByKey.get(editedFixture.key)
    const edited = await app.api.findById({ model: article.id, id: editedResult.id }, { actor: refreshed.actor })
    await app.api.update({
      model: article.id,
      id: edited.id,
      expectedVersion: edited.version,
      data: { title: 'Manually edited article' },
    }, { actor: refreshed.actor })
    const unrelated = await app.api.create({
      model: article.id,
      data: { title: 'Unrelated article', author: authorId },
    }, { actor: refreshed.actor })

    const reconciled = await app.applyFixtures(request, batch)
    expect(reconciled).toHaveLength(21)
    expect(reconciled.filter(result => result.status === 'conflict').map(result => result.key)).toEqual([editedFixture.key])
    expect(reconciled.filter(result => result.status === 'unchanged')).toHaveLength(20)
    expect(await app.api.findById({ model: article.id, id: edited.id }, { actor: refreshed.actor }))
      .toMatchObject({ title: 'Manually edited article' })
    expect(await app.api.findById({ model: article.id, id: unrelated.id }, { actor: refreshed.actor }))
      .toMatchObject({ title: 'Unrelated article', author: authorId })
    expect(app.fake.email.calls.all).toEqual([])
    expect(app.fake.queue.calls.all).toEqual([])
    return snapshot
  } finally {
    await Promise.all([app?.cleanup(), bootstrap?.close()])
    await database.dispose()
  }
}

test('fixture scenarios create linked records, detect edits, and preserve unrelated data', async () => {
  await runScenario(319, true)
}, 60_000)

test('independent databases reproduce seeded relationships and localized values', async () => {
  const first = await runScenario(319)
  expect(await runScenario(319)).toEqual(first)
  const changed = await runScenario(320)
  expect(changed.articles.map(record => record.key)).toEqual(first.articles.map(record => record.key))
  expect(changed.articles.map(record => record.title)).not.toEqual(first.articles.map(record => record.title))
}, 90_000)

test('concurrent preview sessions isolate seeded records and enabled providers through teardown', async () => {
  let releasePeer
  let markPeerReady
  const peerReady = new Promise(resolve => { markPeerReady = resolve })
  const peerGate = new Promise(resolve => { releasePeer = resolve })
  const peer = runScenario(319, false, {
    beforeIsolationCheck: async () => {
      markPeerReady()
      await peerGate
    },
  })

  await Promise.race([peerReady, peer])
  const editing = runScenario(319, false, { editFirstArticle: true }).finally(releasePeer)
  const [edited, untouched] = await Promise.all([editing, peer])

  expect(edited.articles.map(record => record.key)).toEqual(untouched.articles.map(record => record.key))
  expect(edited.articles[0].title).toBe('Preview-only edit')
  expect(untouched.articles[0].title).not.toBe('Preview-only edit')
  expect(edited.articles.slice(1)).toEqual(untouched.articles.slice(1))
  expect(edited.asset).toEqual(untouched.asset)
}, 90_000)
