import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, rename, symlink, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { aonidaRepositoryRoot, migrationFolder, withDatabase } from '../../tooling/testing/postgres/support.js'

test('M05 M26 built read-only npm module and shared consumer CLI', async () => {
  const fixture = await migrationFolder(undefined, true)
  const cwd = join(fixture.folder, 'consumer')
  const author = join(fixture.folder, 'author')
  const installed = join(cwd, 'node_modules/@sample/catalog')
  const cli = join(aonidaRepositoryRoot, 'packages/aonida/dist/packages/aonida/src/cli.js')
  try {
    await mkdir(cwd)
    await mkdir(join(author, 'migrations/orm'), { recursive: true })
    await writeFile(join(author, 'package.json'), JSON.stringify({ name: '@sample/catalog', version: '1.0.0', type: 'module', exports: './index.js' }))
    await symlink(join(aonidaRepositoryRoot, 'packages/aonida/node_modules/zod'), join(fixture.folder, 'node_modules/zod'), 'dir')
    const source = `import { Module, Model, Operation, api, auth, modules } from 'aonida'
      import { reference, text } from 'aonida/fields'
      import { z } from 'zod'
      export const product = Model({ name: 'product', localization: 'none', schema: { title: text({ required: false }) } })
      export const topic = Model({ name: 'topic', localization: 'none', schema: { title: text({ required: false }) } })
      export const article = Model({ name: 'article', tableName: 'articles', localization: 'none', lifecycle: { drafts: true, revisions: true },
        schema: { title: text({ required: false }), topic: reference('topic', { required: false }) } })
      export const catalog = Module({ name: 'catalog', models: [product, article, topic] })
      const add = Operation.mutation({
        input: z.string(), access: { permission: 'inventory:add', humanOnly: true },
        async run({ ctx, input }) {
          if (!auth.user || auth.actor?.id !== ctx.actor.id) throw Error('missing identity')
          const item = await ctx.documents.create({ model: 'product', data: { title: input } })
          return item.id
        },
      })
      const receive = Operation.mutation({
        input: z.string(), access: { permission: 'receiving:receive', humanOnly: true },
        async run({ ctx, input }) {
          const id = await modules.get('inventory').add(input)
          const item = await ctx.documents.findById({ model: 'product', id })
          if (item?.title !== input) throw Error('missing write')
          await modules.optional('notifications', peer => peer.send(id))
          if (input === 'reject') throw Error('rollback')
          return item.title
        },
      })
      export const receiving = Module({ name: 'receiving', modules: { required: ['inventory', 'catalog'], optional: ['notifications'] },
        permissions: { receive: 'Receive goods' }, api: { receive,
          count: Operation.query({ input: z.object({}), output: z.number(), access: { permission: 'documents:read' },
            run: () => api.count({ model: 'product' }) }),
          invalid: Operation.query({ input: z.string(), access: { permission: 'documents:read' },
            run: ({ input }) => modules.get('inventory').add(input) }),
        } })
      export const inventory = Module({ name: 'inventory', modules: { required: ['catalog'] },
        permissions: { add: 'Add product' }, api: { add }, migrations: new URL('./migrations/', import.meta.url) })`
    await writeFile(join(author, 'index.ts'), source)
    await writeFile(join(author, 'migrations/orm/Migration20261221000000_initial.ts'), `
      import { Migration } from 'aonida/migrations'
      export class Initial extends Migration {
        override up(): void { this.addSql('CREATE TABLE inventory_stock(id serial PRIMARY KEY)') }
      }`)
    for (const path of ['index.ts', 'migrations/orm/Migration20261221000000_initial.ts'])
      execFileSync('bun', ['build', path, '--target=node', '--packages=external', '--outfile=' + path.replace('.ts', '.js')], { cwd: author })
    await writeFile(join(author, '.npmignore'), '**/*.ts\n')
    execFileSync('npm', ['pack', '--ignore-scripts', '--silent'], { cwd: author })
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ type: 'module' }))
    execFileSync('npm', ['install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund', '../author/sample-catalog-1.0.0.tgz'], { cwd })
    await rename(join(author, 'sample-catalog-1.0.0.tgz'), join(fixture.folder, 'sample-catalog-1.0.0.tgz'))
    const config = (declarations: string) => writeFile(join(cwd, 'app.config.ts'), `
      import { Config, Module } from 'aonida'
      import { product, article, topic, catalog, inventory } from '@sample/catalog'
      export default Config({ database: { url: process.env.DATABASE_URL! }, ${declarations} })`)
    const dir = join(installed, 'migrations/orm')
    expect(await readdir(dir)).toEqual(['Migration20261221000000_initial.js'])
    await chmod(dir, 0o555)
    await chmod(installed, 0o555)
    try {
      await withDatabase(async (url, sql) => {
        const invoke = (...args: string[]) => execFileSync('bun', [cli, ...args], { cwd, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' })
        await config('models: [product, article, topic]')
        invoke('migrate')
        invoke('migration:create', 'products')
        invoke('migrate')
        await writeFile(join(cwd, 'init.mjs'), `
          import { createApp } from 'aonida'
          import { product } from '@sample/catalog'
          const app = await createApp({ models: [product], database: { url: process.env.DATABASE_URL, migrations: 'migrations' } }, { production: false })
          try { await app.run(({ locale }) => locale.initialize({ projectName: 'Inventory', locale: { code: 'en' } })) } finally { await app.close() }
        `)
        execFileSync('bun', ['init.mjs'], { cwd, env: { ...process.env, DATABASE_URL: url } })
        await writeFile(join(cwd, 'isolation.mjs'), `
          import assert from 'node:assert/strict'
          import { createApp, Module } from 'aonida'
          import { z } from 'zod'
          const trace = []
          const shared = Module({
            name: 'reports',
            options: z.strictObject({ owner: z.string() }),
            extensionPoints: { columns: z.strictObject({ name: z.string() }) },
            setup: ({ options }) => {
              trace.push('start:' + options.owner)
              return () => { trace.push('stop:' + options.owner) }
            },
            api: ({ options, contributions }) => ({
              describe: () => [options.owner, ...contributions.columns.map(column => column.name)],
            }),
          })
          const start = (owner, peers = []) => createApp({
            database: { url: process.env.DATABASE_URL, migrations: 'migrations' },
            models: [], modules: [shared({ owner }), ...peers],
            extensions: [shared.extend({ columns: [{ name: owner + 'Id' }] })],
          }, { production: false })
          const edge = (name, peer) => Module({ name, modules: { required: [peer] } })
          await assert.rejects(start('invalid', [edge('first', 'second'), edge('second', 'third'), edge('third', 'first')]),
            { code: 'MODULE_CYCLE', message: /first -> second -> third -> first/ })
          assert.deepEqual(trace, [])
          for (const first of ['article', 'topic']) for (const closeFirst of [true, false]) {
            const second = first === 'article' ? 'topic' : 'article'
            trace.length = 0
            const a = await start(first)
            try {
              const b = await start(second)
              try {
                assert.deepEqual(a.services.reports.describe(), [first, first + 'Id'])
                assert.deepEqual(b.services.reports.describe(), [second, second + 'Id'])
                const [closing, survivor, closed, live] = closeFirst
                  ? [a, b, first, second] : [b, a, second, first]
                await closing.close()
                assert.deepEqual(trace, ['start:' + first, 'start:' + second, 'stop:' + closed])
                assert.deepEqual(survivor.services.reports.describe(), [live, live + 'Id'])
                await survivor.close()
              } finally { await b.close() }
            } finally { await a.close() }
            assert.deepEqual(trace, ['start:' + first, 'start:' + second,
              'stop:' + (closeFirst ? first : second), 'stop:' + (closeFirst ? second : first)])
          }
        `)
        execFileSync('bun', ['isolation.mjs'], { cwd, env: { ...process.env, DATABASE_URL: url } })
        await sql`INSERT INTO product(id,title) VALUES ('keep','Blue')`
        await writeFile(join(cwd, 'seed.mjs'), `
          import assert from 'node:assert/strict'
          import { writeFile } from 'node:fs/promises'
          import { article, topic } from '@sample/catalog'
          import { createAppHost } from '${join(aonidaRepositoryRoot, 'packages/aonida/dist/packages/aonida/src/application/instance.js')}'
          const baseURL = 'http://127.0.0.1:4178'
          const secret = 'module-extraction-fixture-secret'
          const email = 'owner@example.test'
          const password = 'secure-fixture-password-2026'
          let resetToken
          const delivery = { name: 'capture', delivers: true, async send(message) {
            resetToken = message.html?.split('reset-password#token=')[1]?.split(/[^a-zA-Z0-9_-]/)[0]
            return { accepted: true }
          } }
          const host = await createAppHost({ models: [article, topic], database: { url: process.env.DATABASE_URL, migrations: 'migrations' },
            providers: { email: { from: 'cms@example.test', adapter: delivery } },
            authentication: { baseURL, secret } }, { production: false })
          try {
            const denied = '1'.repeat(15)
            await assert.rejects(host.authentication.provisionSuperAdmin({ name: 'Owner', email, password: denied }), /Choose a different password/)
            await host.authentication.provisionSuperAdmin({ name: 'Owner', email, password })
            await assert.rejects(host.authentication.operatorResetPassword(email, denied), /Choose a different password/)
            const [owner] = await host.services.accessManagement.lookupActiveUsers({ query: email, limit: 1 })
            const invitation = await host.services.accessManagement.createInvitation({ email: 'reader@example.test', expiresInDays: 1, actorId: owner.id })
            await assert.rejects(host.authentication.establishInvitedAccount({
              email: 'reader@example.test', firstName: 'Read', lastName: 'Only', password: denied,
            }), /Choose a different password/)
            const readerId = await host.authentication.establishInvitedAccount({
              email: 'reader@example.test', firstName: 'Read', lastName: 'Only', password: crypto.randomUUID(),
            })
            await host.services.accessManagement.acceptInvitation({ token: invitation.token, userId: readerId, firstName: 'Read', lastName: 'Only' })
            const role = await host.services.accessManagement.createRole({ name: 'Article reader', actorId: owner.id,
              permissions: ['documents:read', 'model.article:read', 'field.article.title:read', 'field.article.topic:read', 'model.topic:read', 'field.topic.title:read', 'revisions:read', 'publication:publish', 'model.article:publish'] })
            await host.services.accessManagement.assignRoles({ userId: readerId, roleIds: [role.id], actorId: owner.id })
            const related = await host.services.api.create({ model: 'topic', id: 'topic_aaaaaaaaaaaaaaaaaaaaaaaaaa', data: { title: 'Topic retained' } })
            const created = await host.services.api.create({ model: 'article', id: 'article_aaaaaaaaaaaaaaaaaaaaaaaaaa', data: { title: 'Initial draft', topic: related.id } })
            const ready = await host.services.api.update({ model: 'article', id: created.id, expectedVersion: created.version, data: { title: 'Published title' } })
            await host.services.api.publish({ model: 'article', id: created.id, expectedVersion: ready.version })
            const published = await host.services.api.findById({ model: 'article', id: created.id, stage: 'published' })
            assert.equal(published?.title, 'Published title')
            const publishedState = (await host.services.api.getLifecycleMetadata({ model: 'article', ids: [created.id] }))[0]
            await host.services.api.update({ model: 'article', id: created.id, expectedVersion: publishedState.version, data: { title: 'Current draft' } })
            const post = (path, body) => host.authentication.handle(new Request(baseURL + '/api/auth/' + path, {
              method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
              body: JSON.stringify(body),
            }), '127.0.0.1')
            // Refused recovery must preserve the owner's credentials. A subsequent
            // approved recovery must invalidate the session and restore access.
            const ownerLogin = await post('sign-in/email', { email, password })
            assert.equal(ownerLogin.status, 200)
            const ownerCookie = ownerLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
            const temporary = crypto.randomUUID()
            const changeOwner = new Request(baseURL + '/api/auth/change-password', {
              method: 'POST', headers: { origin: baseURL, cookie: ownerCookie, 'content-type': 'application/json' },
              body: JSON.stringify({ currentPassword: password, newPassword: temporary }),
            })
            const changedOwner = await host.authentication.handle(changeOwner, '127.0.0.1')
            assert.equal(changedOwner.status, 200)
            const rotated = changedOwner.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
            const ownerRequest = () => new Request(baseURL, { headers: { cookie: rotated } })
            assert.equal((await host.authentication.actor(ownerRequest())).status, 'ok')
            await host.authentication.operatorResetPassword(email, password)
            assert.notEqual((await host.authentication.actor(ownerRequest())).status, 'ok')
            assert.equal((await post('sign-in/email', { email, password: temporary })).status, 401)
            assert.equal((await post('sign-in/email', { email, password })).status, 200)
            assert.equal((await post('request-password-reset', { email: 'reader@example.test' })).status, 200)
            assert.ok(resetToken)
            const rejected = await post('reset-password', { token: resetToken, newPassword: denied })
            assert.equal(rejected.status, 400)
            assert.equal((await rejected.json()).code, 'PASSWORD_BLOCKED')
            assert.equal((await post('reset-password', { token: resetToken, newPassword: 'secure-reader-password-2026' })).status, 200)
            const login = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
              method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
              body: JSON.stringify({ email: 'reader@example.test', password: 'secure-reader-password-2026' }),
            }), '127.0.0.1')
            const cookie = login.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
            const change = await host.authentication.handle(new Request(baseURL + '/api/auth/change-password', {
              method: 'POST', headers: { origin: baseURL, cookie, 'content-type': 'application/json' },
              body: JSON.stringify({ currentPassword: 'secure-reader-password-2026', newPassword: denied }),
            }), '127.0.0.1')
            assert.equal(change.status, 400)
            assert.equal((await change.json()).code, 'PASSWORD_BLOCKED')
            const retainedSession = await host.authentication.handle(new Request(baseURL + '/api/auth/get-session', { headers: { cookie } }), '127.0.0.1')
            assert.equal(retainedSession.status, 200)
            assert.ok(await retainedSession.json())
            assert.equal((await post('sign-in/email', { email: 'reader@example.test', password: 'secure-reader-password-2026' })).status, 200)
            await writeFile('extraction-cookie', cookie, { mode: 0o600 })
          } finally { await host.close() }
        `)
        execFileSync('bun', ['seed.mjs'], { cwd, env: { ...process.env, DATABASE_URL: url } })
        const cookie = await readFile(join(cwd, 'extraction-cookie'), 'utf8')
        await writeFile(join(cwd, 'extract.mjs'), `
          import assert from 'node:assert/strict'
          import { createApp, Module } from 'aonida'
          import { article, catalog, topic } from '@sample/catalog'
          const mode = process.argv[2]
          const baseURL = 'http://127.0.0.1:4178'
          const config = mode === 'root'
            ? { models: [article, topic] }
            : { models: [], modules: [mode === 'package' || mode === 'revoked' ? catalog : Module({ name: 'catalog', models: [article, topic] })] }
          const app = await createApp({ ...config, database: { url: process.env.DATABASE_URL, migrations: 'migrations' },
            authentication: { baseURL, secret: 'module-extraction-fixture-secret' } }, { production: false })
          try {
            const request = new Request(baseURL + '/', { headers: { cookie: process.env.EXTRACTION_COOKIE } })
            await app.withRequest(request, async ({ auth }) => {
              assert.equal(auth.actor?.type, 'user')
              const id = 'article_aaaaaaaaaaaaaaaaaaaaaaaaaa'
              if (mode === 'revoked') {
                await assert.rejects(app.api.findById({ model: 'article', id }), { code: 'RECORD_ACCESS_DENIED' })
                return
              }
              const draft = await app.api.findById({ model: 'article', id })
              const published = await app.api.findById({ model: 'article', id, stage: 'published' })
              assert.deepEqual({ id: draft.id, title: draft.title, topic: draft.topic },
                { id, title: 'Current draft', topic: 'topic_aaaaaaaaaaaaaaaaaaaaaaaaaa' })
              assert.deepEqual({ id: published.id, title: published.title, topic: published.topic },
                { id, title: 'Published title', topic: 'topic_aaaaaaaaaaaaaaaaaaaaaaaaaa' })
              await assert.rejects(app.api.update({ model: 'article', id, data: { title: 'Forbidden update' }, expectedVersion: draft.version }),
                { code: 'RECORD_ACCESS_DENIED' })
              const revisions = (await app.api.findRevisions({ model: 'article', id })).results
              assert.ok(revisions.length >= 2)
              const details = await Promise.all(revisions.map(revision => app.api.findRevision({ model: 'article', id, revisionId: revision.id })))
              assert.ok(details.some(revision => revision?.snapshot?.title === 'Published title'))
              assert.ok(details.some(revision => revision?.snapshot?.title === 'Initial draft'))
            })
          } finally { await app.close() }
        `)
        const extract = (mode: string) => execFileSync('bun', ['extract.mjs', mode], {
          cwd, env: { ...process.env, DATABASE_URL: url, EXTRACTION_COOKIE: cookie },
        })
        extract('root')
        const before = await sql`SELECT tableoid,id,title FROM product`
        const articleOid = await sql`SELECT 'articles'::regclass::oid AS oid`
        await config("modules: [Module({ name: 'catalog', models: [product, article, topic] })]")
        expect(invoke('migration:create', 'local')).toContain('Nothing to generate')
        extract('local')
        await config('modules: [catalog]')
        expect(invoke('migration:create', 'package')).toContain('Nothing to generate')
        extract('package')
        expect(await sql`SELECT 'articles'::regclass::oid AS oid`).toEqual(articleOid)
        expect(await sql`SELECT owner FROM aonida_storage_owners WHERE kind='relation' AND identity='articles'`).toEqual([{ owner: 'application' }])
        await config('modules: [catalog({ enabled: false })]')
        expect(invoke('migration:create', 'disabled')).toContain('Nothing to generate')
        expect(await sql`SELECT tableoid,id,title FROM product`).toEqual(before)
        await config('modules: [catalog, inventory]')
        extract('package')
        await writeFile(join(cwd, 'revoke.mjs'), `
          import assert from 'node:assert/strict'
          import { createAppHost } from '${join(aonidaRepositoryRoot, 'packages/aonida/dist/packages/aonida/src/application/instance.js')}'
          import { catalog } from '@sample/catalog'
          const host = await createAppHost({
            models: [], modules: [catalog({ enabled: false })],
            database: { url: process.env.DATABASE_URL, migrations: 'migrations' },
            authentication: { baseURL: 'http://127.0.0.1:4178', secret: 'module-extraction-fixture-secret' },
          }, { production: false })
          try {
            const access = host.services.accessManagement
            const [owner] = await access.lookupActiveUsers({ query: 'owner@example.test', limit: 1 })
            const [reader] = await access.lookupActiveUsers({ query: 'reader@example.test', limit: 1 })
            assert.ok(owner && reader && owner.id !== reader.id)
            await access.assignRoles({ userId: reader.id, roleIds: [], actorId: owner.id })
          } finally { await host.close() }
        `)
        execFileSync('bun', ['revoke.mjs'], { cwd, env: { ...process.env, DATABASE_URL: url } })
        extract('revoked')
        const model = JSON.parse(invoke('models:inspect', 'product', '--storage', '--json'))
        expect(model.configuration.models[0]).toMatchObject({ module: 'catalog', migrationOwner: 'application', storage: { document: 'product' } })
        expect(JSON.parse(invoke('migration:status', '--module', 'inventory', '--json')).state).toBe('pending')
        invoke('migrate')
        expect(JSON.parse(invoke('migration:status', '--module', 'inventory', '--json')).state).toBe('up-to-date')
        expect(JSON.parse(invoke('models:audit', '--json')).database.checks[0].storage).toBe('compatible')
        expect(invoke('migration:create', 'unchanged')).toContain('Nothing to generate')
        expect(await sql`SELECT tableoid,id,title FROM product`).toEqual(before)
        // The test host owns account bootstrap. The installed archive uses only public exports.
        await writeFile(join(cwd, 'qualify.mjs'), `
          import assert from 'node:assert/strict'
          import { createAppHost } from '${join(aonidaRepositoryRoot, 'packages/aonida/dist/packages/aonida/src/application/instance.js')}'
          import { catalog, inventory, receiving } from '@sample/catalog'
          const baseURL = 'http://127.0.0.1:4178'
          const host = await createAppHost({ models: [], modules: [catalog, inventory, receiving],
            database: { url: process.env.DATABASE_URL, migrations: 'migrations' },
            authentication: { baseURL, secret: crypto.randomUUID() } }, { production: false })
          try {
            const credentials = { email: 'owner@example.test', password: 'secure-fixture-password-2026' }
            const login = await host.authentication.handle(new Request(baseURL + '/api/auth/sign-in/email', {
              method: 'POST', headers: { origin: baseURL, 'content-type': 'application/json' },
              body: JSON.stringify(credentials),
            }), '127.0.0.1')
            const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
            const service = host.app.modules.get('receiving')
            await assert.rejects(service.receive('anonymous'), { code: 'RECORD_ACCESS_DENIED' })
            await host.app.withRequest(new Request(baseURL, { headers: { cookie } }), async () => {
              assert.equal(await service.receive('accepted'), 'accepted')
              await assert.rejects(service.receive('reject'))
              await assert.rejects(service.invalid('query-write'), { code: 'INVALID_OPERATION' })
              assert.equal(await service.count({}), 2)
            })
          } finally { await host.close() }
        `)
        execFileSync('bun', ['qualify.mjs'], { cwd, env: { ...process.env, DATABASE_URL: url } })
        expect(await sql`SELECT title FROM product ORDER BY title COLLATE "C"`).toEqual([{ title: 'Blue' }, { title: 'accepted' }])
        expect(await sql`INSERT INTO inventory_stock DEFAULT VALUES RETURNING id`).toEqual([{ id: 1 }])
        const retained = async () => ({
          products: await sql`SELECT tableoid,id,title FROM product ORDER BY id`,
          stock: await sql`SELECT tableoid,id FROM inventory_stock ORDER BY id`,
          owners: await sql`SELECT kind,identity,owner FROM aonida_storage_owners ORDER BY kind,identity,owner`,
        })
        const inventoryBeforeRemoval = await retained()
        const scope = join(cwd, 'node_modules/@sample')
        const removed = join(fixture.folder, 'removed-packages')
        await rename(scope, removed)
        try {
          const consumer = (dependency: 'optional' | 'required') => writeFile(join(cwd, 'app.config.ts'), `
            import { Config, Module } from 'aonida'
            const orders = Module({ name: 'orders', modules: { ${dependency}: ['inventory'] } })
            export default Config({ database: { url: process.env.DATABASE_URL! }, modules: [orders] })`)
          await consumer('optional')
          const info = JSON.parse(invoke('app:info', '--json'))
          expect(info.modules).toEqual(['orders'])
          expect(info.checks).toContainEqual(expect.objectContaining({
            owner: 'orders', code: 'OPTIONAL_DEPENDENCY_ABSENT', dependencyChain: ['orders', 'inventory'],
          }))
          expect(invoke('migration:create', 'absent')).toContain('Nothing to generate')
          expect(await retained()).toEqual(inventoryBeforeRemoval)
          await consumer('required')
          const result = spawnSync('bun', [cli, 'config:validate', '--json'], {
            cwd, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url },
          })
          expect(result.status).toBe(1)
          expect(JSON.parse(result.stdout)).toMatchObject({
            phase: 'configuration', diagnostic: { code: 'MISSING_DEPENDENCY', dependencyChain: ['orders', 'inventory'] },
          })
          expect(await retained()).toEqual(inventoryBeforeRemoval)
        } finally {
          await rename(removed, scope)
        }
        await config('modules: [catalog, inventory]')
        expect(JSON.parse(invoke('migration:status', '--module', 'inventory', '--json')).state).toBe('up-to-date')
        expect(await retained()).toEqual(inventoryBeforeRemoval)
        expect(await readFile(join(dir, 'Migration20261221000000_initial.js'), 'utf8')).toContain('CREATE TABLE inventory_stock')

        const upgradeName = 'Migration20261222000000_recoverable_upgrade'
        const upgradeSource = join(author, 'migrations/orm', upgradeName + '.ts')
        const packUpgrade = async (version: string, statements: string[]) => {
          await writeFile(upgradeSource, `
            import { Migration } from 'aonida/migrations'
            export class RecoverableUpgrade extends Migration {
              override up(): void {
                ${statements.map(statement => `this.addSql('${statement}')`).join('\n                ')}
              }
            }`)
          execFileSync('bun', ['build', 'migrations/orm/' + upgradeName + '.ts', '--target=node', '--packages=external',
            '--outfile=migrations/orm/' + upgradeName + '.js'], { cwd: author })
          await writeFile(join(author, 'package.json'), JSON.stringify({
            name: '@sample/catalog', version, type: 'module', exports: './index.js',
          }))
          await chmod(installed, 0o755)
          await chmod(dir, 0o755)
          execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', fixture.folder], { cwd: author })
          try {
            execFileSync('npm', ['install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund',
              '../sample-catalog-' + version + '.tgz'], { cwd })
          } finally {
            await chmod(installed, 0o555)
            await chmod(dir, 0o555)
          }
          expect(JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')).version).toBe(version)
        }
        await packUpgrade('1.0.1', [
          'CREATE TABLE recoverable_upgrade_probe (id integer PRIMARY KEY)',
          'THIS IS AN INVALID UPGRADE STATEMENT',
        ])
        const failedUpgrade = spawnSync('bun', [cli, 'migrate'], {
          cwd, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url },
        })
        expect(failedUpgrade.status).not.toBe(0)
        expect(failedUpgrade.stdout + failedUpgrade.stderr).toContain('APPLICATION_ERROR')
        expect(await sql`SELECT to_regclass('recoverable_upgrade_probe') AS probe`).toEqual([{ probe: null }])
        expect(JSON.parse(invoke('migration:status', '--module', 'inventory', '--json'))).toMatchObject({
          state: 'pending', pending: 1,
        })
        expect(await retained()).toEqual(inventoryBeforeRemoval)

        await packUpgrade('1.0.2', ['CREATE TABLE recoverable_upgrade_probe (id integer PRIMARY KEY)'])
        invoke('migrate')
        expect(JSON.parse(invoke('migration:status', '--module', 'inventory', '--json')).state).toBe('up-to-date')
        expect(await sql`SELECT to_regclass('recoverable_upgrade_probe')::text AS probe`)
          .toEqual([{ probe: 'recoverable_upgrade_probe' }])
        const afterUpgrade = await retained()
        expect(afterUpgrade.products).toEqual(inventoryBeforeRemoval.products)
        expect(afterUpgrade.stock).toEqual(inventoryBeforeRemoval.stock)
        expect(afterUpgrade.owners).toContainEqual({
          kind: 'relation', identity: 'recoverable_upgrade_probe', owner: 'module:inventory',
        })
        expect(afterUpgrade.owners.filter(owner => owner.identity !== 'recoverable_upgrade_probe'))
          .toEqual(inventoryBeforeRemoval.owners)
      })
    } finally {
      await chmod(installed, 0o755)
      await chmod(dir, 0o755)
    }
  } finally { await fixture.dispose() }
}, 180000)
