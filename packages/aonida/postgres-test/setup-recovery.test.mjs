import { randomBytes } from 'node:crypto'
import { expect, test } from 'vite-plus/test'
import { createAppHost } from '../src/application/instance.js'
import { createAdminAPI } from '../src/api/admin-api.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { aonidaRepositoryRoot, withDatabase } from '../../../tooling/testing/postgres/support.js'

const folder = aonidaRepositoryRoot + '/packages/create-aonida/starter/migrations'
const origin = 'http://127.0.0.1:4178'
const authority = () => randomBytes(32).toString('base64url')
function setup(name, exercise) {
  test(
    name,
    () =>
      withDatabase(async (url, sql) => {
        await migrate({ url, folder })
        const host = await createAppHost(
          {
            models: [],
            database: { url, migrations: folder },
            authentication: { baseURL: origin, secret: crypto.randomUUID() },
          },
          { root: aonidaRepositoryRoot, production: false },
        )
        try {
          const token = authority()
          const makeAPI = (production) => {
            const previous = process.env.AONIDA_SETUP_TOKEN
            process.env.AONIDA_SETUP_TOKEN = token
            try {
              return createAdminAPI(host.services, {
                origin,
                production,
                authentication: host.authentication,
                runRequest: host.runRequest,
                allowLocalMutations: false,
              })
            } finally {
              if (previous === undefined) delete process.env.AONIDA_SETUP_TOKEN
              else process.env.AONIDA_SETUP_TOKEN = previous
            }
          }
          const api = makeAPI(false)
          const administrator = {
            email: 'first@example.test',
            name: 'First',
            password: crypto.randomUUID() + 'A9!',
          }
          const body = { projectName: 'Editorial', locale: { code: 'en' }, administrator }
          const post = (path, input, headers = {}, target = api) =>
            target.request(
              new Request(origin + '/api/admin/setup' + path, {
                method: 'POST',
                headers: {
                  host: new URL(origin).host,
                  origin,
                  'content-type': 'application/json',
                  authorization: 'Bearer ' + token,
                  ...headers,
                },
                body: JSON.stringify(input),
              }),
            )
          const owners = () =>
            sql`SELECT u.email FROM auth."user" u JOIN auth.cms_administrators a ON u.id=a.user_id`
          const project = () => host.services.project.get()
          await exercise({ body, administrator, post, owners, project, sql, makeAPI })
        } finally {
          await host.close()
        }
      }),
    30000,
  )
}

setup(
  'setup rejects missing authority and foreign origins, and production does not register either route',
  async ({ body, administrator, post, owners, project, makeAPI }) => {
    const before = await project()
    expect(before.initialized).toBe(false)
    const production = makeAPI(true)
    for (const [path, input] of [
      ['', body],
      ['/administrator', { administrator }],
    ]) {
      for (const headers of [
        { authorization: '' },
        { authorization: 'Bearer ' + authority() },
        { origin: 'https://other.example.test' },
        { 'sec-fetch-site': 'cross-site' },
      ]) {
        expect((await post(path, input, headers)).status).toBe(403)
      }
      expect((await post(path, input, {}, production)).status).toBe(404)
    }
    expect(await owners()).toEqual([])
    expect(await project()).toEqual(before)
  },
)

setup(
  'administrator-only setup cannot initialize a project and completed setup cannot replace the first owner',
  async ({ body, administrator, post, owners, project }) => {
    const early = await post('/administrator', { administrator })
    expect(early.status).toBe(409)
    expect((await early.json()).error.code).toBe('PROJECT_NOT_INITIALIZED')
    const response = await post('', body)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const initialized = await project()
    expect(initialized.initialized).toBe(true)
    const other = { ...administrator, email: 'second@example.test' }
    for (const [path, input, code] of [
      ['', { ...body, administrator: other }, 'PROJECT_ALREADY_INITIALIZED'],
      ['/administrator', { administrator: other }, 'ADMINISTRATOR_EXISTS'],
    ]) {
      const rejected = await post(path, input)
      expect(rejected.status).toBe(409)
      expect((await rejected.json()).error.code).toBe(code)
    }
    expect(await owners()).toEqual([{ email: administrator.email }])
    expect(await project()).toEqual(initialized)
  },
)

