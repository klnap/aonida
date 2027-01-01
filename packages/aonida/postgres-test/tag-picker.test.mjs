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
          const browserContext = await browser.newContext({ viewport: { width: 1440, height: 950 }, hasTouch: true })
          const page = await browserContext.newPage()
          page.setDefaultTimeout(10000)
          const calls = []
          const tagCommands = []
          const errors = []
          page.on('pageerror', (err) => errors.push(err.message))

          await page.route('**/*', async (r) => {
            const req = r.request(),
              url = new URL(req.url()),
              path = url.pathname
            if (url.origin !== origin) return r.abort()
            if (path.startsWith('/api/')) {
              if (path.endsWith('/tags')) {
                const command = req.postDataJSON()
                calls.push(command.action)
                tagCommands.push(command)
              } else calls.push(req.method() + ' ' + path)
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
          const waitForTagMoves = async (count) => {
            const deadline = Date.now() + 10000
            while (tagCommands.filter((command) => command.action === 'move').length < count) {
              if (Date.now() >= deadline) throw new Error(`Expected ${count} tag moves. Observed ${tagCommands.filter((command) => command.action === 'move').length}.`)
              await page.waitForTimeout(25)
            }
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

            const createTag = async (name, parentId = null) => (await client.tags({
              action: 'create', name, parentId, color: '#334455',
            })).tags[0]
            const sourceBranch = await createTag('Exhibitions 2026')
            const destinationBranch = await createTag('Exhibitions 2027')
            await createTag('Exhibition guide', destinationBranch.id)
            const movingBranch = await createTag('Art Deco', sourceBranch.id)
            const descendant = await createTag('Gallery', movingBranch.id)
            await client.tags({ action: 'assign', model: 'managed', documentIds: [id], ids: [descendant.id] })
            const assignmentsBeforeMove = (await client.tags({ action: 'assigned', model: 'managed', documentIds: [id] })).assignments[id]
            await page.reload()
            await tab('Tags').click()

            const fileDropStart = tagCommands.length
            await button('Move Exhibitions 2026').evaluate((handle) => {
              const transfer = new DataTransfer()
              transfer.items.add(new File(['local fixture'], 'fixture.txt', { type: 'text/plain' }))
              for (const type of ['dragenter', 'dragover', 'drop'])
                handle.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
            })
            expect(tagCommands.slice(fileDropStart)).toEqual([])

            const moveHandle = button('Move Exhibitions 2026')
            await moveHandle.focus()
            await page.keyboard.press('Enter')
            const destinationTarget = page.locator('[data-drop-compatible]').filter({ hasText: 'Exhibitions 2027' }).first()
            for (let step = 0; step < 12 && !(await destinationTarget.getAttribute('data-drop-intent')); step++)
              await page.keyboard.press('ArrowDown')
            expect(await destinationTarget.getAttribute('data-drop-intent')).toBe('reparent')
            expect(await button('Toggle Exhibitions 2026').getAttribute('aria-expanded')).toBe('false')
            await page.waitForTimeout(600)
            expect(await button('Toggle Exhibitions 2027').getAttribute('aria-expanded')).toBe('true')
            expect(await button('Exhibition guide').count()).toBe(1)
            const firstMove = tagCommands.length
            await page.keyboard.press('Enter')
            await waitForTagMoves(1)
            await page.getByText('Changes applied.', { exact: true }).waitFor()
            expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('Move Exhibitions 2027 / Exhibitions 2026')
            const firstMoveCommands = tagCommands.slice(firstMove).filter((command) => command.action === 'move')
            expect(firstMoveCommands).toHaveLength(1)
            expect(firstMoveCommands[0]).toMatchObject({ id: sourceBranch.id, parentId: destinationBranch.id, expectedParentId: null })
            expect((await client.tags({ action: 'read', id: movingBranch.id })).tags[0].parentId).toBe(sourceBranch.id)
            expect((await client.tags({ action: 'read', id: descendant.id })).tags[0].parentId).toBe(movingBranch.id)
            expect((await client.tags({ action: 'assigned', model: 'managed', documentIds: [id] })).assignments[id])
              .toEqual(assignmentsBeforeMove)

            const touchHandle = button('Move Exhibitions 2027 / Exhibitions 2026')
            const rootTarget = page.getByText('Root level', { exact: true }).locator('..')
            const sourceBox = await touchHandle.boundingBox()
            const rootBox = await rootTarget.boundingBox()
            expect(sourceBox).toBeTruthy()
            expect(rootBox).toBeTruthy()
            const cdp = await browserContext.newCDPSession(page)
            const finger = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2, radiusX: 2, radiusY: 2, force: 1 })
            const secondMove = tagCommands.length
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger(sourceBox)] })
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [finger(rootBox)] })
            await page.waitForTimeout(30)
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
            await waitForTagMoves(2)
            await page.getByText('Changes applied.', { exact: true }).waitFor()
            const secondMoveCommands = tagCommands.slice(secondMove).filter((command) => command.action === 'move')
            expect(secondMoveCommands).toHaveLength(1)
            expect(secondMoveCommands[0]).toMatchObject({ id: sourceBranch.id, parentId: null, expectedParentId: destinationBranch.id })
            expect((await client.tags({ action: 'read', id: sourceBranch.id })).tags[0].parentId).toBeNull()
            expect((await client.tags({ action: 'assigned', model: 'managed', documentIds: [id] })).assignments[id])
              .toEqual(assignmentsBeforeMove)

            const permissionSource = await createTag('Permission source')
            const permissionDestination = await createTag('Permission destination')
            await invite(
              context,
              ['schema:read', 'documents:read', 'model.managed:read', 'field.managed.title:read'],
              ['tags:read'],
            )
            await page.reload()
            await tab('Tags').click()
            const permissionHandle = button('Move Permission source')
            await permissionHandle.focus()
            await page.keyboard.press('Enter')
            const permissionTarget = page.locator('[data-drop-compatible]').filter({ hasText: 'Permission destination' }).first()
            for (let step = 0; step < 12 && !(await permissionTarget.getAttribute('data-drop-intent')); step++)
              await page.keyboard.press('ArrowDown')
            expect(await permissionTarget.getAttribute('data-drop-intent')).toBe('reparent')
            const permissionAttempt = tagCommands.length
            client = await context.login('editor@example.test', true)
            await page.keyboard.press('Enter')
            await page.getByText('You no longer have permission for this action.', { exact: true }).waitFor()
            expect(tagCommands.slice(permissionAttempt).filter((command) => command.action === 'move')).toHaveLength(1)
            expect((await client.tags({ action: 'read', id: permissionSource.id })).tags[0].parentId).toBeNull()

            await page.reload()
            await tab('Tags').click()
            expect(await button('Move Permission source').count()).toBe(0)
            client = await context.login('owner@example.test', true)
            await page.reload()
            await tab('Tags').click()
            const retryHandle = button('Move Permission source')
            await retryHandle.focus()
            await page.keyboard.press('Enter')
            const retryTarget = page.locator('[data-drop-compatible]').filter({ hasText: 'Permission destination' }).first()
            for (let step = 0; step < 12 && !(await retryTarget.getAttribute('data-drop-intent')); step++)
              await page.keyboard.press('ArrowDown')
            expect(await retryTarget.getAttribute('data-drop-intent')).toBe('reparent')
            const retryAttempt = tagCommands.length
            await page.keyboard.press('Enter')
            await waitForTagMoves(4)
            await page.getByText('Changes applied.', { exact: true }).waitFor()
            const retryCommands = tagCommands.slice(retryAttempt).filter((command) => command.action === 'move')
            expect(retryCommands).toHaveLength(1)
            expect(retryCommands[0]).toMatchObject({
              id: permissionSource.id, parentId: permissionDestination.id, expectedParentId: null,
            })
            expect((await client.tags({ action: 'read', id: permissionSource.id })).tags[0].parentId)
              .toBe(permissionDestination.id)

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
