import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(pathToFileURL(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
await page.addInitScript(() => {
  const clipboard = { fail: false, text: '' }
  Object.defineProperty(window, '__editorUtilitiesClipboard', { value: clipboard })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async text => {
      if (clipboard.fail) throw new DOMException('Clipboard denied', 'NotAllowedError')
      clipboard.text = text
    },
  } })
})
page.setDefaultTimeout(7500)
const origin = process.env.AONIDA_DASHBOARD_FIXTURE_ORIGIN
const ids = JSON.parse(process.env.AONIDA_DASHBOARD_FIXTURE_IDS)
const endpoint = '/api/admin/models/articles/documents/' + ids.draft
const route = `/dashboard/articles/${ids.draft}`
const title = page.locator('[id^="field-translations.l"][id$=".title"]')
const button = name => page.getByRole('button', { name, exact: true })
const saved = () => page.getByRole('status').filter({ hasText: /^Saved$/ }).waitFor()
const request = (path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  return { status: response.status, data: await response.json() }
}, { path, method, body })
const patchResponse = ok => page.waitForResponse(response => response.url().includes(endpoint) && response.request().method() === 'PATCH' && response.ok() === ok)
const read = async (locale = 'pl', stage = 'draft') => (await request(`${endpoint}?locale=${locale}&stage=${stage}`)).data.document
const waitForTitle = async value => {
  await title.waitFor({ state: 'visible' })
  const deadline = Date.now() + 7500
  while (Date.now() < deadline) {
    if (await title.inputValue() === value) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await title.inputValue(), value, 'The document title did not reach the expected value.')
}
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
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    const values = color => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3))
    }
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
  const moreActions = button('More actions')
  await moreActions.click()
  await page.getByRole('menuitem', { name: 'Copy document ID', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__editorUtilitiesClipboard.text), ids.draft)
  await moreActions.click()
  await page.getByRole('menuitem', { name: 'Copy Model ID', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__editorUtilitiesClipboard.text), 'articles')

  const pendingEdit = await holdUpdate()
  await page.locator('[id="field-translations.l1.title"]').fill('Unsaved utility edit')
  await timed(pendingEdit.arrived)
  assert.equal((await read()).title, 'Original Polish')
  await moreActions.click()
  await page.getByRole('menuitem', { name: 'Copy document ID', exact: true }).click()
  assert.equal(await page.evaluate(() => window.__editorUtilitiesClipboard.text), ids.draft)
  pendingEdit.release()
  await saved()
  await page.locator('[id="field-translations.l1.title"]').fill('Original Polish')
  await saved()

  await page.evaluate(() => { window.__editorUtilitiesClipboard.fail = true })
  await moreActions.click()
  await page.getByRole('menuitem', { name: 'Copy document link', exact: true }).click()
  await page.getByText('Couldn’t copy the document link.').waitFor()
  await page.evaluate(() => { window.__editorUtilitiesClipboard.fail = false })
  await button('Try again').click()
  const copiedUrl = new URL(await page.evaluate(() => window.__editorUtilitiesClipboard.text))
  assert.equal(copiedUrl.pathname, route)
  assert.equal(copiedUrl.searchParams.get('locale'), 'pl')
  assert.equal(copiedUrl.searchParams.get('stage'), 'draft')

  await button('Outline').click()
  const outline = page.getByRole('navigation', { name: 'Fields', exact: true })
  await outline.getByRole('button', { name: /Title/ }).first().click()
  const titleField = page.locator('[data-editorial-form-path="translations.l1.title"]')
  const localizedTitle = titleField.locator('input')
  await localizedTitle.waitFor({ state: 'visible' })
  await localizedTitle.fill('😀')
  assert.equal(await localizedTitle.evaluate(element => element.maxLength), 32)
  await titleField.getByText('Below the minimum length.').waitFor()
  assert.match(await titleField.textContent(), /2 of 32 characters/)
  await localizedTitle.evaluate(element => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, '😀'.repeat(17))
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  })
  await titleField.getByText('Above the maximum length.').waitFor()
  assert.match(await titleField.textContent(), /34 of 32 characters/)
  const restoreTitle = patchResponse(true)
  await localizedTitle.fill('Utility recovery')
  await restoreTitle
  await saved()
  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await localizedTitle.fill('Original Polish')
  await saved()

  await outline.getByRole('button', { name: 'Body', exact: true }).waitFor()
  await outline.getByRole('button', { name: 'Story', exact: true }).first().waitFor()
  assert.equal(await outline.getByRole('button', { name: /Excerpt/ }).count(), 0)
  await outline.getByRole('button', { name: 'Details', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('tab', { name: 'Details', exact: true }).waitFor()
  assert.equal(await page.getByRole('tab', { name: 'Details', exact: true }).getAttribute('aria-selected'), 'true')
  await page.getByRole('tab', { name: 'Story', exact: true }).click()
  await page.getByRole('tab', { name: 'Details', exact: true }).click()
  const featuredSwitch = page.locator('[data-editorial-form-path="shared.featured"] [data-slot="switch"]')
  const featureSave = patchResponse(true)
  await featuredSwitch.click()
  await featureSave
  await saved()
  await page.getByRole('tab', { name: 'Story', exact: true }).click()
  await outline.getByRole('button', { name: /Excerpt/ }).waitFor()
  const excerptField = page.locator('[data-editorial-form-path="translations.l1.excerpt"]')
  const excerpt = excerptField.locator('textarea')
  await excerpt.fill('a')
  await excerptField.getByText('Below the minimum length.').waitFor()
  assert.match(await excerptField.textContent(), /1 of 32 characters/)
  await excerpt.evaluate(element => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, 'x'.repeat(33))
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  })
  await excerptField.getByText('Above the maximum length.').waitFor()
  assert.match(await excerptField.textContent(), /33 of 32 characters/)
  const restoreExcerpt = patchResponse(true)
  await excerpt.fill('Fixture excerpt')
  await restoreExcerpt
  await saved()
  await outline.getByRole('button', { name: 'Body', exact: true }).click()
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'field-translations.l1.excerpt')

  await outline.getByRole('button', { name: 'Details', exact: true }).click()
  const seoSummary = page.locator('details').filter({ hasText: /SEO/i }).locator('summary').first()
  await seoSummary.waitFor()
  await seoSummary.evaluate(element => { element.parentElement.open = false })
  await outline.getByRole('button', { name: /^Seo$/i }).click()
  assert.equal(await seoSummary.evaluate(element => element.parentElement.open), true)
  assert.equal(await page.getByRole('tab', { name: 'Details', exact: true }).getAttribute('aria-selected'), 'true')
  await button('Outline').click()

  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await page.getByRole('tab', { name: 'General', exact: true }).waitFor({ state: 'visible' })
  assert.equal(await page.getByRole('tab', { name: 'General', exact: true }).getAttribute('aria-selected'), 'true')
  await localizedTitle.fill('Original Polish')
  await excerpt.fill('Fixture excerpt')
  await saved()
  const sharedExternalId = page.locator('[data-editorial-form-path="shared.externalId"]')
  await sharedExternalId.getByRole('textbox').waitFor()
  assert.match(await sharedExternalId.textContent(), /11 of 24 characters/)
  const savedDocument = await read()
  assert.equal(savedDocument.title, 'Original Polish')
  assert.equal(savedDocument.externalId, 'shared-base')
  assert.equal(savedDocument.excerpt, 'Fixture excerpt')
  await page.reload()
  await waitForTitle('Original Polish')
  assert.equal(await page.locator('[id="field-translations.l1.excerpt"]').inputValue(), 'Fixture excerpt')

  await open('pl', 'published')
  await waitForTitle('Original Polish')
  assert(await page.locator('[data-editorial-form-path="translations.l1.title"] input').isDisabled())
  assert.match(await page.locator('[data-editorial-form-path="translations.l1.title"]').textContent(), /15 of 32 characters/)
  await open()
  await waitForTitle('Original Polish')

  console.log('Passed document utilities, clipboard retry, field counters, outline sections/tabs/groups and dynamic visibility')

  // Regression for publishing a new document whose Rich Text value is null:
  // activate the actual primary button by keyboard and verify the API result.
  await page.goto(`${origin}/dashboard/articles/${ids.keyboardPublish}?locale=pl&stage=draft`)
  await waitForTitle('Keyboard publish')
  await page.locator('.tiptap[contenteditable=true]').first().waitFor()
  const publish = page.getByRole('button', { name: 'Publish Polski', exact: true })
  await publish.focus()
  const publishedByKeyboard = page.waitForResponse(response => response.url().includes(`/documents/${ids.keyboardPublish}/publish`) && response.request().method() === 'POST')
  await page.keyboard.press('Enter')
  assert((await publishedByKeyboard).ok(), 'Keyboard activation should publish the draft successfully.')
  const keyboardResult = await request(`/api/admin/models/articles/documents/${ids.keyboardPublish}?locale=pl&stage=published`)
  assert.equal(keyboardResult.data.document.title, 'Keyboard publish')
  console.log('Passed keyboard publication with empty Rich Text')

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
  const rejected = page.waitForResponse(response => response.request().method() === 'PATCH' && response.status() === 503)
  await title.fill('Unsaved after failure')
  await rejected
  await page.getByRole('status').filter({ hasText: /couldn’t save changes/i }).waitFor()
  await button('Published').click()
  const keepEditing = button('Keep editing')
  await keepEditing.waitFor()
  assert.equal(new URL(page.url()).searchParams.get('stage'), 'draft')
  assert.equal(await title.inputValue(), 'Unsaved after failure')
  assert.equal((await read()).title, 'Original Polish')
  await keepEditing.click()
  await stopFailure()
  const retried = page.waitForResponse(response => response.request().method() === 'PATCH' && response.ok())
  await button('Try again').click()
  await retried
  await saved()
  assert.equal((await read()).title, 'Unsaved after failure')
  const restoreResponse = page.waitForResponse(response => response.request().method() === 'PATCH' && response.ok())
  await title.fill('Original Polish')
  await restoreResponse
  await saved()

  console.log('Passed rejected saves')
  const localeSave = await holdUpdate()
  await title.fill('Polish before switching')
  assert.equal((await timed(localeSave.arrived)).locale, 'pl')
  await page.getByRole('combobox', { name: /Content locale:/ }).click()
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
      assert(await page.locator('[id="field-translations.l1.title"]').isDisabled())
    } finally { staleDone.release() }
  }
  await page.route(staleMatch, holdRead)
  await button('Draft').click()
  await timed(staleArrived.promise)
  await button('Published').click()
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original English')
  sendStale.release()
  await timed(staleDone.promise)
  await page.unroute(staleMatch, holdRead)
  assert.equal(await title.inputValue(), 'Original English')

  await button('Draft').click()
  await waitForTitle('English working')
  const documentSave = await holdUpdate()
  await title.fill('Before changing document')
  await timed(documentSave.arrived)
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Articles', exact: true }).click()
  documentSave.release()
  await page.waitForURL(/\/dashboard\/articles(?:\?|$)/)
  await page.goto(`${origin}/dashboard/articles/${ids.other}?locale=pl&stage=draft`)
  await waitForTitle('Other document')
  assert.equal((await read('en')).title, 'Before changing document')

  console.log('Passed document switch')
  await open()
  await waitForTitle('Polish before switching')
  const baseline = await read()
  const concurrent = await request(endpoint, 'PATCH', { locale: 'pl', data: { title: 'Concurrent writer' }, expectedVersion: baseline.version })
  assert.equal(concurrent.status, 200)
  const conflict = page.waitForResponse(response => response.request().method() === 'PATCH' && response.status() === 409)
  await title.fill('Keep local conflicting text')
  await conflict
  await page.getByRole('status').filter({ hasText: /version conflict/i }).waitFor()
  await screenshot('conflict-light')
  await button('Published').click()
  assert.equal(await title.inputValue(), 'Keep local conflicting text')
  assert.equal((await read()).title, 'Concurrent writer')

  console.log('Passed conflict')
  await open()
  await waitForTitle('Concurrent writer')
  await page.getByRole('tab', { name: 'Details', exact: true }).click()
  await page.locator('[id="field-translations.l1.seo.metaTitle"]').fill('Polish nested')
  await page.locator('[id="field-shared.seo.canonicalUrl"]').fill('https://example.test/shared')
  const nestedSave = await holdUpdate()
  await button('Add item').click()
  const linkLabel = page.locator('input[id$=".links.0.label"]:visible')
  await linkLabel.waitFor()
  assert.equal(await page.getByText('Label', { exact: true }).count(), 1)
  assert.equal(await page.getByText('Links.0.label', { exact: true }).count(), 0)
  await linkLabel.fill('A nested link')
  const nestedPayload = await timed(nestedSave.arrived)
  assert(Object.keys(nestedPayload.data).length > 0)
  await linkLabel.fill('A nested link updated while saving')
  await page.getByRole('tab', { name: 'Story', exact: true }).click()
  await button('Add block').click()
  await button('Hero').click()
  const block = page.locator('input[id^="field-translations.l1.layout.0."]').last()
  await block.fill('A nested block')
  await page.locator('.tiptap[contenteditable=true]').first().fill('Rich text regression')
  await page.getByRole('tab', { name: 'Details', exact: true }).click()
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
  await page.getByRole('tab', { name: 'Details', exact: true }).click()
  await linkLabel.waitFor()
  assert.equal(await linkLabel.inputValue(), 'A nested link updated while saving')
  assert.equal((await read()).links[0].id, nested.links[0].id)
  assert.equal((await read()).layout[0].id, nested.layout[0].id)
  await linkLabel.scrollIntoViewIfNeeded()
  await screenshot('nested-editor-light')
  const lightContrast = await contrast(page.getByRole('heading', { name: 'Concurrent writer', level: 1 }))
  assert(lightContrast >= 4.5)
  await button('History').click()
  const history = page.getByRole('dialog', { name: 'History' })
  await history.getByRole('button', { name: 'Revisions', exact: true }).click()
  await history.getByRole('button', { name: 'View revision', exact: true }).last().click()
  await history.getByRole('button', { name: 'Restore as draft', exact: true }).last().click()
  await page.getByRole('dialog', { name: 'Restore revision as draft?' }).getByRole('button', { name: 'Restore revision', exact: true }).click()
  await history.waitFor({ state: 'hidden' })
  const restored = await read()
  assert.equal(restored.title, 'Original Polish')
  // This is a locale-scoped revision. Restoring it must not roll back
  // shared fields that were edited later.
  assert.equal(restored.seo.canonicalUrl, 'https://example.test/shared')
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
  await page.getByRole('button', { name: /Fixture/ }).click()
  const themeSubmenu = page.getByRole('menuitem', { name: 'Theme', exact: true })
  await themeSubmenu.focus()
  await page.keyboard.press('ArrowRight')
  await page.getByRole('menuitemradio', { name: 'Dark' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await screenshot('published-dark-narrow')
  const darkContrast = await contrast(page.getByRole('heading', { name: 'Original Polish', level: 1 }))
  const perspectiveContrast = await contrast(button('Published'))
  assert(darkContrast >= 4.5 && perspectiveContrast >= 4.5)
  const outlineTrigger = button('Outline')
  await outlineTrigger.focus()
  await page.keyboard.press('Enter')
  const outlineDialog = page.getByRole('dialog', { name: 'Outline', exact: true })
  await outlineDialog.waitFor()
  await page.keyboard.press('Escape')
  await outlineDialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Outline')
  console.log('Representative contrast ratios', { lightContrast, darkContrast, perspectiveContrast })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(origin + '/dashboard/ui-playground')
  await page.getByRole('tab', { name: 'Patterns' }).click()
  const demo = page.getByRole('heading', { name: 'Global header', exact: true }).locator('..')
  await demo.getByRole('button', { name: 'Published', exact: true }).click()
  assert.equal(await demo.getByRole('button', { name: 'Published', exact: true }).getAttribute('aria-pressed'), 'true')
  const localeTrigger = demo.getByRole('combobox', { name: /Content locale:/ })
  await localeTrigger.focus()
  await page.keyboard.press('Enter')
  const languageMenu = page.getByRole('listbox')
  await languageMenu.getByRole('option', { name: /English/ }).waitFor()
  await screenshot('playground-header-dark-narrow')
  await page.keyboard.press('Escape')
  await languageMenu.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Content locale:'))
  assert.equal(await demo.getByRole('button', { name: 'Published', exact: true }).getAttribute('aria-pressed'), 'true')

  assert.deepEqual(errors, [])
  console.log('Browser regression passed: save queue, rejected saves, context switches, version conflict, localization, missing translation, nested form persistence, relationships, stable IDs and revision restore.')
} catch (error) {
  console.error(page.url())
  try {
    console.error('Alerts:', await page.getByRole('alert').allTextContents())
  } catch (diagnosticError) { console.error('Could not collect page diagnostics:', diagnosticError.message) }
  throw error
} finally { await browser.close() }