setup(
  'interrupted initial setup preserves project identity and resumes without duplicate administrators',
  async ({ body, administrator, post, owners, project, sql }) => {
    await sql`ALTER TABLE auth.cms_users ADD CONSTRAINT reject_initial_owner CHECK (false) NOT VALID`
    try {
      const response = await post('', body)
      expect(response.status).toBe(503)
      expect((await response.json()).error.code).toBe('AUTHENTICATION_UNAVAILABLE')
    } finally {
      await sql`ALTER TABLE auth.cms_users DROP CONSTRAINT reject_initial_owner`
    }
    const initialized = await project()
    expect(initialized).toMatchObject({
      initialized: true,
      projectName: body.projectName,
      defaultLocale: body.locale.code,
    })
    expect(await owners()).toEqual([])
    expect((await post('', { ...body, projectName: 'Replacement' })).status).toBe(409)
    const result = await post('/administrator', { administrator })
    expect(result.status).toBe(200)
    expect(await project()).toEqual(initialized)
    expect(await owners()).toEqual([{ email: administrator.email }])
    expect(await sql`SELECT id FROM auth."user"`).toHaveLength(1)
  },
)

setup(
  'competing setup requests cannot mix the winning administrator with another project',
  async ({ body, administrator, post, owners, project, sql }) => {
    const choices = [
      body,
      {
        ...body,
        projectName: 'Alternative',
        locale: { code: 'fr' },
        administrator: { ...administrator, email: 'second@example.test' },
      },
    ]
    const responses = await Promise.all(choices.map((choice) => post('', choice)))
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    const winner = choices[responses.findIndex((r) => r.status === 200)]
    expect(await project()).toMatchObject({
      projectName: winner.projectName,
      defaultLocale: winner.locale.code,
      locales: [{ code: winner.locale.code }],
    })
    expect(await owners()).toEqual([{ email: winner.administrator.email }])
    expect(await sql`SELECT id FROM auth."user"`).toHaveLength(1)
  },
)

setup(
  'invalid administrator details never initialize the project or consume its setup authority',
  async ({ body, administrator, post, owners, project, sql }) => {
    const before = await project()
    for (const invalid of [
      { email: 'invalid' },
      { name: ' ' },
      { password: 'short' },
      { extra: true },
    ]) {
      const response = await post('', { ...body, administrator: { ...administrator, ...invalid } })
      expect(response.status).toBe(400)
      expect(await project()).toEqual(before)
      expect(await owners()).toEqual([])
      expect(await sql`SELECT id FROM auth."user"`).toEqual([])
    }
    expect((await post('', body)).status).toBe(200)
    expect(await owners()).toEqual([{ email: administrator.email }])
  },
)

setup(
  'invalid project and locale data return a client error without persisting partial setup',
  async ({ body, post, owners, project, sql }) => {
    const before = await project()
    for (const patch of [
      { projectName: 'x'.repeat(121) },
      { locale: { code: 'en_US' } },
      { locale: { code: 'en', direction: 'invalid' } },
      { locale: { code: 'en', flag: 'bad' } },
    ]) {
      const response = await post('', { ...body, ...patch })
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('INVALID_OPERATION')
      expect(await project()).toEqual(before)
      expect(await owners()).toEqual([])
      expect(await sql`SELECT id FROM auth."user"`).toEqual([])
    }
    expect((await post('', { ...body, projectName: 'x'.repeat(120) })).status).toBe(200)
    expect((await project()).projectName).toBe('x'.repeat(120))
  },
)

setup(
  'a project write failure remains unavailable and rolls back the initial locale before retry',
  async ({ body, post, owners, project, sql }) => {
    const before = await project()
    await sql`ALTER TABLE aonida_localization.cms_project_settings ADD CONSTRAINT reject_initial_project CHECK(false) NOT VALID`
    try {
      const response = await post('', body)
      expect(response.status).toBe(503)
      const result = await response.json()
      expect(result.error.code).toBe('AUTHENTICATION_UNAVAILABLE')
      expect(JSON.stringify(result)).not.toContain('reject_initial_project')
    } finally {
      await sql`ALTER TABLE aonida_localization.cms_project_settings DROP CONSTRAINT reject_initial_project`
    }
    expect(await project()).toEqual(before)
    expect(await sql`SELECT id FROM auth."user"`).toEqual([])
    expect(await owners()).toEqual([])
    expect((await post('', body)).status).toBe(200)
    expect(await owners()).toEqual([{ email: body.administrator.email }])
  },
)
