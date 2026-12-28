import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { withDatabase } from '../../tooling/testing/postgres/support.js'

test('dev keeps a ready worker serving through invalid edits and replaces it after repair', async () => {
  await withDatabase(async databaseUrl => {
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
    try {
      writeFileSync(config, 'export default {}\n')
      const migration = spawnSync('bun', [join(import.meta.dirname, '../../packages/aonida/src/cli.ts'), 'migrate', '--json'], {
        cwd, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'ignore',
      })
      expect(migration.status).toBe(0)
      child = spawn('bun', [join(import.meta.dirname, '../../packages/aonida/src/cli.ts'), 'dev'], {
        cwd,
        env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port) },
        stdio: 'ignore',
      })
      exited = new Promise((resolve) => child!.once('exit', resolve))
      const ready = await waitForStatus(value => value.revision === 1 && value.phase === 'ready')
      expect(ready).toMatchObject({ activeRevision: 1, workerPid: expect.any(Number) })
      const activeArtifacts = () => ['features.json', 'i18n-dashboard.ts', 'i18n-server.ts'].map(name => {
        const path = join(cwd, '.aonida', name)
        return { name, contents: readFileSync(path, 'utf8'), inode: statSync(path).ino }
      })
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
      writeFileSync(config, 'export default {}\n')
      const recovered = await waitForStatus(value => Number(value.revision) > Number(missing.revision) && value.phase === 'ready')
      expect(recovered).toMatchObject({ activeRevision: recovered.revision, workerPid: expect.any(Number) })
      expect(recovered.workerPid).not.toBe(previousWorkerPid)
      expect(() => process.kill(previousWorkerPid, 0)).toThrow()
      writeFileSync(config, 'export default { incomplete: [\n')
      const afterRepair = await waitForStatus(value => Number(value.revision) > Number(recovered.revision) && value.code === 'SOURCE_SYNTAX_ERROR')
      expect(afterRepair).toMatchObject({ activeRevision: recovered.revision, workerPid: recovered.workerPid })
      expect((await fetch('http://127.0.0.1:' + port + '/health/live')).status).toBe(200)
    } finally {
      if (child && child.exitCode === null) child.kill('SIGTERM')
      await exited
      rmSync(cwd, { force: true, recursive: true })
    }
  })
}, 90000)
