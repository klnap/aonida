import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(pathToFileURL(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
page.setDefaultTimeout(7500)
const origin = process.env.AONIDA_DASHBOARD_FIXTURE_ORIGIN
const ids = JSON.parse(process.env.AONIDA_DASHBOARD_FIXTURE_IDS)
const endpoint = '/api/admin/models/articles/documents/' + ids.draft
const route = endpoint.replace('/api/admin', '/dashboard')
const title = page.locator('#field-title')
const button = name => page.getByRole('button', { name, exact: true })
const saved = () => page.getByRole('status').filter({ hasText: 'All changes saved' }).waitFor()
const request = (path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  return { status: response.status, data: await response.json() }
}, { path, method, body })
const read = async (locale = 'pl', stage = 'draft') => (await request(`${endpoint}?locale=${locale}&stage=${stage}`)).data.document
const waitForTitle = value => page.waitForFunction(value => document.querySelector('#field-title')?.value === value, value)
const open = (locale = 'pl', stage = 'draft') => page.goto(`${origin}${route}?locale=${locale}&stage=${stage}`)
const screenshots = process.env.AONIDA_DASHBOARD_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })
const screenshot = async name => {
  if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
}
const errors = []
page.on('pageerror', error => errors.push(error.message))
const match = url => url.pathname === endpoint
function latch() {
  let resolve
  return { promise: new Promise(done => { resolve = done }), release: (...args) => resolve(...args) }
}
async function holdUpdate() {
  const arrived = latch()
  const gate = latch()
  let intercepted = false
  const handler = async route => {
    if (intercepted || route.request().method() !== 'PATCH') return route.fallback()
    intercepted = true
    arrived.release(route.request().postDataJSON())
    await gate.promise
    try { await route.continue() } finally { await page.unroute(match, handler) }
  }
  await page.route(match, handler)
  return { arrived: arrived.promise, release: gate.release }
}
async function failUpdates(status = 503) {
  const handler = route => route.request().method() === 'PATCH'
    ? route.fulfill({ status, json: { error: { code: 'CHECK_FAILURE', message: 'Controlled save failure' } } })
    : route.fallback()
  await page.route(match, handler)
  return () => page.unroute(match, handler)
}
const timed = promise => Promise.race([promise, new Promise((_, reject) => {
  const timer = setTimeout(() => reject(new Error('A controlled request did not arrive')), 7500)
  timer.unref()
})])

