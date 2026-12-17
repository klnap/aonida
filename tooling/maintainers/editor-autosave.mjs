// Requires a disposable English starter with the same editor fixture as dashboard.mjs.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const [tools, port, consent] = process.argv.slice(2)
assert.equal(consent, '--disposable')
assert.match(port, /^[1-9]\d{0,4}$/)
const origin = new URL('http://127.0.0.1:' + port).origin
const require = createRequire(resolve(tools, 'package.json'))
const { chromium } = require('playwright')
const password = process.env.AONIDA_FIXTURE_PASSWORD
assert.ok(password)
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first()
  await page.goto(origin + '/dashboard/')
  await page.locator('input[type=email]').fill('editor@example.test')
  await page.locator('input[type=password]').fill(password)
  await page.keyboard.press('Enter')
  await text('Articles').click()
  await text('Create Article').click()
  const title = page.locator('#field-title')
  await title.fill('Initial draft')
  await text('Create draft').click()
  await text('Publish').waitFor()
  const release = Promise.withResolvers()
  const writes = []
  const isSave = (r) =>
    r.request().method() === 'PATCH' && r.url().includes('/models/article/documents/')
  await page.route(origin + '/api/admin/models/article/documents/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    writes.push(route.request().postDataJSON())
    if (writes.length === 3)
      return route.fulfill({
        status: 400,
        json: { error: { code: 'INVALID_OPERATION', message: 'Rejected edit' } },
      })
    if (writes.length === 5)
      return route.fulfill({
        status: 503,
        json: { error: { code: 'DATABASE_CONNECTION_ERROR', message: 'Temporary outage' } },
      })
    const response = await route.fetch()
    if (writes.length === 1) await release.promise
    await route.fulfill({ response })
  })
  await page.reload()
  const editor = page.getByRole('textbox', { name: /Title/ }).first()
  await editor.waitFor()
  const started = page.waitForRequest(
    (r) => r.method() === 'PATCH' && r.url().includes('/models/article/documents/'),
  )
  await editor.fill('First edit')
  await editor.blur()
  await started
  const saved = page.waitForResponse(
    (r) => isSave(r) && r.request().postDataJSON().data.title === 'Later edit',
  )
  await editor.fill('Later edit')
  release.resolve()
  assert.equal((await saved).status(), 200)
  assert.equal(await editor.inputValue(), 'Later edit')
  assert.equal(writes[1].expectedVersion, writes[0].expectedVersion + 1)
  assert.equal(writes[1].mode, 'autosave')
  await text('Saved').waitFor()
  await editor.fill('Keep this edit')
  await text('Try again').waitFor()
  assert.equal(await editor.inputValue(), 'Keep this edit')
  const retried = page.waitForResponse(isSave)
  await text('Try again').click()
  assert.equal((await retried).status(), 200)
  assert.deepEqual(writes[3], writes[2])
  await text('Saved').waitFor()
  await page.reload()
  await editor.waitFor()
  assert.equal(await editor.inputValue(), 'Keep this edit')
  await editor.fill('Unconfirmed edit')
  await text('Resolve conflict').waitFor()
  assert.equal(await editor.inputValue(), 'Unconfirmed edit')
  assert.equal(writes.length, 5)
  console.log('queued edits, retry and reload passed')
} finally {
  await browser.close()
}
