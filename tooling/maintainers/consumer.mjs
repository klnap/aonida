import { installedFacades } from './installed-facades.mjs'
import { installedTypesCheck } from './installed-types-check.mjs'
import { installedProjection } from './installed-projection.mjs'
import { installedStarterContract } from './installed-starter-contract.mjs'
import { installedExports } from './installed-exports.mjs'
import { packLoans } from './packed-loans.mjs'
// Disposable read-only registry. Only the candidate archives are served locally.
// Ordinary third-party dependency metadata comes from the public npm registry.
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { access, chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const run = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), 'aonida-consumers-'))
const removedAuth = /["'`](?:better-auth(?:[/@"'`])|@better-auth\/)/
assert.doesNotMatch(await readFile('bun.lock', 'utf8'), removedAuth, 'Removed Auth dependency in locked graph')
const packages = new Map()
const requests = new Set()
const publicNames = new Set(['@t3-oss/env-core'])
for (const [, name] of (await readFile('bun.lock', 'utf8')).matchAll(
  /\["([^"\s]+)@\d[^"\s]*", "",/g,
))
  if (!name.includes('aonida')) publicNames.add(name)
const tarballs = new Set()
const registry = createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' || req.headers.authorization) return res.writeHead(403).end()
    const path = decodeURIComponent(new URL(req.url, origin).pathname.slice(1))
    const name = path.split('/-/')[0]
    const entry = packages.get(name)
    if (!entry) {
      if (tarballs.has(path)) {
        const tar = await fetch('https://registry.npmjs.org/' + path, {
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
        })
        return res.writeHead(tar.status).end(Buffer.from(await tar.arrayBuffer()))
      }
      if (!publicNames.has(path)) return res.writeHead(404).end()
      const response = await fetch('https://registry.npmjs.org/' + path.replace('/', '%2f'), {
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      })
      const bytes = Buffer.from(await response.arrayBuffer())
      // A fresh consumer may select newer transitive packages than the workspace lock.
      // Permit only names and npm tarballs already disclosed by public metadata.
      if (response.ok)
        for (const version of Object.values(JSON.parse(bytes).versions)) {
          for (const dependency of Object.keys({
            ...version.dependencies,
            ...version.optionalDependencies,
            ...version.peerDependencies,
          })) {
            if (
              /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(dependency) &&
              !dependency.includes('aonida')
            )
              publicNames.add(dependency)
          }
          if (version.dist?.tarball?.startsWith('https://registry.npmjs.org/'))
            tarballs.add(decodeURIComponent(new URL(version.dist.tarball).pathname.slice(1)))
        }
      return res.writeHead(response.status, { 'content-type': 'application/json' }).end(bytes)
    }
    const { manifest, archive, integrity } = entry
    const file = name + '/-/candidate.tgz'
    if (path === file) {
      requests.add(name)
      return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(archive)
    }
    if (path !== name) return res.writeHead(404).end()
    const version = manifest.version
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        name,
        'dist-tags': { latest: version, candidate: version },
        versions: {
          [version]: {
            ...manifest,
            dist: {
              tarball: origin + '/' + file,
              integrity,
              shasum: createHash('sha1').update(archive).digest('hex'),
            },
          },
        },
      }),
    )
  } catch {
    res.writeHead(502).end()
  }
})
let origin
try {
  for (const dir of ['sdk', 'aonida', 'create-aonida']) {
    const file = join(root, dir + '.tgz')
    execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', file], {
      cwd: 'packages/' + dir,
    })
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', file, 'package/package.json']))
    const archive = await readFile(file)
    packages.set(manifest.name, {
      manifest,
      archive,
      integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64'),
    })
  }
  await new Promise((ok, fail) => registry.once('error', fail).listen(0, '127.0.0.1', ok))
  assert.equal(registry.address().address, '127.0.0.1')
  origin = 'http://127.0.0.1:' + registry.address().port
  assert.equal((await fetch(origin + '/aonida', { method: 'PUT' })).status, 403)
  const release = process.argv.includes('--release')
  const managers = process.argv.slice(2).filter(arg => arg !== '--release')
  const results = new Map()
  for (const manager of managers.length ? managers : ['bun', 'npm', 'pnpm', 'yarn']) {
    assert.ok(['bun', 'npm', 'pnpm', 'yarn'].includes(manager))
    const home = join(root, manager)
    const cwd = join(home, 'consumer Łódź')
    await mkdir(cwd, { recursive: true })
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      CI: '1',
      npm_config_registry: origin,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_userconfig: join(home, '.npmrc'),
      npm_config_cache: join(home, 'cache'),
      BUN_INSTALL_CACHE_DIR: join(home, 'bun-cache'),
      YARN_CACHE_FOLDER: join(home, 'yarn-cache'),
      YARN_IGNORE_PATH: '1',
    }
    await writeFile(
      env.npm_config_userconfig,
      'registry=' + origin + '\nignore-scripts=true\naudit=false\n',
    )
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        private: true,
        type: 'module',
        dependencies: {
          ...(manager === 'bun' && { react: '19', '@types/react': '19' }),
          '@types/node': JSON.parse(await readFile('node_modules/@types/node/package.json', 'utf8'))
            .version,
          zod: JSON.parse(await readFile('packages/aonida/node_modules/zod/package.json', 'utf8'))
            .version,
          '@t3-oss/env-core': JSON.parse(
            await readFile('packages/create-aonida/starter/package.json', 'utf8'),
          ).dependencies['@t3-oss/env-core'],
          'create-aonida': 'candidate',
          '@aonida/sdk': 'latest',
          aonida: packages.get('aonida').manifest.version,
        },
      }),
    )
    requests.clear()
    const options = { cwd, env, timeout: 240000, maxBuffer: 4 * 1024 * 1024 }
    const args = ['install', '--ignore-scripts', '--registry', origin]
    if (manager === 'pnpm') args.push('--store-dir', join(home, 'store'))
    await run(manager, args, options)
    assert.deepEqual(requests, new Set(packages.keys()))
    if (release) {
      const { auditConsumer } = await import('./consumer-audit.mjs')
      const { installedEmail } = await import('./consumer-email.mjs')
      const version = (await run(manager, ['--version'], options)).stdout.trim()
      const audit = await auditConsumer(manager, options, packages, publicNames, version)
      const email = await installedEmail(cwd)
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      console.log(JSON.stringify({ revision, manager, version, ...audit, email }))
      results.set(manager, audit.passed)
    }
    if (manager === 'bun') await packLoans(options)
    if (manager === 'bun') await installedExports(options)
    if (manager === 'bun') await installedProjection(cwd)
    if (manager === 'bun') await installedFacades(cwd)
    // The native runtime must stay free of provider packages in nested and isolated layouts.
    const tree = await readdir(join(cwd, 'node_modules'), { recursive: true })
    assert.deepEqual(tree.filter(path => /(?:^|[\\/])(?:better-auth|@better-auth[\\/][^\\/]+)[\\/]package\.json$/.test(path)), [])
    for (const [name, { manifest }] of packages) {
      const installed = JSON.parse(
        await readFile(join(cwd, 'node_modules', name, 'package.json'), 'utf8'),
      )
      assert.equal(installed.version, manifest.version)
      assert.equal(installed.name, name)
      assert.doesNotMatch(JSON.stringify(installed), removedAuth, name + ' declares a removed Auth package')
      const directory = join(cwd, 'node_modules', name)
      for (const path of await readdir(directory, { recursive: true })) {
        if (!/\.(?:d\.[cm]?ts|[cm]?js)$/.test(path) || path.split(sep).includes('node_modules')) continue
        assert.doesNotMatch(await readFile(join(directory, path), 'utf8'), removedAuth, name + '/' + path)
      }
    }
    await run(join(cwd, 'node_modules/.bin/create-aonida'), ['starter', '--no-install'], options)
    const starter = join(cwd, 'starter')
    const instructions = join(starter, 'AGENTS.md')
    const original = await readFile(instructions, 'utf8')
    const cli = join(cwd, 'node_modules/.bin/aonida')
    await installedTypesCheck(cli, {
      ...options, cwd: starter, env: { ...env, DATABASE_URL: 'postgres://localhost:1/offline' },
    })
    await installedStarterContract(cli, {
      ...options, cwd: starter, env: { ...env, DATABASE_URL: 'postgres://localhost:1/offline' },
    })
    const nodeCli = join(cwd, 'node_modules/aonida', packages.get('aonida').manifest.bin.aonida)
    await assert.rejects(
      run('node', [nodeCli, 'config:validate', '--json'], { ...options, cwd: starter }),
      error => {
        assert.equal(error.code, 1)
        const { diagnostic, phase } = JSON.parse(error.stdout)
        assert.equal(phase, 'configuration')
        assert.equal(diagnostic.code, 'COMMAND_FAILED')
        assert.match(diagnostic.message, /bun run aonida .*app\.config\.ts/)
        return true
      },
    )
    const docs = join(cwd, 'node_modules/aonida/dist/docs')
    const check = () => run(cli, ['agents:update', '--check'], { ...options, cwd: starter })
    await check()
    const version = packages.get('aonida').manifest.version
    const catalogueFiles = []
    if (manager === 'bun') {
      const commandIndex = JSON.parse((await run(cli, ['commands', '--json'], options)).stdout)
      const commandHelp = (await run(cli, ['--help'], options)).stdout.split('\n\n')[2]
      assert.equal(commandIndex.version, version)
      assert.match(commandIndex.commandContract, /^[a-f0-9]{64}$/)
      assert.deepEqual(
        new Set(commandIndex.commands.flatMap(({ name, aliases }) => [name, ...aliases]).filter(name => !name.includes(' '))),
        new Set(commandHelp.split('\n').map(line => line.split(' ')[0])),
      )
      const sentinel = join(cwd, 'app.config.ts')
      const unreachableConfig = 'throw new Error("Offline command discovery loaded the app")\n'
      await writeFile(sentinel, unreachableConfig, { flag: 'wx' })
      try {
        const inspect = args => run(cli, ['commands', ...args, '--json'], options)
        assert.deepEqual(JSON.parse((await inspect([])).stdout), commandIndex)
        const modelCommand = JSON.parse((await inspect(['describe', 'models:list'])).stdout)
        assert.equal(modelCommand.commandContract, commandIndex.commandContract)
        assert.equal(modelCommand.commands[0].name, 'models')
        const { stdout } = await inspect(['check', 'types:generate', 'command-check-only.ts', '--check'])
        const check = JSON.parse(stdout)
        assert.equal(check.commandContract, commandIndex.commandContract)
        assert.deepEqual(check.effects.localWrites, [])
        assert.deepEqual(check.effects.temporaryLocalWrites, [])
        assert.equal(check.executed, false)
        await assert.rejects(inspect(['check', 'agents:update', '--check', '--check']), error => {
          assert.equal(error.code, 2)
          assert.equal(JSON.parse(error.stdout).valid, false)
          return true
        })
        await assert.rejects(access(join(cwd, 'command-check-only.ts')), { code: 'ENOENT' })
        assert.equal(await readFile(sentinel, 'utf8'), unreachableConfig)
      } finally {
        await rm(sentinel)
      }
      const catalogue = JSON.parse((await run(cli, ['capabilities', '--json'], options)).stdout)
      assert.equal(catalogue.packageVersion, version)
      assert.equal(catalogue.status, 'ok')
      // Observe successful discovery reads in the disposable CLI process, including repeated reads.
      const trace = join(cwd, 'trace-guidance.mjs')
      await writeFile(trace, `
        import fs from 'node:fs/promises'
        import { syncBuiltinESMExports } from 'node:module'
        import { dirname, relative, resolve } from 'node:path'
        import { fileURLToPath } from 'node:url'
        const root = resolve(dirname(await fs.realpath(process.argv[1])), '../../../..')
        const read = fs.readFile
        fs.readFile = async (file, ...args) => {
          const result = await read(file, ...args)
          const path = relative(root, file instanceof URL ? fileURLToPath(file) : file)
          if (!path.startsWith('..')) console.error('guidance-read:' + JSON.stringify(path))
          return result
        }
        syncBuiltinESMExports()
      `)
      const reads = new Map()
      const lookup = async (mode, task) => {
        const { stdout, stderr } = await run('node', ['--import', trace, nodeCli, 'docs', mode, task, '--json'], { ...options, cwd: starter })
        const result = JSON.parse(stdout)
        const opened = stderr.split('\n').filter(line => line.startsWith('guidance-read:'))
          .map(line => JSON.parse(line.slice('guidance-read:'.length)))
        assert.ok(opened.includes('package.json'))
        assert.ok(opened.includes('dist/packages/aonida/src/application/guidance.json'))
        reads.set(result, opened)
        return result
      }
      const route = task => lookup('route', task)
      const approval = await route('Add a permission-checked approval action to a list')
      assert.equal(approval.packageVersion, version)
      assert.equal(approval.role, 'application')
      assert.deepEqual(approval.results.map(item => item.publicImport), [
        "import { Operation } from 'aonida'", "import { ListView } from 'aonida/dashboard'",
      ])
      assert.deepEqual(approval.missing, [])
      assert.doesNotMatch(JSON.stringify(approval), /packages\/|tooling\/|check:fast/)
      const model = await route('add a model')
      assert.equal(model.results[0].publicImport, "import { Model } from 'aonida'")
      const migration = await route('review a migration')
      assert.ok(migration.trustedChecks.includes('bun run aonida migration:review --json'))
      for (const [brief, routed, required] of [
        ['Add a permission-checked approval action to a list', approval, ['business-operations.md', 'views.md']],
        ['add a model', model, ['models-modules-providers.md']],
        ['review a migration', migration, ['migrations.md']],
      ]) {
        const search = await lookup('search', brief)
        for (const [mode, response] of [['search', search], ['route', routed]]) {
          const hits = response.results.map(item => item.guidance?.split('#')[0])
          const rank = hits.findIndex(hit => required.some(name => hit === 'dist/docs/' + name))
          const mandatory = ['dist/docs/skills/aonida-development/SKILL.md', ...required.map(name => 'dist/docs/' + name)]
          const opened = reads.get(response)
          for (const path of new Set([...(response.mandatory ?? []), ...hits])) {
            if (!path) continue
            assert.match(path, /^dist\/docs\/(?:[\w-]+\/)*[\w.-]+\.md$/)
            if (mode === 'route') assert.ok(opened.includes(path), path)
            if (opened.includes(path)) continue
            const text = await readFile(join(cwd, 'node_modules/aonida', path), 'utf8')
            assert.ok(text.trim(), path)
            opened.push(path)
          }
          const guidanceFilesOpened = [...new Set(opened)]
          const missing = mandatory.filter(path => !guidanceFilesOpened.includes(path))
          if (mode === 'route') assert.deepEqual(missing, [])
          console.log(JSON.stringify({ brief, mode, bytes: Buffer.byteLength(JSON.stringify(response)),
            firstRelevant: rank < 0 ? null : rank + 1, guidanceFilesOpened, reads: opened.length, missing }))
        }
      }
      const help = (await run(cli, ['--help'], options)).stdout
      for (const command of [...model.trustedChecks, ...migration.trustedChecks])
        assert.ok(help.includes(command.split(' ')[3]), command)
      await writeFile(join(cwd, 'catalogue-route.ts'), [...approval.results, ...model.results].map(item => item.publicImport).join('\n'))
      catalogueFiles.push('catalogue-route.ts')
      for (const id of ['media.upload', 'operations.protected-mutation', 'dashboard.data-table'])
        assert.ok(catalogue.results.some(entry => entry.id === id), id)
      for (const entry of catalogue.results) {
        const file = 'catalogue-' + catalogueFiles.length + '.tsx'
        await writeFile(join(cwd, file), entry.example)
        catalogueFiles.push(file)
      }
    }
    assert.equal(
      JSON.parse(await readFile(join(starter, 'package.json'), 'utf8')).dependencies.aonida,
      version,
    )
    for (const [name, { manifest }] of packages) {
      const readme = await readFile(join(cwd, 'node_modules', name, 'README.md'), 'utf8')
      assert.ok(readme.includes(manifest.name) || readme.includes('Aonida'))
    }
    for (const file of [
      'index.md',
      'skills/aonida-development/SKILL.md',
      'skills/aonida/SKILL.md',
    ]) {
      const body = await readFile(join(docs, file), 'utf8')
      assert.doesNotMatch(body, /aonida-verify|docs\/maintenance\.md|aonida-resume\.json/)
      for (const [, link] of body.matchAll(/\]\(([^)#\s]+)/g)) {
        if (/^https?:/.test(link)) continue
        const destination = resolve(docs, file, '..', link)
        assert.ok(destination.startsWith(docs + sep))
        await access(destination)
      }
    }
    const ownerNotes = '# Zespół Łódź\r\n\r\n'
    const localFooter = '\r\nNotatki zespołu 🌱\r\n'
    const crlfBlock = original.replace(/\r?\n/g, '\r\n')
    const owned = ownerNotes + crlfBlock + localFooter
    // Simulate an in-place upgrade with guidance from before the development skill shipped.
    const stale = owned.replace(
      /^Read `dist\/docs\/index\.md`[^\r\n]+/m,
      'Start at `node_modules/aonida/dist/docs/index.md`. Read `installation.md` before first setup and `agent-experience.md` before using Management or MCP.',
    )
    assert.notEqual(stale, owned)
    const snapshot = async () => {
      const { mode, mtimeMs } = await stat(instructions)
      return { bytes: await readFile(instructions), mode: mode & 0o777, mtimeMs }
    }
    await writeFile(instructions, stale)
    await chmod(instructions, 0o640)
    await utimes(instructions, 1, 1)
    const before = await snapshot()
    await assert.rejects(check(), error => {
      assert.equal(error.code, 1)
      assert.match(error.stdout + error.stderr, /agents:update/)
      return true
    })
    assert.deepEqual(await snapshot(), before)
    const update = () => run(cli, ['agents:update'], { ...options, cwd: starter })
    await update()
    const repaired = await snapshot()
    assert.deepEqual(repaired.bytes, Buffer.from(owned))
    assert.equal(repaired.mode, before.mode)
    await update()
    await check()
    assert.deepEqual(await snapshot(), repaired)
    if (manager === 'bun') {
      const sentinel = 'synthetic-guidance-sentinel'
      const malformed = [
        owned + sentinel + '\r\n' + crlfBlock,
        owned.replace('<!-- END:aonida-agent-rules -->', sentinel),
      ]
      for (const contents of malformed) {
        await writeFile(instructions, contents)
        const invalid = await snapshot()
        for (const command of [check, update]) {
          await assert.rejects(command(), error => {
            assert.equal(error.code, 1)
            assert.match(error.stdout + error.stderr, /repair the BEGIN and END markers/)
            assert.ok(!(error.stdout + error.stderr).includes(sentinel))
            return true
          })
          assert.deepEqual(await snapshot(), invalid)
        }
      }
      await writeFile(instructions, ownerNotes)
      const unmarked = await snapshot()
      await assert.rejects(check(), { code: 1 })
      assert.deepEqual(await snapshot(), unmarked)
      await update()
      assert.deepEqual((await snapshot()).bytes, Buffer.from(ownerNotes + crlfBlock))
      await check()

      await writeFile(instructions, stale)
      await chmod(instructions, 0o440)
      const readOnly = await snapshot()
      await assert.rejects(update(), { code: 1 })
      assert.deepEqual(await snapshot(), readOnly)
      assert.ok(!(await readdir(starter)).some(name => name.startsWith('.aonida-rules-')))
      await chmod(instructions, 0o640)
      await writeFile(instructions, owned)
    }
    const help = await run(join(cwd, 'node_modules/.bin/aonida'), ['--help'], options)
    assert.match(help.stdout, /agents:update/)
    await run(
      'node',
      [
        '--input-type=module',
        '-e',
        `import {createClient} from '@aonida/sdk'; import * as root from 'aonida'
        import * as fields from 'aonida/fields'
        import assert from 'node:assert/strict'
        for (const key of ['defineConfig','defineModule','defineModel','defineField','defineJob','defineEvent','defineOperation','defineNotification','defineStep','defineWorkflow','checkbox'])
          assert.equal(key in root, false, key)
        const facades = { email: 'send', locale: 'get', media: 'upload', tags: 'find' }
        assert.deepEqual(Object.keys(fields).filter(key => key in root).sort(), Object.keys(facades))
        for (const [key, method] of Object.entries(facades)) {
          assert.equal(typeof root[key], 'object')
          assert.equal(typeof root[key][method], 'function')
          assert.equal(typeof fields[key], 'function')
          assert.notEqual(root[key], fields[key])
        }
        assert.equal('checkbox' in fields, false)
        assert.equal(fields.boolean().type, 'checkbox')
        assert.throws(() => root.Config({ authentication: { passwordBlocklistSha256: [] } }), /passwordBlocklistSha256/)
        assert.doesNotThrow(() => root.Config({ authentication: { blockedPasswordSha256: [] } }))
        assert.equal(typeof root.Model, 'function')
        assert.deepEqual(Object.keys(root.Model), [])
        const model = root.Model({ name: 'invoice', schema: { label: fields.text().trim().min(1) } })
        const add = model.extend({ schema: { code: fields.text().optional() } })
        const config = root.Config({ modules: [root.Module({ name: 'billing', models: [model] })], extensions: [add] })
        assert.equal(config.modules[0].models[0].fields.length, 1)
        assert.equal(config.extensions[0].fields[0].name, 'code')
        assert.equal(Object.isFrozen(add.fields), true)
        assert.throws(() => root.Config({ models: [model], extensions: [add, add] }), /code/)
        if(typeof root.createApp!=='function'||typeof createClient!=='function') process.exit(1)`,
      ],
      options,
    )
    await writeFile(
      join(cwd, 'consumer.mts'),
      `import {createClient} from '@aonida/sdk'
import {createApp} from 'aonida'
const app: typeof createApp = createApp
// @ts-expect-error a URL is mandatory
createClient({})
`,
    )
    const config = join(cwd, 'app.config.ts')
    await writeFile(config, "export { default } from './missing-source.js'")
    await assert.rejects(
      run('node', [nodeCli, 'config:validate', '--json'], options),
      error => {
        assert.equal(error.code, 1)
        const { diagnostic } = JSON.parse(error.stdout)
        assert.equal(diagnostic.code, 'IMPORT_FAILED')
        assert.match(diagnostic.remediation, /app\.config\.ts .*bun run aonida/)
        return true
      },
    )
    const source = await readFile(new URL('./fixtures/blog.ts.txt', import.meta.url), 'utf8')
    const invalid = source.replace("reference('author'", "reference('unknown'")
    assert.notEqual(invalid, source)
    await writeFile(config, invalid)
    await assert.rejects(
      run(cli, ['config:validate', '--json'], options),
      (error) =>
        error.code === 1 &&
        error.stderr === '' &&
        Boolean(JSON.parse(error.stdout).diagnostic.code),
    )
    const secret = 'offline-auth-secret-sentinel-' + 'x'.repeat(32)
    const orders = { name: 'orders', modules: { required: ['inventory'], optional: ['mail'] } }
    const peerFixture = modules => `export default ${JSON.stringify({
      authentication: { secret },
      database: { url: 'postgres://127.0.0.1:1/offline' },
      modules,
    })}\n`
    await writeFile(config, peerFixture([orders]))
    for (const command of ['config:validate', 'app:info']) {
      await assert.rejects(run(cli, [command, '--json'], options), error => {
        assert.equal(error.code, 1)
        assert.equal(error.stderr, '')
        assert.ok(!error.stdout.includes(secret))
        const { phase, diagnostic } = JSON.parse(error.stdout)
        assert.equal(phase, 'configuration')
        assert.equal(diagnostic.code, 'MISSING_DEPENDENCY')
        assert.deepEqual({ owner: diagnostic.owner, path: diagnostic.declarationPath, chain: diagnostic.dependencyChain }, {
          owner: 'orders', path: 'modules.required', chain: ['orders', 'inventory'],
        })
        return true
      })
    }
    await writeFile(config, peerFixture([orders, { name: 'inventory' }]))
    const checkPeer = (checks, code, path, status, peer) => assert.ok(checks.some(check =>
      check.code === code && check.owner === 'orders' && check.declarationPath === path &&
      check.status === status && check.evidence === 'declared' &&
      check.dependencyChain.join(',') === 'orders,' + peer), code)
    for (const command of ['config:validate', 'app:info']) {
      const { stdout, stderr } = await run(cli, [command, '--json'], options)
      assert.equal(stderr, '')
      assert.ok(!stdout.includes(secret))
      const { checks } = JSON.parse(stdout)
      checkPeer(checks, 'MODULE_DEPENDENCY_AVAILABLE', 'modules.required', 'healthy', 'inventory')
      checkPeer(checks, 'OPTIONAL_DEPENDENCY_ABSENT', 'modules.optional', 'disabled', 'mail')
      assert.ok(!checks.some(check => check.evidence === 'probed'))
    }
    await assert.rejects(run(cli, ['doctor', '--json'], options), error => {
      assert.equal(error.code, 1)
      assert.equal(error.stderr, '')
      assert.ok(!error.stdout.includes(secret))
      const { database, checks, diagnostic } = JSON.parse(error.stdout)
      assert.equal(database, 'unavailable')
      assert.ok(checks.some(check => check.capability === 'database' &&
        check.status === 'unavailable' && check.code === (diagnostic?.code ?? 'DATABASE_UNAVAILABLE')))
      assert.ok(checks.some(check => check.capability === 'schema' && check.status === 'unknown'))
      checkPeer(checks, 'OPTIONAL_DEPENDENCY_ABSENT', 'modules.optional', 'disabled', 'mail')
      return true
    })
    await writeFile(config, source)
    const appInfoStarted = process.hrtime.bigint()
    const result = await run(cli, ['app:info', '--json'], options)
    const info = JSON.parse(result.stdout)
    const smallFull = {
      value: info,
      bytes: Buffer.byteLength(result.stdout),
      elapsedMs: Number(process.hrtime.bigint() - appInfoStarted) / 1e6,
    }
    if (manager === 'bun') {
      const measureAppInfo = async (args) => {
        const started = process.hrtime.bigint()
        const output = await run(cli, args, { ...options, maxBuffer: 16 * 1024 * 1024 })
        return {
          value: JSON.parse(output.stdout),
          bytes: Buffer.byteLength(output.stdout),
          elapsedMs: Number(process.hrtime.bigint() - started) / 1e6,
        }
      }
      const smallCompact = await measureAppInfo(['app:info', '--only', 'modules', '--json'])
      const registration = (full, compact) => {
        assert.deepEqual(compact.value, {
          version: full.value.version,
          kind: 'module-registration',
          formatVersion: 1,
          modules: full.value.modules,
        })
        assert.ok(compact.bytes < 1024 * 1024)
        return { fullBytes: full.bytes, compactBytes: compact.bytes, fullMs: full.elapsedMs, compactMs: compact.elapsedMs }
      }
      const measurements = { small: registration(smallFull, smallCompact) }
      const scaled = `import { Config, Model, Module } from 'aonida'
import { text } from 'aonida/fields'
const unrelated = Array.from({ length: 1000 }, (_, i) => Model({
  name: 'record' + String.fromCharCode(97 + Math.floor(i / 676), 97 + Math.floor(i / 26) % 26, 97 + i % 26),
  schema: Object.fromEntries(Array.from({ length: 16 }, (_, field) => ['field' + field, text({ required: false })])),
}))
export default Config({ models: unrelated, modules: [Module({ name: 'blog' })] })
`
      await writeFile(config, scaled)
      const largeFull = await measureAppInfo(['app:info', '--json'])
      const largeCompact = await measureAppInfo(['app:info', '--only', 'modules', '--json'])
      assert.equal(largeFull.value.models.length, 1000)
      assert.deepEqual(largeCompact.value.modules, ['blog'])
      measurements.large = registration(largeFull, largeCompact)
      assert.equal(largeCompact.bytes, smallCompact.bytes)
      console.log(JSON.stringify({ kind: 'packed-app-info-registration-measurement', version, manager, measurements }))
      await writeFile(config, source)
    }
    assert.equal(info.version, version)
    assert.deepEqual(info.models, ['article', 'author', 'category'])
    assert.deepEqual(info.modules, ['blog'])
    assert.doesNotMatch(result.stdout, /private-blog-label|dormant|inactiveRecord/)
    const article = info.schema.find((model) => model.id === 'article')
    assert.equal(article.localization, 'field')
    assert.equal(article.fields.find((field) => field.name === 'title').localized, true)
    assert.deepEqual(
      article.fields.flatMap((field) => field.relationTo ?? []),
      ['author', 'category'],
    )
    assert.equal(info.providers.email, 'non-delivering')
    await run(cli, ['types:generate', 'content.generated.ts'], options)
    if (manager === 'bun') {
      const originalConfig = await readFile(config)
      try {
        await writeFile(config, "import { Config } from 'aonida'\nexport default Config({})\n")
        const applyReviewed = async args => {
          const preview = JSON.parse((await run(cli, [...args, '--json'], options)).stdout)
          assert.equal(preview.status, 'new', args.join(' '))
          assert.ok(preview.revision)
          await run(cli, [...args, '--apply', preview.revision, '--json'], options)
          const repeated = JSON.parse((await run(cli, [...args, '--json'], options)).stdout)
          assert.equal(repeated.status, 'unchanged', args.join(' '))
          return preview
        }
        await applyReviewed(['module:create', 'orders'])
        const operations = [
          ['operation:create', 'approveOrder', '--module', 'orders', '--permission', 'orders:approveOrder'],
          ['job:create', 'refreshIndex', '--module', 'orders'],
          ['workflow:create', 'fulfillOrder', '--module', 'orders', '--permission', 'orders:fulfillOrder'],
          ['field:create', 'barcodeLabel', '--module', 'orders'],
          ['email:create', 'orderConfirmation', '--module', 'orders'],
          ['test:create', 'orders'],
          ['page:create', 'inventory', '--module', 'orders'],
          ['widget:create', 'salesSummary', '--module', 'orders'],
          ['provider:create', 'email', 'mailbox'],
          ['provider:create', 'storage', 'media'],
        ]
        for (const command of operations) await applyReviewed(command)
        const generatedFiles = [
          'modules/orders/index.ts',
          'modules/orders/operations/approveOrder.ts',
          'modules/orders/operations/approveOrder.test.ts',
          'modules/orders/jobs/refreshIndex.ts',
          'modules/orders/workflows/fulfillOrder.ts',
          'modules/orders/fields/barcodeLabel.ts',
          'modules/orders/notifications/orderConfirmation.ts',
          'modules/orders/index.test.ts',
          'modules/orders/dashboard/index.tsx',
          'modules/orders/dashboard/pages/inventory.tsx',
          'modules/orders/dashboard/widgets/salesSummary.tsx',
          'providers/mailbox.ts',
          'providers/media.ts',
        ]
        for (const file of generatedFiles) assert.ok((await readFile(join(cwd, file), 'utf8')).length > 0, file)
        const updatedConfig = await readFile(config, 'utf8')
        assert.match(updatedConfig, /email: MailboxProvider/)
        assert.match(updatedConfig, /media: MediaProvider/)
        await run(cli, ['config:validate', '--json'], options)
        const operationTest = await run('bun', ['test', 'modules/orders/operations/approveOrder.test.ts'], options)
        assert.match(operationTest.stdout + operationTest.stderr, /1 pass/)
        const moduleTest = await run('bun', ['test', 'modules/orders/index.test.ts'], options)
        assert.match(moduleTest.stdout + moduleTest.stderr, /1 pass/)
        await run(resolve('node_modules/.bin/tsc'), [
          '--strict', '--noEmit', '--skipLibCheck', '--target', 'ES2022',
          '--moduleResolution', 'NodeNext', '--module', 'NodeNext', '--jsx', 'react-jsx', '--types', 'node',
          ...generatedFiles.filter(file => /\.(?:ts|tsx)$/.test(file)), 'app.config.ts',
        ], options)
        const generatedInfo = JSON.parse((await run(cli, ['app:info', '--json'], options)).stdout)
        assert.deepEqual(generatedInfo.modules, ['orders'])
      } finally {
        await writeFile(config, originalConfig)
      }
    }
    // Compile the installed testing and query examples. Never run a documentation snippet.
    const framework = await readFile(join(docs, 'model-engine.md'), 'utf8')
    const examples = [...framework.matchAll(/```ts\r?\n([^]*?)\r?\n```/g)]
    assert.equal(examples.length, 4)
    await writeFile(join(cwd, 'framework.mts'), examples.map(match => match[1]).join('\n'))
    const caching = await readFile(join(docs, 'caching.md'), 'utf8')
    const cacheExamples = [...caching.split('## Published Content cache')[0].matchAll(/```ts\r?\n([^]*?)\r?\n```/g)]
    assert.equal(cacheExamples.length, 9)
    await writeFile(join(cwd, 'cache.mts'), cacheExamples.map(match => match[1]).join('\n'))
    const testing = await readFile(join(docs, 'testing.md'), 'utf8')
    const example = testing.match(/```ts\r?\n([^]*?)\r?\n```/)?.[1]
    assert.ok(example)
    assert.ok(
      example.includes("migrations: fileURLToPath(new URL('./migrations', import.meta.url))"),
    )
    await writeFile(join(cwd, 'testing.mts'), example)
    const modules = await readFile(join(docs, 'models-modules-providers.md'), 'utf8')
    const configuration = modules.split('## Application configuration')[1]?.match(/```ts\r?\n([^]*?)\r?\n```/)?.[1]
    assert.ok(configuration)
    await writeFile(join(cwd, 'configuration.mts'), configuration)
    const moduleExample = modules
      .split('## Application modules')[1]
      ?.match(/```ts\r?\n([^]*?)\r?\n```/)?.[1]
    assert.ok(moduleExample)
    await writeFile(join(cwd, 'module-example.mts'), moduleExample)
    await writeFile(
      join(cwd, 'module-contracts.mts'),
      await readFile('packages/aonida/consumer-test/modules.type-test.ts'),
    )
    await writeFile(
      join(cwd, 'testing-contracts.mts'),
      await readFile('packages/aonida/consumer-test/testing.type-test.ts'),
    )
    const guide = await readFile(join(docs, 'interfaces.md'), 'utf8')
    const query = guide.match(/```ts\r?\n(import \{ createClient \}[^]*?)\r?\n```/)?.[1]
    assert.ok(query)
    await writeFile(
      join(cwd, 'query.mts'),
      query +
        "\n// @ts-expect-error notes are not public\nawait client.find({ model: 'article', select: { notes: true } })\n",
    )
    await run(
      'bun',
      [
        '-e',
        `import {mailbox} from './app.config.ts'
      if ((await mailbox.send({subject:' ',to:'user@example.invalid'})).accepted ||
          !(await mailbox.send({subject:'Hello',to:'user@example.invalid'})).accepted) process.exit(1)`,
      ],
      options,
    )
    // Supply actual generator output without starting a Dashboard build per installer.
    const host = join(cwd, 'facade-host')
    await mkdir(host)
    await writeFile(join(host, 'package.json'), JSON.stringify({
      type: 'module', imports: {
        '#aonida/facades': './.aonida/facades.js',
        '#aonida/dashboard/facades': './.aonida/dashboard-facades.js',
      },
    }))
    await writeFile(join(host, 'app.config.ts'),
      await readFile(new URL('./fixtures/facades.ts.txt', import.meta.url)))
    const { generateFacades } = await import(
      '../../packages/aonida/dist/packages/aonida/src/application/generate-facades.js'
    )
    await generateFacades(host, ['loans', 'feature'].map(name => ({ name, api: () => ({}) })))
    const configModule = await import(pathToFileURL(join(host, 'app.config.ts')).href)
    await generateFacades(host, configModule.default.modules, [], true, configModule)
    for (const mode of ['NodeNext', 'Bundler']) {
      const declarations = join(cwd, 'declarations', mode)
      await run(
        resolve('node_modules/.bin/tsc'),
        [
          '--strict',
          '--declaration',
          '--emitDeclarationOnly',
          '--rootDir', '.',
          '--declarationDir',
          declarations,
          '--skipLibCheck', 'false',
          '--types', 'node',
          '--target',
          'ES2022',
          '--moduleResolution',
          mode,
          '--module',
          mode === 'Bundler' ? 'ESNext' : mode,
          '--jsx', 'react-jsx',
          ...catalogueFiles,
          'consumer.mts',
          'app.config.ts',
          'query.mts',
          'testing.mts',
          'testing-contracts.mts',
          'cache.mts',
          'framework.mts',
          'starter/app.config.ts',
          'frontend/consumer.mts',
          'configuration.mts',
          'module-example.mts',
          'module-contracts.mts',
          'facade-host/app.config.ts',
        ],
        options,
      )
      for (const file of ['app.config.d.ts', 'module-example.d.mts']) {
        const output = await readFile(join(declarations, file), 'utf8')
        assert.match(output, /export declare const (blog|inventory)\b/)
        assert.doesNotMatch(output, /publicContract|awilix|aonida\/internal/i)
      }
    }
    console.log(manager, 'verified', origin)
    // Release the completed installation and its private cache before the next manager.
    await rm(home, { recursive: true, force: true })
  }
  if (release) {
    for (const manager of ['bun', 'npm', 'pnpm', 'yarn']) {
      if (results.get(manager)) continue
      console.error(manager, results.has(manager) ? 'release audit blocked' : 'release audit missing')
      process.exitCode = 1
    }
  }
} finally {
  registry.close()
  registry.closeAllConnections()
  await rm(root, { force: true, recursive: true })
}
