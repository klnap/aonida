import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function packLoans(options) {
  const author = join(options.cwd, 'loan-author')
  await mkdir(author)
  for (const file of ['package.json', 'tsconfig.json', 'index.ts', 'dashboard.tsx']) {
    await copyFile(new URL('./fixtures/loans/' + file, import.meta.url), join(author, file))
  }
  const compile = { ...options, cwd: author }
  await run(resolve('node_modules/.bin/tsc'), ['-p', 'tsconfig.json', '--skipLibCheck', 'false'], compile)
  const archive = join(options.cwd, 'loans.tgz')
  await run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', archive], compile)
  const { stdout } = await run('tar', ['-tzf', archive], options)
  assert.deepEqual(stdout.trim().split('\n').sort(), [
    'package/dist/dashboard.d.ts',
    'package/dist/dashboard.js',
    'package/dist/index.d.ts',
    'package/dist/index.js',
    'package/package.json',
  ])
  await run('bun', ['add', '--ignore-scripts', './loans.tgz'], options)
  const declaration = await readFile(join(options.cwd, 'node_modules/@fixture/loans/dist/index.d.ts'), 'utf8')
  assert.match(declaration, /export default loans/)
  await writeFile(join(options.cwd, 'loan-types.mts'), `
    import { Module, type ModulePeers } from 'aonida'
    import loans, { inventory, calendar } from '@fixture/loans'
    import { loansDashboard } from '@fixture/loans/dashboard'
    type Peers = ModulePeers<typeof loans | typeof inventory | typeof calendar>
    declare const service: Peers['loans']
    const result: boolean = (await service.approve({ id: 'loan', expectedVersion: 1 })).approved
    const label: string | undefined = service.calendarLabel()
    // @ts-expect-error approval must carry the observed version
    await service.approve({ id: 'loan' })
    // @ts-expect-error private implementation is outside the export map
    await import('@fixture/loans/dist/index.js')
    Module<Peers>()({
      name: 'desk', modules: { required: ['loans'] },
      api: ({ modules }) => ({
        // @ts-expect-error knowing an inventory type does not declare a dependency
        stock: () => modules.get('inventory').available(),
      }),
    })
    void [result, label, loansDashboard]
  `)
  await run(resolve('node_modules/.bin/tsc'), [
    '--strict', '--noEmit', '--target', 'ES2022', '--module', 'NodeNext', '--types', 'node', 'loan-types.mts',
  ], options)
  for (const runtime of ['node', 'bun']) {
    await run(runtime, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import { pathToFileURL } from 'node:url'
      import { resolve } from 'node:path'
      import loans, { loans as named } from '@fixture/loans'
      assert.equal(loans, named)
      for (const [entry, file] of [['@fixture/loans', 'index'], ['@fixture/loans/dashboard', 'dashboard']]) {
        assert.equal(import.meta.resolve(entry), pathToFileURL(resolve('node_modules/@fixture/loans/dist/' + file + '.js')).href)
      }
      await assert.rejects(import('@fixture/loans/dist/index.js'), error => ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code))
    `], options)
  }

  // Generate bindings from the installed package before the synthetic facade tests.
  const host = join(options.cwd, 'loan-host')
  await mkdir(host)
  await writeFile(join(host, 'package.json'), JSON.stringify({
    type: 'module',
    imports: {
      '#aonida/facades': './.aonida/facades.js',
      '#aonida/dashboard/facades': './.aonida/dashboard-facades.js',
    },
  }))
  const cli = join(options.cwd, 'node_modules/.bin/aonida')
  await writeFile(join(host, 'desk.tsx'), `
    import { loansDashboard } from '@fixture/loans/dashboard'
    import { auth, loans } from '#aonida/dashboard/facades'
    export default { modules: [loansDashboard({ auth, loans })] }
  `)
  const browser = join(host, '.aonida/dashboard-facades.d.ts')
  for (const registrations of ['inventory, loans, calendar', 'inventory, loans', '']) {
    await writeFile(join(host, 'app.config.ts'), `
      import { Config } from 'aonida'
      ${registrations ? "import loans, { inventory, calendar } from '@fixture/loans'" : ''}
      export default Config({
        modules: [${registrations}],
        dashboard: { path: '/studio', ${registrations ? "entry: './desk.tsx'" : ''} },
      })
    `)
    await run('bun', [cli, 'build'], { ...options, cwd: host })
    const assets = join(host, '.aonida/build/dashboard/_assets')
    let desk = false
    for (const file of await readdir(assets)) {
      if (!file.endsWith('.js')) continue
      const code = await readFile(join(assets, file), 'utf8')
      assert.doesNotMatch(code, /AONIDA_LOANS_SERVER_ONLY_68J/)
      if (code.includes('Loan desk')) desk = true
    }
    assert.equal(desk, Boolean(registrations))
    const bindings = await readFile(browser, 'utf8')
    assert.equal(bindings.includes('readonly useApprove:'), Boolean(registrations))
    const server = await readFile(join(host, '.aonida/facades.js'), 'utf8')
    assert.equal(server.includes('modules.get("loans")'), Boolean(registrations))
  }
}
