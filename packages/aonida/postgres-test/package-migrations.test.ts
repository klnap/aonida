import { execFileSync } from 'node:child_process'
import { chmod, symlink, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { aonidaRepositoryRoot, migrationFolder, withDatabase } from '../../../tooling/testing/postgres/support.js'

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
      import { text } from 'aonida/fields'
      import { z } from 'zod'
      export const product = Model({ name: 'product', localization: 'none', schema: { title: text({ required: false }) } })
      export const catalog = Module({ name: 'catalog', models: [product] })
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
    const config = (declarations: string) => writeFile(join(cwd, 'app.config.ts'), `
      import { Config, Module } from 'aonida'
      import { product, catalog, inventory } from '@sample/catalog'
      export default Config({ database: { url: process.env.DATABASE_URL! }, ${declarations} })`)
    const dir = join(installed, 'migrations/orm')
    expect(await readdir(dir)).toEqual(['Migration20261221000000_initial.js'])
    await chmod(dir, 0o555)
    await chmod(installed, 0o555)
    try {
      await withDatabase(async (url, sql) => {
        const invoke = (...args: string[]) => execFileSync('bun', [cli, ...args], { cwd, env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' })
        await config('models: [product]')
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
        await sql`INSERT INTO product(id,title) VALUES ('keep','Blue')`
        const before = await sql`SELECT tableoid,id,title FROM product`
        await config("modules: [Module({ name: 'catalog', models: [product] })]")
        expect(invoke('migration:create', 'local')).toContain('Nothing to generate')
        await config('modules: [catalog({ enabled: false })]')
        expect(invoke('migration:create', 'disabled')).toContain('Nothing to generate')
        expect(await sql`SELECT tableoid,id,title FROM product`).toEqual(before)
        await config('modules: [catalog, inventory]')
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
            const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
            await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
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
        expect(await readFile(join(dir, 'Migration20261221000000_initial.js'), 'utf8')).toContain('CREATE TABLE inventory_stock')
      })
    } finally {
      await chmod(installed, 0o755)
      await chmod(dir, 0o755)
    }
  } finally { await fixture.dispose() }
}, 60000)
