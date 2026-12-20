import { compileAppSchema } from '../src/application/app-services.js'
import { preparePostgresSearch, backfillPostgresSearch } from '../src/database/postgres/index.js'
import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'
import { createRequire } from 'node:module'
const tools = process.env.AONIDA_BROWSER_TOOLS
const origin = 'http://127.0.0.1:4178'
const models = [
  Model.collection({
    name: 'managed',
    localization: 'none',
    fields: { title: text(), notes: text() },
    lifecycle: { drafts: true, revisions: true },
  }),
  Model.singleton({ name: 'siteconfig', localization: 'none', fields: { title: text() } }),
]
test.runIf(tools)(
  'search palette debounces, cancels and navigates to the matching document',
  async () =>
    scenario(
      async (context) => {
        const { dashboard, services, sql, url } = context
        const { chromium } = createRequire(tools + '/package.json')('playwright')
        const browser = await chromium.launch({ executablePath: process.env.CHROME })
        try {
          let client = await dashboard()
          const { id } = await services.api.create({
            model: 'managed',
            data: { title: 'Read only proof', notes: 'Confidential' },
          })
          await services.api.update({ model: 'siteconfig', data: { title: 'Home' } })
          await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
          await sql`CREATE EXTENSION IF NOT EXISTS unaccent`
          const schema = compileAppSchema({ models })
          await preparePostgresSearch({ url, schema })
          for (let batch = 0; batch < 10; batch++) {
            if ((await backfillPostgresSearch({ url, schema }, 100)).ready) break
            expect(batch).toBeLessThan(9)
          }
          await client.tags({ action: 'create', name: 'Production tag', color: '#abcdef' })
          expect(
            await client.searchDashboard({ q: 'Production tag', stage: 'draft' }),
          ).toMatchObject({ tags: [{ name: 'Production tag' }] })
          const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
          page.setDefaultTimeout(10000)
          const calls = []
          const errors = []
          page.on('pageerror', (err) => errors.push(err.message))

          await page.route('**/*', async (r) => {
            const req = r.request(),
              url = new URL(req.url()),
              path = url.pathname
            if (url.origin !== origin) return r.abort()
            if (path.startsWith('/api/')) {
              calls.push(
                path.endsWith('/tags') ? req.postDataJSON().action : req.method() + ' ' + path,
              )
              if (url.searchParams.get('q') === 'Older')
                await new Promise((resolve) => setTimeout(resolve, 800))
              const result = await client.fetcher(req.url(), {
                method: req.method(),
                headers: req.headers(),
                body: req.postData(),
              })
              return r.fulfill({
                status: result.status,
                contentType: result.headers.get('content-type') || 'application/json',
                body: Buffer.from(await result.arrayBuffer()),
              })
            }
            if (/^\/dashboard\/_assets\/[A-Za-z0-9._-]+$/.test(path))
              return r.fulfill({ path: process.env.AONIDA_BROWSER_BUILD + '/' + path.slice(11) })
            if (req.resourceType() !== 'document') return r.abort()
            return r.fulfill({ path: process.env.AONIDA_BROWSER_BUILD + '/index.html' })
          })
          try {
            await page.goto(origin + '/dashboard/managed')
            await page.getByText('Read only proof', { exact: true }).first().waitFor()
            const requests = () => calls.filter((path) => path === 'GET /api/admin/search').length
            await page.keyboard.press('Control+k')
            const input = page.getByRole('dialog').getByRole('combobox').first()
            await input.waitFor()
            await page.waitForTimeout(350)
            expect(requests()).toBe(0)
            await input.fill('Older')
            await expect.poll(requests).toBe(1)
            await input.fill('Re')
            await input.fill('Read')
            await input.fill('Read only')
            const hit = page.getByRole('option').filter({ hasText: 'Read only proof' })
            await hit.waitFor()
            await page.waitForTimeout(900)
            expect(await hit.isVisible()).toBe(true)
            expect(requests()).toBe(2)
            if (process.env.AONIDA_SHOTS)
              await page.screenshot({ path: process.env.AONIDA_SHOTS + '/search.png' })
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Enter')
            await page.waitForURL('**/managed/' + id + '*')
            await page.keyboard.press('Control+k')
            await input.waitFor()
            await page.keyboard.press('Escape')
            await input.waitFor({ state: 'hidden' })
            expect(requests()).toBe(2)
            await page.keyboard.press('Control+k')
            await input.fill('Confidential')
            await hit.waitFor()
            const { request, anonymous, deliveries, password, login } = context
            const permissions = [
              'schema:read',
              'documents:read',
              'model.managed:read',
              'field.managed.title:read',
            ]
            const { role } = await request(
              'access/roles',
              'POST',
              { name: 'Writer', permissions },
              201,
            )
            const email = 'reader@example.test'
            await request(
              'access/invitations',
              'POST',
              { email, roleIds: [role.id], expiresInDays: 1 },
              201,
            )
            await anonymous(
              '/api/invitations/accept',
              'POST',
              {
                token: deliveries[0].token,
                password,
                firstName: 'Test',
                lastName: 'Reader',
              },
              201,
            )
            client = await login(email, true)
            await page.goto(origin + '/dashboard/managed')
            await page.getByText('Read only proof', { exact: true }).first().waitFor()
            await page.keyboard.press('Control+k')
            await input.fill('Confidential')
            await page.getByText('No matching results', { exact: true }).waitFor()
            await input.fill('Read only')
            await hit.waitFor()
            expect(errors).toEqual([])
          } catch (error) {
            console.error(calls, errors, (await page.locator('body').innerText()).slice(-800))
            throw error
          }
        } finally {
          await browser.close()
        }
      },
      [],
      undefined,
      undefined,
      undefined,
      { models, discovery: true, productionAPI: true },
    ),
  60000,
)
