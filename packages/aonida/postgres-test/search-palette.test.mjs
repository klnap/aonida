import { test, expect } from 'vite-plus/test'
import { scenario, indexSearch } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'
import { createRequire } from 'node:module'
const tools = process.env.AONIDA_BROWSER_TOOLS
const origin = 'http://127.0.0.1:4178'
const models = [
  Model({
    name: 'managed',
    localization: 'none',
    schema: { title: text({ required: false }), notes: text({ required: false }) },
    lifecycle: { drafts: true, revisions: true },
  }),
  Model({ singleton: true, name: 'siteconfig', localization: 'none', schema: { title: text({ required: false }) } }),
]
test.runIf(tools)(
  'search palette debounces, cancels and navigates to the matching document',
  async () =>
    scenario(
      async (context) => {
        const { dashboard, services } = context
        const { chromium } = createRequire(tools + '/package.json')('playwright')
        const browser = await chromium.launch({ executablePath: process.env.CHROME })
        try {
          let client = await dashboard()
          const { id } = await services.api.create({
            model: 'managed',
            data: { title: 'Read only proof', notes: 'Confidential' },
          })
          const site = await services.api.update({ model: 'siteconfig', data: { title: 'Home' } })
          await indexSearch(context, models)
          const {
            tags: [tag],
          } = await client.tags({ action: 'create', name: 'Production tag', color: '#abcdef' })
          await client.tags({
            action: 'assign',
            model: 'managed',
            documentIds: [id],
            ids: [tag.id],
          })
          await services.api.create({
            model: 'managed',
            data: { title: 'Other item', notes: 'Confidential' },
          })
          await services.api.create({ model: 'managed', data: { title: 'Unrelated' } })
          expect(
            await client.searchDashboard({ q: 'Production tag', stage: 'draft' }),
          ).toMatchObject({ tags: [{ name: 'Production tag' }] })
          const scoped = { q: 'Production tag', stage: 'draft', model: ['managed', 'siteconfig'] }
          expect(await client.searchDashboard(scoped)).not.toHaveProperty('tags')
          expect((await client.searchDashboard({ ...scoped, q: 'Home' })).results).toMatchObject([{ model: 'siteconfig' }])
          expect((await client.searchDashboard({ ...scoped, model: 'managed', q: 'Home' })).results).toEqual([])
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
            const clockStart = Date.now()
            await page.clock.install({ time: clockStart })
            await page.goto(origin + '/dashboard/managed')
            await page.getByText('Read only proof', { exact: true }).first().waitFor()
            const listInput = page.getByPlaceholder('Search', { exact: true }).first()
            await listInput.fill('Confidential')
            await page.getByText('Unrelated', { exact: true }).waitFor({ state: 'hidden' })
            await page.getByText('Other item', { exact: true }).waitFor()
            await page.getByRole('button', { name: 'Filter by tags' }).click()
            await page.getByRole('checkbox', { name: 'Production tag' }).check()
            await page.getByRole('dialog').getByRole('button', { name: /Apply/ }).click()
            const filterTrigger = page.getByRole('button', { name: 'Filter by tags' })
            await page.getByRole('dialog').waitFor({ state: 'hidden' })
            await expect.poll(() => filterTrigger.evaluate(element => element === document.activeElement)).toBe(true)
            await page.getByText('Other item', { exact: true }).waitFor({ state: 'hidden' })
            await page.getByText('Read only proof', { exact: true }).first().waitFor()
            if (process.env.AONIDA_SHOTS)
              await page.screenshot({ path: process.env.AONIDA_SHOTS + '/collection.png' })
            await listInput.blur()
            const requests = () => calls.filter((path) => path === 'GET /api/admin/search').length
            await page.keyboard.press('Control+k')
            const input = page.getByRole('dialog').getByRole('combobox').first()
            await input.waitFor()
            await page.waitForTimeout(350)
            expect(requests()).toBe(0)
            // Keep the 220 ms debounce independent of runner latency between fills.
            await page.clock.pauseAt(clockStart + 60000)
            await input.fill('Older')
            await page.clock.runFor(250)
            await expect.poll(requests).toBe(1)
            await input.fill('Re')
            await page.clock.runFor(150)
            await input.fill('Read')
            await page.clock.runFor(150)
            await input.fill('Read only')
            await page.clock.resume()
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
            await services.api.create({ model: 'managed', data: { title: 'Łódź city' } })
            await services.api.update({ model: 'siteconfig', expectedVersion: site.version, data: { title: 'Łódź travel' } })
            await input.fill('lodz')
            const marked = page.getByRole('dialog').locator('[cmdk-group] mark')
            await expect.poll(() => marked.count()).toBe(2)
            expect(await marked.allTextContents()).toEqual(['Łódź', 'Łódź'])
            expect(await page.getByRole('dialog').locator('[cmdk-group]:has(mark)').count()).toBe(2)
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
            for (let i = 0; i < 21; i++)
              await services.api.create({ model: 'managed', data: { title: 'Traversal ' + String(i).padStart(2, '0') } })
            const start = requests()
            await input.fill('Traversal')
            const options = page.getByRole('option').filter({ hasText: 'Traversal ' })
            await expect.poll(() => options.count()).toBe(20)
            const titles = await options.allTextContents()
            const dialog = page.getByRole('dialog')
            const started = performance.now()
            await dialog.getByRole('button', { name: 'Next', exact: true }).click()
            await expect.poll(() => options.count()).toBe(1)
            expect(titles).not.toContain(await options.first().textContent())
            const returned = performance.now()
            await dialog.getByRole('button', { name: 'Previous', exact: true }).click()
            await expect.poll(() => options.allTextContents()).toEqual(titles)
            expect(requests() - start).toBe(3)
            if (process.env.AONIDA_SHOTS) process.stderr.write(JSON.stringify({
              searchRequests: requests() - start, nextMs: returned - started, previousMs: performance.now() - returned,
            }) + '\n')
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
      { models, discovery: true, productionAPI: true, contentAPI: { cursorSecret: crypto.randomUUID() } },
    ),
  60000,
)
