import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, symlinkSync, mkdtempSync, readFileSync, renameSync, statSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { withDatabase } from '../../tooling/testing/postgres/support.js'

test('dev keeps a ready worker serving through invalid edits and replaces it after repair', async () => {
  await withDatabase(async (databaseUrl, sql) => {
    const cwd = mkdtempSync(join(tmpdir(), 'aonida-dev-preserve-'))
    const config = join(cwd, 'app.config.ts')
    const status = join(cwd, '.aonida', 'development.json')
    const portServer = createServer()
    let port = 0
    await new Promise<void>((resolve, reject) => {
      portServer.once('error', reject)
      portServer.listen(0, '127.0.0.1', () => {
        port = (portServer.address() as import('node:net').AddressInfo).port
        portServer.close(error => error ? reject(error) : resolve())
      })
    })
    const waitForStatus = async (matches: (value: Record<string, unknown>) => boolean) => {
      const deadline = Date.now() + 30000
      while (Date.now() < deadline) {
        try {
          const value = JSON.parse(readFileSync(status, 'utf8')) as Record<string, unknown>
          if (matches(value)) return value
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      throw new Error('Development status did not reach the expected revision.')
    }
    let child: ReturnType<typeof spawn> | undefined
    let exited: Promise<unknown> | undefined
    const origin = `http://127.0.0.1:${port}`
    const setupToken = randomBytes(32).toString('base64url')
    const startDevelopment = () => {
      const supervisor = spawn('bun', [join(import.meta.dirname, '../../packages/aonida/src/cli.ts'), 'dev'], {
        cwd,
        env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port), AONIDA_SETUP_TOKEN: setupToken },
        stdio: 'ignore',
      })
      child = supervisor
      exited = new Promise(resolve => supervisor.once('exit', resolve))
    }
    try {
      mkdirSync(join(cwd, 'node_modules'))
      symlinkSync(join(import.meta.dirname, '../../packages/aonida'), join(cwd, 'node_modules/aonida'), 'dir')
      symlinkSync(join(import.meta.dirname, '../../node_modules/zod'), join(cwd, 'node_modules/zod'), 'dir')
      const owner = join(cwd, 'modules/orders')
      const dashboard = join(owner, 'dashboard/i18n')
      const email = join(owner, 'notifications/emails/i18n')
      for (const directory of [dashboard, email]) {
        mkdirSync(directory, { recursive: true })
        writeFileSync(join(directory, 'en.ts'), "export default { save: 'Save' }")
      }
      const ordersSource = (mode: string) => [
        "import { Module, Operation } from 'aonida'",
        "import { z } from 'zod'",
        'export default Module({',
        "  name: 'orders',",
        '  api: () => ({ list: () => [] }),',
        '  operations: [Operation.query({',
        "    name: 'orders.snapshot', management: true, access: { permission: 'documents:read' },",
        '    input: z.strictObject({}), output: z.object({ mode: z.string() }),',
        `    run: () => ({ mode: ${JSON.stringify(mode)} }),`,
        '  })],',
        '})()',
      ].join('\n')
      const ordersEntry = join(owner, 'index.ts')
      writeFileSync(ordersEntry, ordersSource('original'))
      const valid = "import { Config } from 'aonida'\nimport Orders from './modules/orders/index.ts'\nexport default Config({ modules: [Orders] })"
      writeFileSync(config, valid)
      const migration = spawnSync('bun', [join(import.meta.dirname, '../../packages/aonida/src/cli.ts'), 'migrate', '--json'], {
        cwd, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'ignore',
      })
      expect(migration.status).toBe(0)
      startDevelopment()
      const ready = await waitForStatus(value => value.revision === 1 && value.phase === 'ready')
      expect(ready).toMatchObject({ activeRevision: 1, workerPid: expect.any(Number) })
      const activeArtifacts = () => ['features.json', 'i18n-dashboard.ts', 'i18n-server.ts'].map(name => {
        const path = join(cwd, '.aonida', name)
        return { name, contents: readFileSync(path, 'utf8'), inode: statSync(path).ino }
      })
      const connections = () => sql`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid() ORDER BY pid`
      const originalPool = await connections()
      expect(originalPool.length).toBeGreaterThan(0)
      const replacementPool = async (previous: typeof originalPool) => {
        const retired = new Set(previous.map(row => row.pid))
        // Ready can precede the last socket closing on the retired worker.
        let current = previous
        await expect.poll(async () => {
          current = await connections()
          return current.length > 0 && current.every(row => !retired.has(row.pid))
        }, { timeout: 5000 }).toBe(true)
        return current
      }
      const catalog = join(cwd, '.aonida/i18n-dashboard.ts')
      const manifest = join(cwd, '.aonida/features.json')
      const waitForCatalog = async (check: () => boolean) => {
        const deadline = Date.now() + 15000
        while (Date.now() < deadline) {
          if (check()) return
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        throw new Error('Dashboard resources did not refresh.')
      }
      writeFileSync(join(dashboard, 'en.ts'), "export default { save: 'Store' }")
      await waitForCatalog(() => readFileSync(catalog, 'utf8').includes('Store'))
      // Editors can move the original aside before renaming a temporary file into place.
      const english = join(dashboard, 'en.ts')
      const temporary = english + '.tmp'
      const backup = english + '.bak'
      writeFileSync(temporary, "export default { save: 'Save changes' }")
      renameSync(english, backup)
      renameSync(temporary, english)
      rmSync(backup)
      await waitForCatalog(() => readFileSync(catalog, 'utf8').includes('Save changes'))
      expect(readFileSync(manifest, 'utf8')).toContain('dashboard/i18n/en.ts')
      expect(await connections()).toEqual(originalPool)
      expect(JSON.parse(readFileSync(status, 'utf8'))).toMatchObject({
        workerPid: ready.workerPid, activeRevision: 1, revision: 1,
      })
      const polish = join(dashboard, 'pl.ts')
      writeFileSync(polish, "export default { save: 'Zapisz' }")
      await waitForCatalog(() => readFileSync(manifest, 'utf8').includes('dashboard/i18n/pl.ts'))
      rmSync(polish)
      await waitForCatalog(() => !readFileSync(manifest, 'utf8').includes('dashboard/i18n/pl.ts'))
      expect(await connections()).toEqual(originalPool)
      expect(JSON.parse(readFileSync(status, 'utf8'))).toMatchObject({ workerPid: ready.workerPid, revision: 1 })
      const before = activeArtifacts()
      const previousWorkerPid = ready.workerPid as number
      expect((await fetch('http://127.0.0.1:' + port + '/health/live')).status).toBe(200)

      writeFileSync(config, 'export default {\n')
      const invalid = await waitForStatus(value => Number(value.revision) > 1 && value.code === 'SOURCE_SYNTAX_ERROR')
      expect(invalid).toMatchObject({ phase: 'configuration', activeRevision: 1, workerPid: previousWorkerPid })
      process.kill(previousWorkerPid, 0)
      expect((await fetch('http://127.0.0.1:' + port + '/health/live')).status).toBe(200)

      writeFileSync(config, 'export default { broken: [\n')
      const failedAgain = await waitForStatus(value => Number(value.revision) > Number(invalid.revision) && value.code === 'SOURCE_SYNTAX_ERROR')
      expect(failedAgain).toMatchObject({ activeRevision: 1, workerPid: previousWorkerPid })
      writeFileSync(config, "export default { dashboard: { entry: 'app.config.ts' }, modules: [{ name: 'orders', modules: { required: ['inventory'] } }] }\n")
      const missing = await waitForStatus(value => Number(value.revision) > Number(failedAgain.revision) && value.code === 'MISSING_DEPENDENCY')
      expect(activeArtifacts()).toEqual(before)
      expect(missing).toMatchObject({ activeRevision: 1, workerPid: previousWorkerPid, dependencyChain: ['orders', 'inventory'] })
      expect((await fetch('http://127.0.0.1:' + port + '/health/live')).status).toBe(200)

      const preflightStarted = join(cwd, 'slow-preflight-started')
      const preflightRelease = join(cwd, 'slow-preflight-release')
      writeFileSync(config, [
        "import { existsSync, writeFileSync } from 'node:fs'",
        `writeFileSync(${JSON.stringify(preflightStarted)}, 'started')`,
        `while (!existsSync(${JSON.stringify(preflightRelease)})) await new Promise(resolve => setTimeout(resolve, 10))`,
        "export default { modules: [{ name: 'orders', modules: { required: ['inventory'] } }] }",
      ].join('\n'))
      const preflightDeadline = Date.now() + 15000
      while (Date.now() < preflightDeadline) {
        try { readFileSync(preflightStarted, 'utf8'); break }
        catch { await new Promise(resolve => setTimeout(resolve, 10)) }
      }
      expect(() => readFileSync(preflightStarted, 'utf8')).not.toThrow()
      writeFileSync(config, valid)
      const afterSlowPreflight = await waitForStatus(value => Number(value.revision) > Number(missing.revision) && value.phase === 'ready')
      expect(afterSlowPreflight).toMatchObject({ activeRevision: afterSlowPreflight.revision, workerPid: expect.any(Number) })
      expect(afterSlowPreflight.workerPid).not.toBe(previousWorkerPid)
      const repairedPool = await replacementPool(originalPool)
      writeFileSync(preflightRelease, 'release')
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(JSON.parse(readFileSync(status, 'utf8'))).toMatchObject({
        phase: 'ready', revision: afterSlowPreflight.revision,
        activeRevision: afterSlowPreflight.revision, workerPid: afterSlowPreflight.workerPid,
      })

      const historyBeforeModelEdit = await sql`SELECT name FROM public.mikro_orm_migrations ORDER BY id`
      const modelConfig = [
        "import { Config, Model } from 'aonida'",
        "import { text } from 'aonida/fields'",
        "import Orders from './modules/orders/index.ts'",
        "const Probe = Model({ name: 'reloadProbe', schema: { title: text({ required: true }) } })",
        'export default Config({ models: [Probe], modules: [Orders] })',
      ].join('\n')
      writeFileSync(config, modelConfig)
      const migrationRequired = await waitForStatus(value => Number(value.revision) > Number(afterSlowPreflight.revision) && value.code === 'DATABASE_MIGRATION_ERROR')
      expect(migrationRequired).toMatchObject({
        phase: 'configuration', activeRevision: afterSlowPreflight.revision, workerPid: afterSlowPreflight.workerPid,
      })
      expect(await sql`SELECT to_regclass('public.reload_probe') AS table`).toEqual([{ table: null }])
      expect(await sql`SELECT name FROM public.mikro_orm_migrations ORDER BY id`).toEqual(historyBeforeModelEdit)

      writeFileSync(config, modelConfig.replace("name: 'reloadProbe'", "name: 'ownedProbe', migrations: 'owners/probe'"))
      const ownedEdit = await waitForStatus(value => Number(value.revision) > Number(migrationRequired.revision) &&
        value.code === 'DATABASE_MIGRATION_ERROR')
      expect(ownedEdit).toMatchObject({ activeRevision: afterSlowPreflight.revision, workerPid: afterSlowPreflight.workerPid })
      expect(await sql`SELECT relname FROM pg_class WHERE relname = 'owned_probe'`).toHaveLength(0)
      expect(await sql`SELECT name FROM public.mikro_orm_migrations ORDER BY id`).toEqual(historyBeforeModelEdit)

      writeFileSync(config, valid)
      const recovered = await waitForStatus(value => Number(value.revision) > Number(ownedEdit.revision) && value.phase === 'ready')
      expect(recovered).toMatchObject({ activeRevision: recovered.revision, workerPid: expect.any(Number) })
      expect(recovered.workerPid).not.toBe(previousWorkerPid)
      expect(() => process.kill(previousWorkerPid, 0)).toThrow()
      const recoveredPool = await replacementPool(repairedPool)
      writeFileSync(join(email, 'en.ts'), "export default { save: 'Confirm' }")
      const serverEdit = await waitForStatus(value => Number(value.revision) > Number(recovered.revision) && value.phase === 'ready')
      expect(serverEdit.workerPid).not.toBe(recovered.workerPid)
      const serverPool = await replacementPool(recoveredPool)
      const ownerArtifacts = () => ['facades.js', 'facades.d.ts', 'features.json', 'i18n-dashboard.ts', 'i18n-server.ts']
        .filter(name => readFileSync(join(cwd, '.aonida', name), 'utf8').includes('orders'))
      expect(ownerArtifacts()).toHaveLength(5)
      writeFileSync(config, "import { Config } from 'aonida'\nexport default Config({ modules: [] })")
      const removed = await waitForStatus(value => Number(value.revision) > Number(serverEdit.revision) && value.phase === 'ready')
      expect(removed.activeRevision).toBe(removed.revision)
      await replacementPool(serverPool)
      expect(ownerArtifacts()).toEqual([])
      expect(() => process.kill(serverEdit.workerPid as number, 0)).toThrow()
      writeFileSync(config, 'export default { incomplete: [\n')
      const lastFailure = await waitForStatus(value => Number(value.revision) > Number(removed.revision) && value.code === 'SOURCE_SYNTAX_ERROR')
      expect(lastFailure).toMatchObject({ activeRevision: removed.revision, workerPid: removed.workerPid })
      expect((await fetch('http://127.0.0.1:' + port + '/health/live')).status).toBe(200)
      writeFileSync(ordersEntry, ordersSource('repaired'))
      writeFileSync(config, valid)
      const repaired = await waitForStatus(value => Number(value.activeRevision) > Number(lastFailure.revision) && value.phase === 'ready')
      expect(repaired.workerPid).not.toBe(removed.workerPid)
      const outputs = () => ['features.json', 'facades.js', 'facades.d.ts', 'i18n-dashboard.ts', 'i18n-server.ts']
        .map(name => readFileSync(join(cwd, '.aonida', name), 'utf8'))
      const probes = () => Promise.all(['live', 'ready'].map(async name => {
        const response = await fetch(`http://127.0.0.1:${port}/health/${name}`)
        return { status: response.status, body: await response.json() as { status: string } }
      }))
      const credentials = { email: 'reload@example.test', password: crypto.randomUUID() }
      const post = (path: string, body: object, headers?: Record<string, string>) => fetch(origin + path, {
        method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
      })
      const setup = await post('/api/admin/setup', {
        projectName: 'Development reload', locale: { code: 'en' }, administrator: { name: 'Reload owner', ...credentials },
      }, { authorization: `Bearer ${setupToken}` })
      expect(setup.status).toBe(200)
      const ordersResponse = async () => {
        const session = await post('/api/auth/sign-in/email', credentials)
        expect(session.status).toBe(200)
        const cookie = session.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
        const response = await post('/api/admin/management/v1/operations/orders.snapshot', { contractVersion: 1, input: {} }, { cookie })
        expect(response.status).toBe(200)
        return response.json()
      }
      const repairedOrders = await ordersResponse()
      expect(repairedOrders).toEqual({ contractVersion: 1, result: { mode: 'repaired' } })
      const repairedOutputs = outputs()
      const repairedProbes = await probes()
      expect(repairedProbes.map(probe => probe.status)).toEqual([200, 200])
      const repairedConnectionCount = (await connections()).length

      child?.kill('SIGTERM')
      await exited
      await expect.poll(connections, { timeout: 5000 }).toEqual([])
      rmSync(join(cwd, '.aonida'), { force: true, recursive: true })
      startDevelopment()
      await waitForStatus(value => value.revision === 1 && value.phase === 'ready')
      expect(await ordersResponse()).toEqual(repairedOrders)
      expect(outputs()).toEqual(repairedOutputs)
      expect(await probes()).toEqual(repairedProbes)
      expect(await connections()).toHaveLength(repairedConnectionCount)
      child?.kill('SIGTERM')
      await exited
      await expect.poll(connections, { timeout: 5000 }).toEqual([])
    } finally {
      if (child && child.exitCode === null) child.kill('SIGTERM')
      await exited
      rmSync(cwd, { force: true, recursive: true })
    }
  })
}, 90000)