async function contrast(locator) {
  return locator.evaluate(element => {
    const values = color => color.match(/[\d.]+/g)?.slice(0, 3).map(Number)
    const luminance = channels => channels.map(value => {
      const ratio = value / 255
      return ratio <= 0.04045 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
    const foreground = luminance(values(getComputedStyle(element).color))
    let container = element
    while (container && ['transparent', 'rgba(0, 0, 0, 0)'].includes(getComputedStyle(container).backgroundColor)) container = container.parentElement
    const background = luminance(values(getComputedStyle(container).backgroundColor))
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
  })
}

try {
  await open()
  await waitForTitle('Original Polish')
  assert.equal(await page.getByText('Meta Title', { exact: true }).count(), 1)
  assert.equal(await page.getByText('Seo.meta Title', { exact: true }).count(), 0)
  const first = await holdUpdate()
  await title.fill('First request')
  assert.equal((await timed(first.arrived)).data.title, 'First request')
  await title.fill('Second edit')
  await title.fill('Third edit')
  await title.fill('Original Polish')
  first.release()
  await saved()
  assert.equal((await read()).title, 'Original Polish')

  console.log('Passed held autosave')
  const stopFailure = await failUpdates()
  await title.fill('Unsaved after failure')
  await page.getByRole('status').filter({ hasText: 'Save failed' }).waitFor()
  const rejected = page.waitForResponse(response => response.request().method() === 'PATCH' && response.status() === 503)
  await button('Save draft').click()
  await rejected
  const refused = page.waitForResponse(response => response.request().method() === 'PATCH' && response.status() === 503)
  await button('Published').click()
  await refused
  assert.equal(new URL(page.url()).searchParams.get('stage'), 'draft')
  assert.equal(await title.inputValue(), 'Unsaved after failure')
  assert.equal((await read()).title, 'Original Polish')
  await stopFailure()
  await title.fill('Original Polish')
  const retried = page.waitForResponse(response => response.request().method() === 'PATCH' && response.ok())
  await button('Save draft').click()
  await retried
  await saved()

  console.log('Passed rejected saves')
  const localeSave = await holdUpdate()
  await title.fill('Polish before switching')
  assert.equal((await timed(localeSave.arrived)).locale, 'pl')
  await page.getByRole('combobox', { name: /Language:/ }).click()
  await page.getByRole('option', { name: /English/ }).click()
  assert.equal(new URL(page.url()).searchParams.get('locale'), 'pl')
  localeSave.release()
  await page.waitForURL(/locale=en/)
  await waitForTitle('Original English')
  assert.equal((await read()).title, 'Polish before switching')

  console.log('Passed locale switch')
  const stageSave = await holdUpdate()
  await title.fill('English working')
  const stagePayload = await timed(stageSave.arrived)
  assert.equal(stagePayload.locale, 'en')
  assert(Number.isSafeInteger(stagePayload.expectedVersion))
  await button('Published').click()
  stageSave.release()
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original English')
  assert(await title.isDisabled())
  assert.equal((await read('en')).title, 'English working')
  assert.equal((await read('en', 'published')).title, 'Original English')

  console.log('Passed perspective switch')
  await open('en', 'published')
  await waitForTitle('Original English')
  const staleArrived = latch()
  const sendStale = latch()
  const staleDone = latch()
  const staleMatch = url => url.pathname === endpoint && url.searchParams.get('locale') === 'en' && url.searchParams.get('stage') !== 'published'
  const holdRead = async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    const result = await route.fetch()
    staleArrived.release()
    await sendStale.promise
    try { await route.fulfill({ response: result }) } catch {
      // TanStack Query may cancel the inactive read before its response is delivered.
      assert(await page.locator('#field-title:disabled').isVisible())
    } finally { staleDone.release() }
  }
  await page.route(staleMatch, holdRead)
  await button('All content').click()
  await timed(staleArrived.promise)
  await button('Published').click()
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original English')
  sendStale.release()
  await timed(staleDone.promise)
  await page.unroute(staleMatch, holdRead)
  assert.equal(await title.inputValue(), 'Original English')

  await button('All content').click()
  await waitForTitle('English working')
  const documentSave = await holdUpdate()
  await title.fill('Before changing document')
  await timed(documentSave.arrived)
  await page.getByRole('link', { name: 'Articles', exact: true }).click()
  documentSave.release()
  await page.waitForURL(/models\/articles\?/)
  await page.goto(`${origin}/dashboard/models/articles/documents/${ids.other}?locale=pl&stage=draft`)
  await waitForTitle('Other document')
  assert.equal((await read('en')).title, 'Before changing document')

  console.log('Passed document switch')
  await open()
  await waitForTitle('Polish before switching')
  const baseline = await read()
  const concurrent = await request(endpoint, 'PATCH', { locale: 'pl', data: { title: 'Concurrent writer' }, expectedVersion: baseline.version })
  assert.equal(concurrent.status, 200)
  await title.fill('Keep local conflicting text')
  await button('Save draft').click()
  await page.getByRole('status').filter({ hasText: 'Conflict detected' }).waitFor()
  await screenshot('conflict-light')
  await button('Published').click()
  assert.equal(await title.inputValue(), 'Keep local conflicting text')
  assert.equal((await read()).title, 'Concurrent writer')

  console.log('Passed conflict')
  await open()
  await waitForTitle('Concurrent writer')
  await page.locator('[id="field-seo.metaTitle"]').fill('Polish nested')
  await page.locator('[id="field-seo.canonicalUrl"]').fill('https://example.test/shared')
  const nestedSave = await holdUpdate()
  await button('Add item').click()
  await page.locator('[id="field-links.0.label"]').waitFor()
  assert.equal(await page.getByText('Label', { exact: true }).count(), 1)
  assert.equal(await page.getByText('Links.0.label', { exact: true }).count(), 0)
  await page.locator('[id="field-links.0.label"]').fill('A nested link')
  await button('Save draft').click()
  const nestedPayload = await timed(nestedSave.arrived)
  assert.equal(nestedPayload.data.links[0].id, undefined)
  await page.locator('[id="field-links.0.label"]').fill('A nested link updated while saving')
  await button('Add block').click()
  const block = page.locator('input[id^="field-layout.0."]').first()
  await block.fill('A nested block')
  await page.locator('.tiptap[contenteditable=true]').first().fill('Rich text regression')
  await page.getByRole('radio', { name: 'Browser category', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Other document', exact: true }).click()
  await button('Remove asset').click()
  await button('Choose asset').click()
  const mediaDialog = page.getByRole('dialog', { name: 'Select media' })
  await mediaDialog.getByRole('checkbox', { name: 'Select browser-fixture.png' }).focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    assert(await mediaDialog.evaluate(element => element.contains(document.activeElement)), 'Focus escaped the media picker.')
  }
  await mediaDialog.getByRole('checkbox', { name: 'Select browser-fixture.png' }).click()
  await mediaDialog.getByRole('button', { name: 'Select', exact: true }).click()
  await mediaDialog.waitFor({ state: 'hidden' })
  nestedSave.release()
  await saved()
  const nested = await read()
  assert.deepEqual(nested.seo, { metaTitle: 'Polish nested', canonicalUrl: 'https://example.test/shared' })
  assert.equal(nested.links[0].label, 'A nested link updated while saving')
  assert(Object.values(nested.layout[0]).includes('A nested block'))
  assert.match(JSON.stringify(nested.richContent), /Rich text regression/)
  assert.equal(nested.illustration.model, 'assets')
  assert.equal(nested.category, ids.category)
  assert(nested.relatedArticles.includes(ids.other))
  assert.equal((await read('en')).seo.metaTitle, 'English meta')
  assert.equal((await read('en')).seo.canonicalUrl, 'https://example.test/shared')
  assert.equal((await read('pl', 'published')).seo.metaTitle, 'Polish meta')
  await page.reload()
  await page.locator('[id="field-links.0.label"]').waitFor()
  assert.equal(await page.locator('[id="field-links.0.label"]').inputValue(), 'A nested link updated while saving')
  assert.equal((await read()).links[0].id, nested.links[0].id)
  assert.equal((await read()).layout[0].id, nested.layout[0].id)
  await page.locator('[id="field-links.0.label"]').scrollIntoViewIfNeeded()
  await screenshot('nested-editor-light')
  const lightContrast = await contrast(page.locator('[data-document-title]'))
  assert(lightContrast >= 4.5)
  await button('History').click()
  const history = page.getByRole('dialog', { name: 'Document history' })
  await history.locator('.revision-row').last().click()
  await history.getByRole('button', { name: 'Restore as draft', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Restore/ }).click()
  await history.waitFor({ state: 'hidden' })
  const restored = await read()
  assert.equal(restored.title, 'Original Polish')
  // This is a locale-scoped revision. Restoring it must not roll back
  // shared fields that were edited later.
  assert.equal(restored.links[0].label, 'A nested link updated while saving')
  assert.equal((await read('en')).title, 'Before changing document')
  assert.equal((await read('pl', 'published')).title, 'Original Polish')
  const absent = await request(endpoint.replace(ids.draft, ids.other) + '?locale=en&stage=draft')
  assert.equal(absent.data.document, null)

  await button('Published').click()
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original Polish')
  assert(await title.isDisabled())
  assert.equal(await button('Add item').count(), 0)
  assert.equal(await button('Remove asset').count(), 0)
  await page.getByRole('button', { name: /Admin.*admin@example.com/ }).click()
  const themeSubmenu = page.getByRole('menuitem', { name: 'Theme', exact: true })
  await themeSubmenu.focus()
  await page.keyboard.press('ArrowRight')
  await page.getByRole('menuitemradio', { name: 'Dark' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await screenshot('published-dark-narrow')
  const darkContrast = await contrast(page.locator('[data-document-title]'))
  const perspectiveContrast = await contrast(button('Published'))
  assert(darkContrast >= 4.5 && perspectiveContrast >= 4.5)
  console.log('Representative contrast ratios', { lightContrast, darkContrast, perspectiveContrast })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(origin + '/dashboard/ui-playground')
  await page.getByRole('tab', { name: 'Patterns' }).click()
  const demo = page.getByRole('heading', { name: 'Global header', exact: true }).locator('..')
  await demo.getByRole('button', { name: 'Published', exact: true }).click()
  assert.equal(await demo.getByRole('button', { name: 'Published', exact: true }).getAttribute('aria-pressed'), 'true')
  const localeTrigger = demo.getByRole('combobox', { name: /Language:/ })
  await localeTrigger.focus()
  await page.keyboard.press('Enter')
  const languageMenu = page.getByRole('listbox')
  await languageMenu.getByRole('option', { name: /English/ }).waitFor()
  await screenshot('playground-header-dark-narrow')
  await page.keyboard.press('Escape')
  await languageMenu.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Language:'))
  assert.equal(await demo.getByRole('button', { name: 'Published', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
  console.log('Browser regression passed: save queue, rejected saves, context switches, version conflict, localization, missing translation, nested form persistence, relationships, stable IDs and revision restore.')
} catch (error) {
  console.error(page.url(), await page.getByRole('alert').allTextContents())
  throw error
} finally { await browser.close() }
