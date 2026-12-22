import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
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
    const source = `import { Module, Model } from 'aonida'
      import { text } from 'aonida/fields'
      export const product = Model.collection({ name: 'product', localization: 'none', fields: { title: text() } })
      export const catalog = Module({ name: 'catalog', models: [product] })
      export const inventory = Module({ name: 'inventory', migrations: new URL('./migrations/', import.meta.url) })`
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
        expect(await sql`INSERT INTO inventory_stock DEFAULT VALUES RETURNING id`).toEqual([{ id: 1 }])
        expect(await readFile(join(dir, 'Migration20261221000000_initial.js'), 'utf8')).toContain('CREATE TABLE inventory_stock')
      })
    } finally {
      await chmod(installed, 0o755)
      await chmod(dir, 0o755)
    }
  } finally { await fixture.dispose() }
}, 60000)
