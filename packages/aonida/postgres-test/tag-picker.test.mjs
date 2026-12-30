import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { Model, text } from '../src/models/declarations.js'
import { createRequire } from 'node:module'
const tools = process.env.AONIDA_BROWSER_TOOLS
const origin = 'http://127.0.0.1:4178'
const models = [
  Model({
    name: 'managed',
    localization: 'none',
    schema: { title: text({ required: false }) },
    lifecycle: { drafts: true, revisions: true },
  }),
  Model({ singleton: true, name: 'siteconfig', localization: 'none', schema: { title: text({ required: false }) } }),
]
test.runIf(tools)(
  'tag navigation and explicit color commits',
  async () =>
    scenario(
      async (context) => {
        const { dashboard, services } = context
        const { chromium } = createRequire(tools + '/package.json')('playwright')
        const browser = await chromium.launch({ executablePath: process.env.CHROME })
        try {
          let client = await dashboard()
          const { id } = await services.api.create({ model: 'managed', data: { title: 'Read only proof' } })
          await services.api.update({ model: 'siteconfig', data: { title: 'Home' } })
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
              calls.push(path.endsWith('/tags') ? req.postDataJSON().action : req.method() + ' ' + path)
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
          const button = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
          const dialog = page.getByRole('dialog').last()
          const tab = (name) => page.getByRole('tab', { name, exact: true })
          const menu = async (name, action) => {
            await button('Actions for ' + name).click()
            await page.getByRole('menuitem', { name: action, exact: true }).click()
          }
          const hex = page.getByLabel('HEX', { exact: true })
          const shot = async (name) => {
            if (process.env.AONIDA_SHOTS)
              await page.screenshot({
                animations: 'disabled',
                path: process.env.AONIDA_SHOTS + '/' + name + '.png',
              })
          }
          const save = async (name, color) => {
            await dialog.getByLabel('Name', { exact: true }).fill(name)
            await button('Color').click()
            await hex.fill(color)
            await page.locator('button').filter({ hasText: /^Apply$/ }).click()
            await button('Create tag', dialog).click()
            await page.getByRole('dialog').first().waitFor({ state: 'hidden' })
          }
          try {
            await page.goto(origin + '/dashboard/managed/' + id)
            await button('Resource tags').waitFor()
            await tab('Tags').waitFor()
            const start = calls.length
            await tab('Tags').click()
            await page.getByText('No tags yet').waitFor()
            expect(calls.slice(0, start)).not.toContain('list')
            expect(calls.slice(start).filter((call) => call === 'list')).toHaveLength(1)
            await button('Create tag').click()
            await save('Editorial', '#abc')
            await menu('Editorial', 'Create child tag')
            await save('Review', '#123456')
            await button('Toggle Editorial').click()
            await button('Review').waitFor()
            await shot('hierarchy')
            await button('Toggle Editorial').click()
            await page.getByLabel('Search tags', { exact: true }).fill('Review')
            await button('Editorial / Review').waitFor()
            await page.getByLabel('Search tags', { exact: true }).clear()
            await button('Toggle Editorial').click()
            const before = calls.length
            await menu('Review', 'Change color')
            await hex.waitFor()
            await shot('picker-light')
            const area = page.locator('[data-slot=color-area]')
            const box = await area.boundingBox()
            await page.mouse.move(box.x + 10, box.y + 10)
            await page.mouse.down()
            await page.mouse.move(box.x + 100, box.y + 80, { steps: 10 })
            await page.mouse.up()
            expect((await hex.inputValue()).toLowerCase()).not.toBe('#123456')
            await hex.fill('#12')
            expect(await page.locator('button').filter({ hasText: /^Apply$/ }).isDisabled()).toBe(true)
            await hex.fill('#808080')
            const areaSaturation = page.locator('input[name="color-area-x"]')
            const beforeSaturation = await hex.inputValue()
            await areaSaturation.press('ArrowRight')
            expect((await hex.inputValue()).toLowerCase()).not.toBe(beforeSaturation.toLowerCase())
            await hex.fill('#ff0000')
            const hue = page.locator('input[name="color-hue"]')
            const beforeHue = await hex.inputValue()
            await hue.press('ArrowRight')
            expect((await hex.inputValue()).toLowerCase()).not.toBe(beforeHue.toLowerCase())
            await page.getByLabel('Color format').selectOption('rgb')
            await shot('rgb')
            const channels = page.locator('[data-slot=popover-content] input:not([type=range])')
            await channels.first().fill('99')
            await channels.first().press('Tab')
            await page.getByLabel('Color format').selectOption('hsl')
            await channels.first().fill('239')
            await channels.first().press('Tab')
            await page.locator('button').filter({ hasText: /^Cancel$/ }).click()
            await page.waitForFunction(
              () => document.activeElement?.getAttribute('aria-label') === 'Actions for Review',
            )
            await menu('Review', 'Change color')
            await page.locator('button').filter({ hasText: /^Apply$/ }).click()
            expect(calls.slice(before)).toEqual([])
            await page.emulateMedia({ colorScheme: 'dark' })
            await menu('Review', 'Change color')
            await hex.fill('#6366F1')
            await shot('picker-dark')
            await page.locator('button').filter({ hasText: /^Apply$/ }).click()
            await page.getByRole('dialog').first().waitFor({ state: 'hidden' })
            expect(calls.slice(before)).toEqual(['read', 'update', 'list'])
            await page.reload()
            await button('Review').waitFor()
            for (const [name, color] of [
              ['Editorial', 'rgb(170, 187, 204)'],
              ['Review', 'rgb(99, 102, 241)'],
            ]) {
              expect(
                await button(name)
                  .locator('svg g path')
                  .first()
                  .evaluate((node) => getComputedStyle(node).fill),
              ).toBe(color)
            }
            await menu('Review', 'Change color')
            await hex.fill('#112233')
            const child = (await client.tags({ action: 'list' })).results.find((tag) => tag.name === 'Review')
            await client.tags({
              action: 'update',
              id: child.id,
              name: 'Review',
              description: 'Concurrent',
              color: child.color,
            })
            await page.locator('button').filter({ hasText: /^Apply$/ }).click()
            await page.getByText(/This tag changed/).waitFor()
            await page.keyboard.press('Escape')
            expect((await client.tags({ action: 'read', id: child.id })).tags[0]).toMatchObject({
              description: 'Concurrent',
              color: '#6366f1',
            })
            await button('Resource tags').click()
            for (const name of ['Editorial', 'Editorial / Review'])
              await dialog.getByText(name, { exact: true }).first().click()
            await button('Assign tags', dialog).click()
            await dialog.getByText('Tag changes saved.').waitFor()
            await shot('assigned')
            await page.goto(origin + '/dashboard/siteconfig')
            const input = page.getByRole('textbox', { name: /Title/i }).first()
            await input.fill('Unsaved')
            await input.blur()
            await page.waitForLoadState('networkidle')
            const switchStart = calls.length
            await tab('Browse').click()
            await tab('Tags').click()
            expect(await input.inputValue()).toBe('Unsaved')
            expect(
              calls.slice(switchStart).filter((call) => call !== 'list' && !call.includes('get-session')),
            ).toEqual([])
            await invite(
              context,
              ['schema:read', 'documents:read', 'model.managed:read', 'field.managed.title:read'],
              ['tags:read'],
            )
            client = await context.login('editor@example.test', true)
            await page.goto(origin + '/dashboard/managed')
            await tab('Tags').click()
            await button('Editorial').waitFor()
            expect(await button('Actions for Editorial').count()).toBe(0)
            expect(await button('Create tag').count()).toBe(0)
            expect(errors).toEqual([])
          } catch (e) {
            await shot('failure')
            throw e
          }
        } finally {
          await browser.close()
        }
      },
      [],
      undefined,
      undefined,
      undefined,
      { models },
    ),
  90000,
)

async function invite({ request, anonymous, deliveries, password }, base, initialRead) {
  const { role } = await request(
    'access/roles',
    'POST',
    { name: 'Writer', permissions: [...base, ...initialRead] },
    201,
  )
  const email = 'editor@example.test'
  await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
  await anonymous(
    '/api/invitations/accept',
    'POST',
    { token: deliveries[0].token, password, firstName: 'Desk', lastName: 'Staff' },
    201,
  )
}
