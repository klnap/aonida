import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vite-plus/test'
import { createAdminAPI } from '../../packages/aonida/src/api/admin-api.js'
import { compileAppSchema, createAppServices } from '../../packages/aonida/src/application/app-services.js'
import { compilePostgresSchema, postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { Model, reference, text } from '../../packages/aonida/src/models/declarations.js'
import { diffSchema, migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { backfillPostgresSearch, preparePostgresSearch } from '../../packages/aonida/src/database/postgres/search-provisioning.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'
import { actorOperationContext } from '../../packages/modules/auth/operation-context.js'

const adminUrl = process.env.AONIDA_TEST_POSTGRES_ADMIN_URL
const declaration = join(import.meta.dirname, '../../packages/aonida/src/models/declarations.ts')
const cli = join(import.meta.dirname, '../../packages/aonida/src/cli.ts')

test.skipIf(!adminUrl)('Doctor and protected diagnostics agree on reference and PostgreSQL search readiness', async () => {
  await withDatabase(async (url, sql) => {
    expect(new URL(url).pathname).toMatch(/^\/aonida_test_[a-f0-9]{32}$/)
    await migrate({ url, folder: playgroundMigrations })

    const root = await mkdtemp(join(tmpdir(), 'aonida-diagnostic-readiness-'))
    const models = searchable => [
      Model({ name: 'creators', localization: 'none', schema: { name: text() } }),
      Model({
        name: 'exhibits',
        localization: 'none',
        schema: { title: text(), creator: reference('creators') },
        ...(searchable ? { search: { fields: ['title'] } } : {}),
      }),
    ]
    const configSource = searchable => `
      import { Model, reference, text } from ${JSON.stringify(declaration)}
      export default {
        database: { url: ${JSON.stringify(url)}, migrations: ${JSON.stringify(playgroundMigrations)} },
        models: [
          Model({ name: 'creators', localization: 'none', schema: { name: text() } }),
          Model({ name: 'exhibits', localization: 'none', schema: {
            title: text(), creator: reference('creators'),
          }, ${searchable ? "search: { fields: ['title'] }," : ''} }),
        ],
      }
    `
    const invokeDoctor = async (searchable, json = true) => {
      await writeFile(join(root, 'app.config.ts'), configSource(searchable))
      const result = spawnSync('bun', [cli, 'doctor', ...(json ? ['--json'] : [])], {
        cwd: root,
        encoding: 'utf8',
        env: process.env,
        timeout: 30_000,
      })
      expect(result.error).toBeUndefined()
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain(url)
      return json ? { status: result.status, report: JSON.parse(result.stdout) } : { status: result.status, output: result.stdout }
    }
    const inspectManagement = async (searchable, verifyRestricted = false) => {
      const runtime = await createAppServices({
        models: models(searchable),
        database: postgres({ url, maxConnections: 2 }),
      })
      const actor = {
        type: 'user',
        id: 'user:diagnostic-owner',
        name: 'Diagnostic Owner',
        email: 'diagnostic-owner@example.test',
        superAdmin: true,
        permissions: [],
      }
      const reader = { ...actor, id: 'user:diagnostic-reader', superAdmin: false, permissions: ['documents:read'] }
      let caller = actor
      const signedIn = () => ({ status: 'ok', actor: caller, setCookies: [] })
      const authentication = {
        actor: async () => caller.superAdmin ? signedIn() : { status: 'forbidden' },
        roleActor: async () => signedIn(),
        humanActor: async () => signedIn(),
        sessionIdentity: async () => ({ status: 'forbidden' }),
        status: async () => ({ schema: 'available', superAdmin: 'provisioned' }),
      }
      const api = createAdminAPI(runtime, {
        authentication,
        runRequest: (requestActor, source, work) => runtime.execution.run({
          actor: requestActor,
          context: actorOperationContext(requestActor, source),
        }, () => work(requestActor)),
      })
      try {
        const get = path => api.request('http://localhost' + path, { headers: { host: 'localhost' } })
        const response = await get('/api/admin/management/v1/diagnostics')
        const body = await response.text()
        expect(response.status, body).toBe(200)
        if (verifyRestricted) {
          caller = reader
          const protectedResponse = await get('/api/admin/management/v1/diagnostics')
          expect(protectedResponse.status).toBe(403)
          const denied = await protectedResponse.json()
          expect(Object.keys(denied)).toEqual(['error'])
          expect(denied.error.code).toBe('FORBIDDEN')

          const bootstrap = await get('/api/admin/bootstrap')
          expect(bootstrap.status).toBe(200)
          const dashboard = await bootstrap.json()
          expect(dashboard).toMatchObject({ administrator: false, authentication: { status: 'authenticated' } })
          expect(dashboard).not.toHaveProperty('components')
          expect(dashboard).not.toHaveProperty('jobs')
          expect(dashboard).not.toHaveProperty('jobStorage')
          expect(dashboard).not.toHaveProperty('uploadTransport')
        }
        return JSON.parse(body).components
      } finally {
        await runtime.close()
      }
    }
    const sameCapabilities = (doctor, management) => {
      const expected = ['references', 'search']
      return expected.map(capability => {
        const fromDoctor = doctor.report.checks.find(item => item.capability === capability)
        const fromManagement = management.checks.find(item => item.capability === capability)
        expect(fromDoctor).toBeDefined()
        expect(fromManagement).toBeDefined()
        expect(fromDoctor.status).toBe(fromManagement.status)
        expect(fromDoctor.code).toBe(fromManagement.code)
        expect(fromDoctor.remediation).toBe(fromManagement.remediation)
        return fromDoctor
      })
    }

    try {
      const schema = compilePostgresSchema(compileAppSchema({ models: models(true) }))
      const statements = await diffSchema({ url, schema })
      await sql.begin(async tx => {
        for (const statement of statements) await tx.unsafe(statement)
      })

      const unused = await invokeDoctor(false)
      const unusedManagement = await inspectManagement(false)
      expect(unused.status).toBe(1)
      expect(sameCapabilities(unused, unusedManagement)).toMatchObject([
        { capability: 'references', status: 'degraded', remediation: expect.stringContaining('references:reindex exhibits') },
        { capability: 'search', status: 'disabled' },
      ])

      const incomplete = await invokeDoctor(true)
      const incompleteManagement = await inspectManagement(true, true)
      expect(incomplete.status).toBe(1)
      expect(sameCapabilities(incomplete, incompleteManagement)).toMatchObject([
        { capability: 'references', status: 'degraded' },
        { capability: 'search', status: 'degraded', remediation: expect.stringContaining('search:status --json') },
      ])
      const degraded = incomplete.report.checks.filter(check => ['references', 'search'].includes(check.capability))
      const text = await invokeDoctor(true, false)
      expect(text.status).toBe(incomplete.status)
      const rendered = text.output.replace(/[│\s]+/gu, ' ')
      for (const check of degraded) {
        expect(check).toMatchObject({ status: 'degraded', severity: 'warning', evidence: 'probed' })
        expect(rendered).toContain(check.code)
        expect(rendered).toContain(check.remediation)
      }

      const runtime = await createAppServices({
        models: models(true),
        database: postgres({ url, maxConnections: 2 }),
      })
      try {
        await runtime.api.reindexReferences({
          model: 'exhibits',
          context: { actor: { type: 'system', id: 'diagnostic-readiness-test' } },
        })
        await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
        await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
        const searchSchema = { models: runtime.schema.models }
        await preparePostgresSearch({ url, schema: searchSchema })
        for (let count = 0; count < 10; count++) {
          if ((await backfillPostgresSearch({ url, schema: searchSchema }, 20)).ready) break
          if (count === 9) throw new Error('Search fixture did not finish its full backfill.')
        }
      } finally {
        await runtime.close()
      }

      const ready = await invokeDoctor(true)
      const readyManagement = await inspectManagement(true)
      expect(ready.status).toBe(0)
      expect(sameCapabilities(ready, readyManagement)).toMatchObject([
        { capability: 'references', status: 'healthy' },
        { capability: 'search', status: 'healthy' },
      ])

      const scopedRuntime = await createAppServices({
        models: models(true),
        database: postgres({ url, maxConnections: 2 }),
      })
      try {
        const searchSchema = { models: scopedRuntime.schema.models }
        await preparePostgresSearch({ url, schema: searchSchema }, { rebuild: true, model: 'exhibits' })
        const interrupted = await invokeDoctor(true)
        const interruptedManagement = await inspectManagement(true)
        expect(interrupted.status).toBe(1)
        expect(sameCapabilities(interrupted, interruptedManagement)).toMatchObject([
          { capability: 'references', status: 'healthy' },
          {
            capability: 'search',
            status: 'degraded',
            message: expect.stringContaining('Pending sources: 1'),
            remediation: expect.stringContaining('search:status --json'),
          },
        ])
        expect(interrupted.report.checks.find(item => item.capability === 'search').message)
          .toContain('Model: exhibits.')

        for (let count = 0; count < 10; count++) {
          if ((await backfillPostgresSearch({ url, schema: searchSchema }, 20)).ready) break
          if (count === 9) throw new Error('Search fixture did not resume its scoped backfill.')
        }
      } finally {
        await scopedRuntime.close()
      }

      const resumed = await invokeDoctor(true)
      const resumedManagement = await inspectManagement(true)
      expect(resumed.status).toBe(0)
      expect(sameCapabilities(resumed, resumedManagement)).toMatchObject([
        { capability: 'references', status: 'healthy' },
        { capability: 'search', status: 'healthy' },
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
}, 120_000)
