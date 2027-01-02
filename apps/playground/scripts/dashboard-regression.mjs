import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(pathToFileURL(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE).href)
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
const page = await context.newPage()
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
const mediaRoute = `/dashboard/media/assets~${ids.media}`
const title = page.locator('[id^="field-translations.l"][id$=".title"]')
const button = name => page.getByRole('button', { name, exact: true })
const publishedPerspective = () => page.getByRole('radio', { name: 'Published', exact: true })
// Keep exercising stage transitions while the Dashboard switcher is hidden.
const pickPerspective = async name => {
  const wrapper = page.locator('[data-dashboard-perspective]')
  assert(await wrapper.evaluate(element => element.hidden))
  await wrapper.evaluate(element => { element.hidden = false })
  try {
    await wrapper.getByRole('radio', { name, exact: true }).click()
  } finally {
    await wrapper.evaluate(element => { element.hidden = true })
  }
}
const saved = () => page.getByRole('status').filter({ hasText: /^Saved$/ }).waitFor()
const request = (path, method = 'GET', body, headers) => page.evaluate(async ({ path, method, body, origin, headers }) => {
  const response = await fetch(new URL(path, origin), { method,
    headers: body ? { 'content-type': 'application/json', ...headers } : headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, data: await response.json() }
}, { path, method, body, origin, headers })
const patchResponse = ok => page.waitForResponse(response => response.url().includes(endpoint) && response.request().method() === 'PATCH' && response.ok() === ok)
const read = async (locale = 'pl', stage = 'draft') => (await request(`${endpoint}?locale=${locale}&stage=${stage}`)).data.document
const waitForTitle = async (value, field = title) => {
  await field.waitFor({ state: 'visible' })
  const deadline = Date.now() + 7500
  while (Date.now() < deadline) {
    if (await field.inputValue() === value) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await field.inputValue(), value, 'The document title did not reach the expected value.')
}
const open = (locale = 'pl', stage = 'draft') => page.goto(`${origin}${route}?locale=${locale}&stage=${stage}`)
const screenshots = process.env.AONIDA_DASHBOARD_SCREENSHOTS
if (screenshots) await mkdir(screenshots, { recursive: true })
const screenshot = async name => {
  if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
}
const errors = []
const consoleErrors = []
const failedResponses = []
const forbiddenResponses = []
let controlledSaveFailure = false
let controlledConflict = false
let rejectingBootstrap = false
let expectedBootstrap401ConsoleErrors = 0
let undoTestTagId
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => {
  if (rejectingBootstrap && expectedBootstrap401ConsoleErrors > 0 &&
      message.text().startsWith('Failed to load resource: the server responded with a status of 401')) {
    expectedBootstrap401ConsoleErrors--
    return
  }
  if (message.type() === 'error' && !(controlledSaveFailure && message.text().includes('503')) && !(controlledConflict && message.text().includes('409'))) consoleErrors.push(message.text())
  if (message.type() === 'warning' && message.text().includes('Media preview extraction failed')) console.error(message.text())
})
page.on('response', async response => {
  if (rejectingBootstrap && expectedBootstrap401ConsoleErrors === 0 &&
      new URL(response.url()).pathname === '/api/admin/bootstrap' && response.status() === 401)
    expectedBootstrap401ConsoleErrors++
  if (response.status() === 403) forbiddenResponses.push(`${response.request().method()} ${new URL(response.url()).pathname} ${(await response.text().catch(() => '')).slice(0, 240)}`)
  if (response.status() >= 500) {
    const body = await response.text().catch(() => '')
    if (!body.includes('"code":"CHECK_FAILURE"')) failedResponses.push(`${response.status()} ${new URL(response.url()).pathname} ${body}`)
  }
})
const match = url => url.pathname === endpoint
function latch() {
  let resolve
  return { promise: new Promise(done => { resolve = done }), release: (...args) => resolve(...args) }
}
async function holdUpdate(matches = match) {
  const arrived = latch()
  const gate = latch()
  let intercepted = false
  const handler = async route => {
    if (intercepted || route.request().method() !== 'PATCH') return route.fallback()
    intercepted = true
    arrived.release(route.request().postDataJSON())
    await gate.promise
    try { await route.continue() } finally { await page.unroute(matches, handler) }
  }
  await page.route(matches, handler)
  return { arrived: arrived.promise, release: gate.release }
}
async function failUpdates(status = 503) {
  controlledSaveFailure = true
  const handler = route => route.request().method() === 'PATCH'
    ? route.fulfill({ status, json: { error: { code: 'CHECK_FAILURE', message: 'Controlled save failure' } } })
    : route.fallback()
  await page.route(match, handler)
  return () => { controlledSaveFailure = false; return page.unroute(match, handler) }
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

async function observeEdit(field, edit) {
  await field.evaluate(element => {
    const started = performance.now()
    let changed
    let cloneCalls = 0
    let cloneMs = 0
    const nativeClone = globalThis.structuredClone
    const observer = new MutationObserver(() => { changed ??= performance.now() })
    observer.observe(element, { attributes: true, childList: true, characterData: true, subtree: true })
    globalThis.structuredClone = function (...args) {
      const cloneStarted = performance.now()
      try { return nativeClone.apply(this, args) }
      finally { cloneCalls++; cloneMs += performance.now() - cloneStarted }
    }
    window.__dashboardEditObservation = {
      read: () => ({ mutationMs: changed === undefined ? null : changed - started,
        nextFrameMs: performance.now() - started, cloneCalls, cloneMs }),
      stop: () => { observer.disconnect(); globalThis.structuredClone = nativeClone },
    }
  })
  try {
    await edit()
    return await field.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.__dashboardEditObservation.read())))
    }))
  } finally {
    await field.evaluate(() => {
      window.__dashboardEditObservation.stop()
      delete window.__dashboardEditObservation
    })
  }
}

async function sessionRace() {
  await open()
  await waitForTitle('Original Polish')
  const baseline = await read()
  const committed = latch()
  const release = latch()
  const delivered = latch()
  let writes = 0
  await page.route(match, async route => {
    if (route.request().method() !== 'PATCH') return route.continue()
    writes++
    if (writes !== 1) return route.continue()
    const response = await route.fetch()
    assert(response.ok())
    committed.release()
    await release.promise
    await route.fulfill({ response })
    delivered.release()
  })
  await title.fill('First committed')
  await timed(committed.promise)
  await title.fill('First unsaved')
  await page.waitForFunction(async () => {
    const name = 'tbd-cms-draft-recovery'
    if (!(await indexedDB.databases()).some(database => database.name === name)) return false
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(name)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const db = open.result
        const rows = db.transaction('drafts').objectStore('drafts').getAll()
        rows.onsuccess = () => resolve(rows.result.some(row => row.entries.some(entry => entry.after === 'First unsaved')))
        rows.onerror = () => reject(rows.error)
        db.close()
      }
    })
  })
  await page.setExtraHTTPHeaders({ 'x-fixture-session': 'expired' })
  const rejected = page.waitForResponse(response => response.url().endsWith('/api/admin/bootstrap') && response.status() === 401)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await rejected
  await title.waitFor({ state: 'hidden' })
  const denied = await context.request.patch(origin + endpoint, {
    headers: { 'x-fixture-session': 'expired' },
    data: { locale: 'pl', expectedVersion: baseline.version + 1, data: { title: 'Denied write' } },
  })
  assert.equal(denied.status(), 401)
  await page.setExtraHTTPHeaders({ 'x-fixture-session': 'second' })
  await page.evaluate(() => window.dispatchEvent(new Event('aonida-auth-required')))
  const secondTitle = page.locator('#field-title')
  await waitForTitle('First committed', secondTitle)
  assert.equal((await read()).version, baseline.version + 1)
  await secondTitle.fill('Second account edit')
  release.release()
  await timed(delivered.promise)
  await saved()
  assert.equal(await secondTitle.inputValue(), 'Second account edit')
  const persisted = await read()
  assert.equal(persisted.title, 'Second account edit')
  assert.equal(persisted.version, baseline.version + 2)
  assert.equal(writes, 2)
  assert.equal((await read('pl', 'published')).title, 'Original Polish')
  assert.equal(await page.getByText('First unsaved').count(), 0)
  assert.equal(await button('Review recovered changes').count(), 0)
  await page.setExtraHTTPHeaders({})
  await page.evaluate(() => window.dispatchEvent(new Event('aonida-auth-required')))
  await waitForTitle('Second account edit')
  await button('Review recovered changes').click()
  await page.getByRole('dialog', { name: 'Review recovered changes' }).waitFor()
  assert.equal((await read()).version, baseline.version + 2)
  assert.equal(writes, 2)
  assert.deepEqual(errors, [])
  console.log('Passed session handoff with two writes and unchanged publication.')
}

if (process.env.AONIDA_LOCALE_RACE_ONLY === '1') {
  try {
    await page.goto(`${origin}${route}?localeMode=all&stage=draft`)
    const pl = page.locator('[id="field-translations.l1.title"]')
    const en = page.locator('[id="field-translations.l0.title"]')
    await waitForTitle('Original Polish', pl)
    await waitForTitle('Original English', en)
    const writes = []
    page.on('request', request => {
      if (request.method() === 'PATCH' && match(new URL(request.url()))) writes.push(request.postDataJSON())
    })
    const first = await holdUpdate()
    const idleEdit = await observeEdit(pl, () => pl.fill('Submitted A'))
    assert.equal((await timed(first.arrived)).locale, 'pl')
    const inFlightEdit = await observeEdit(pl, () => pl.fill('Pending B'))
    await en.fill('Pending C')
    assert.equal(writes.length, 1)
    first.release()
    await saved()
    assert.equal(await pl.inputValue(), 'Pending B')
    assert.equal(await en.inputValue(), 'Pending C')
    assert.equal((await read()).title, 'Pending B')
    assert.equal((await read('en')).title, 'Pending C')
    assert.equal((await read('pl', 'published')).title, 'Original Polish')
    assert.equal((await read('en', 'published')).title, 'Original English')
    assert.deepEqual(writes.map(item => item.data.title).sort((a, b) => a.localeCompare(b)), ['Pending B', 'Pending C', 'Submitted A'])
    assert.deepEqual(errors, [])
    console.log(`Article edit observations (ms; no thresholds): ${JSON.stringify({ idle: idleEdit, inFlight: inFlightEdit, writes: writes.length })}`)
    const tab = name => page.getByRole('tab', { name, exact: true }).click()
    await tab('Details')
    const shared = page.locator('[data-editorial-form-path="shared.externalId"]').getByRole('textbox')
    const sharedSave = await holdUpdate()
    await shared.fill('shared-submitted')
    assert.equal((await timed(sharedSave.arrived)).scope, 'shared')
    await shared.fill('shared-pending')
    await tab('Story')
    await en.fill('New English')
    assert.equal(writes.length, 4)
    sharedSave.release()
    await saved()
    assert.equal(await en.inputValue(), 'New English')
    assert.equal((await read()).title, 'Pending B')
    assert.equal((await read('en')).title, 'New English')
    assert.equal((await read()).externalId, 'shared-pending')
    assert.equal((await read('en')).externalId, 'shared-pending')
    assert.equal(writes.length, 6)
    assert.deepEqual(errors, [])
    const singleton = '/api/admin/models/site-settings/singleton'
    const settings = url => url.pathname.startsWith('/api/admin/models/site-settings/documents/')
    await page.goto(origin + '/dashboard/site-settings?stage=draft')
    const site = page.locator('#field-siteName')
    await waitForTitle('Editorial fixture', site)
    const updates = []
    page.on('request', request => {
      if (request.method() === 'PATCH' && settings(new URL(request.url()))) updates.push(request.postDataJSON())
    })
    const pending = await holdUpdate(settings)
    await site.fill('Submitted settings')
    await timed(pending.arrived)
    await site.fill('New settings')
    await page.locator('#field-websiteLocales').fill('en,pl')
    pending.release()
    await saved()
    assert.equal(await site.inputValue(), 'New settings')
    const stored = (await request(singleton + '?stage=draft')).data.document
    assert.equal(stored.siteName, 'New settings')
    assert.equal(stored.websiteLocales, 'en,pl')
    assert.equal(updates.length, 2)
    assert.deepEqual(errors, [])
    const lost = latch()
    await page.route(settings, async route => {
      if (route.request().method() !== 'PATCH') return route.continue()
      const response = await route.fetch()
      assert(response.ok())
      await route.abort('failed')
      lost.release()
    })
    await site.fill('Unconfirmed settings')
    await timed(lost.promise)
    await button('Resolve conflict').waitFor()
    const committed = (await request(singleton + '?stage=draft')).data.document
    assert.equal(committed.version, stored.version + 1)
    assert.equal(committed.siteName, 'Unconfirmed settings')
    await button('Resolve conflict').click()
    await page.getByRole('dialog').waitFor()
    assert.equal(updates.length, 3)
    assert.deepEqual(errors, [])
    console.log('Eight acknowledged writes preserved later edits. One lost singleton response opened reconciliation without replay.')
  } finally { await browser.close() }
  process.exit(0)
}

if (process.env.AONIDA_SESSION_RACE_ONLY === '1') {
  try { await sessionRace() } finally { await browser.close() }
  process.exit(0)
}

try {
  await open()
  if (process.env.AONIDA_TAG_DROP_ONLY === '1') {
    const { verifyTagAssignment } = await import('./dashboard-tag-assignment.mjs')
    await verifyTagAssignment({ page, origin, ids, request })
    assert.deepEqual(errors, [])
    await browser.close()
    process.exit(0)
  }
  if (process.env.AONIDA_COMMENT_SELECTION_ONLY === '1') {
    const phrase = '1923'
    const text = 'In 1923 and again in 1923.'
    const baseline = await read()
    const seed = await request(endpoint, 'PATCH', {
      locale: 'pl', scope: 'localized', expectedVersion: baseline.version,
      data: { richContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } },
    })
    assert.equal(seed.status, 200)
    const source = await read()
    const block = source.richContent.content[0]
    const offset = text.lastIndexOf(phrase)
    const position = offset => ({ blockId: block.attrs.id, offset })
    const comments = endpoint + '/comments?stage=draft&locale=pl'
    const anchor = { scope: 'localized', locale: 'pl', path: ['richContent'], selection: {
      version: 1, sourceVersion: source.version, sourceUpdatedAt: source.updatedAt,
      start: position(offset), end: position(offset + phrase.length), quote: phrase,
      before: text.slice(0, offset), after: '.',
    } }
    const created = await request(comments, 'POST', {
      action: 'create', anchor, content: [{ type: 'text', text: 'Discuss the second year.' }],
    })
    assert.equal(created.data.ok, true, JSON.stringify(created.data))
    const thread = () => request(comments + '&view=thread&thread=' + created.data.threadId)
    const story = page.getByRole('tab', { name: 'Story', exact: true })
    const body = page.locator('[contenteditable=true][id$=".richContent"]')
    const highlight = body.locator('.bg-ui-bg-highlight')
    let prefix = ''
    const assertHighlight = async () => {
      await highlight.waitFor()
      assert.equal(await highlight.count(), 1)
      assert.equal(await highlight.textContent(), phrase)
      assert.equal(await highlight.evaluate(node => node.previousSibling?.textContent), prefix + text.slice(0, offset))
    }
    await open()
    await story.click()
    await assertHighlight()
    const insert = async addition => {
      await body.press('Control+Home')
      await page.keyboard.insertText(addition)
      prefix = addition + prefix
    }
    const assertPersisted = async version => {
      const current = await read()
      const { data } = await thread()
      assert.equal(current.version, version)
      assert.deepEqual(data.thread.anchor.selection.start, position(offset + prefix.length))
      assert.equal(data.thread.anchor.selection.sourceVersion, current.version)
      assert.equal(current.richContent.content[0].content[0].text, prefix + text)
    }

    const held = await holdUpdate()
    const second = page.waitForResponse(response => response.ok() && response.request().method() === 'PATCH' &&
      match(new URL(response.url())) && response.request().postDataJSON().data.richContent?.content[0].content[0].text === 'Second. First. ' + text)
    let lateThread
    try {
      await insert('First. ')
      const first = await timed(held.arrived)
      assert.equal(first.selectionMappings[0].selection.start.offset, offset + 'First. '.length)
      const posted = await request(comments, 'POST', { action: 'create', anchor,
        content: [{ type: 'text', text: 'Added between autosaves.' }],
      }, { 'x-aonida-fixture-reviewer': '1' })
      assert.equal(posted.data.ok, true)
      lateThread = posted.data.threadId
      const replied = await request(comments, 'POST', { action: 'reply', threadId: lateThread,
        content: [{ type: 'text', text: 'Keep this reply.' }],
      })
      assert.equal(replied.data.ok, true)
      await insert('Second. ')
      assert.equal((await read()).version, source.version)
    } finally { held.release() }
    await second
    await saved()
    await assertPersisted(source.version + 2)
    await assertHighlight()

    const serverResponse = latch()
    const loseResponse = async route => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      try {
        const response = await route.fetch()
        serverResponse.release(response.status())
        await route.abort('failed')
      } finally { await page.unroute(match, loseResponse) }
    }
    await page.route(match, loseResponse)
    await insert('Committed. ')
    assert.equal(await timed(serverResponse.promise), 200)
    await page.getByRole('alert').filter({ hasText: /result couldn’t be confirmed/i }).waitFor()
    await assertPersisted(source.version + 3)
    await open()
    await story.click()
    await assertHighlight()
    await assertPersisted(source.version + 3)
    const late = (await request(comments + '&view=replies&thread=' + lateThread)).data
    assert.equal(late.thread.root.author.id, 'user:fixture-reviewer')
    assert.equal(late.thread.detached, true)
    assert.equal(late.thread.anchor.selection, undefined)
    assert.equal(late.thread.originalQuote, phrase)
    assert.deepEqual(late.items.map(reply => reply.content), [[{ type: 'text', text: 'Keep this reply.' }]])
    assert.deepEqual(errors, [])
    console.log('Passed duplicate Rich Text selection mapping through queued autosaves, a lost response and a fresh reload.')
    await browser.close()
    process.exit(0)
  }
  if (process.env.AONIDA_LEASE_LIFECYCLE_ONLY === '1') {
    await waitForTitle('Original Polish')
    const baseline = await read()
    const clientId = crypto.randomUUID()
    const path = `${endpoint}/coordination`
    const coordinate = (action, extra = {}, locale = 'pl') => request(path, 'POST', { action, clientId, locale, ...extra })
    const acquire = async (leasePaths, locale = 'pl') => {
      let result
      for (let attempt = 0; attempt < 5; attempt++) {
        result = await coordinate('acquire', { paths: leasePaths }, locale)
        if (result.status !== 409 || result.data.error?.code !== 'REFERENCE_BUSY') return result
        await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 100))
      }
      return result
    }
    const paths = [['title']]
    const writes = []
    page.on('request', request => {
      if (request.method() === 'PATCH' && match(new URL(request.url()))) writes.push(request.postDataJSON())
    })
    for (const [index, value] of ['First held edit', 'Second held edit'].entries()) {
      const savedEdit = patchResponse(true)
      await title.fill(value)
      await savedEdit
      await saved()
      assert.equal((await read()).version, baseline.version + index + 1)
      assert.equal((await read()).title, value)
      const visible = await coordinate('sync')
      assert.equal(visible.status, 200)
      assert.deepEqual(visible.data.leases.map(({ path, mine, holder, fence }) => ({ path, mine, sameAccount: holder?.sameAccount, fence })),
        [{ path: ['title'], mine: false, sameAccount: true, fence: undefined }])
      assert.equal((await coordinate('acquire', { paths })).status, 409)
    }
    const richInput = page.locator('.tiptap[contenteditable="true"]').first()
    await richInput.waitFor()
    const richSave = patchResponse(true)
    await richInput.fill('Rich owner content')
    await richSave
    await saved()
    assert.equal(writes.length, 3)
    assert.deepEqual(writes[1].edit, writes[0].edit)
    assert.equal(writes[0].edit.releaseOnSave, undefined)
    const tab = await context.newPage()
    tab.setDefaultTimeout(10000)
    await tab.goto(page.url())
    await tab.getByText('You are editing this field in another tab.', { exact: true }).first().waitFor()
    await tab.close()
    const other = await browser.newContext({ viewport: { width: 390, height: 900 },
      extraHTTPHeaders: { 'x-fixture-session': 'second' } })
    const peer = await other.newPage()
    peer.setDefaultTimeout(10000)
    await peer.goto(page.url())
    await peer.getByText('Fixture is editing this field.', { exact: true }).first().waitFor()
    const locked = peer.locator('#field-title')
    assert.equal(await locked.isEditable(), false)
    assert.equal(await locked.inputValue(), 'Second held edit')
    await locked.focus()
    await peer.keyboard.press('Control+a')
    assert.equal(await locked.evaluate(input => input.selectionEnd - input.selectionStart), 'Second held edit'.length)
    const peerWrite = peer.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes(endpoint))
    await peer.locator('#field-slug').fill('peer-slug')
    assert.equal((await peerWrite).status(), 200)
    assert.equal((await read()).slug, 'peer-slug')
    assert.equal((await read()).title, 'Second held edit')
    assert.equal((await coordinate('acquire', { paths })).status, 409)
    const release = page.waitForResponse(response => new URL(response.url()).pathname === path &&
      response.request().postDataJSON()?.action === 'release' && response.ok())
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Articles', exact: true }).click()
    await release
    const refresh = peer.getByRole('button', { name: 'Check field access again' }).first()
    await refresh.focus()
    await peer.keyboard.press('Enter')
    await peer.waitForFunction(() => !document.querySelector('#field-title')?.readOnly)
    assert.equal(await locked.isEditable(), true)
    const slugLease = (await coordinate('sync')).data.leases.find(lease => lease.path.join('.') === 'slug')
    assert(slugLease?.expiresAt)
    await other.close()
    const afterClose = (await coordinate('sync')).data.leases.find(lease => lease.path.join('.') === 'slug')
    assert(!afterClose || Date.parse(afterClose.expiresAt) <= Date.parse(slugLease.expiresAt))
    const slugExpiry = slugLease.expiresAt
    const additionalPaths = [['richContent'], ['category'], ['featured'], ['seo', 'metaTitle']]
    const acquired = await acquire([...paths, ...additionalPaths])
    assert.equal(acquired.status, 200)
    const acquiredTitle = acquired.data.leases.find(lease => JSON.stringify(lease.path) === JSON.stringify(['title']))
    assert(acquiredTitle?.fence)
    assert(!Object.values(writes[0].edit.fences).includes(acquiredTitle.fence))
    const matrix = await browser.newContext({ viewport: { width: 390, height: 900 },
      extraHTTPHeaders: { 'x-fixture-session': 'second' } })
    const matrixPage = await matrix.newPage()
    matrixPage.setDefaultTimeout(10000)
    await matrixPage.goto(`${origin}/dashboard/articles/${ids.draft}?locale=all&stage=draft`)
    await matrixPage.getByText('Title', { exact: true }).waitFor()
    const localeTitles = matrixPage.locator('input[id^="field-translations."][id$=".title"]')
    await matrixPage.waitForFunction(() => document.querySelectorAll('input[id^="field-translations."][id$=".title"]').length === 2)
    const titles = new Map()
    for (const control of await localeTitles.all()) {
      const value = await control.inputValue()
      titles.set(value, await control.isEditable())
    }
    assert.equal(titles.get('Second held edit'), false)
    assert.equal(titles.get('Original English'), true)
    await matrix.close()
    await page.goto(`${origin}/dashboard/articles/${ids.draft}?locale=pl&stage=draft`)
    await page.locator('input[id="field-translations.l1.title"]').waitFor()
    await page.getByRole('tab', { name: 'Story', exact: true }).click()
    const lockedRichText = page.locator('.tiptap[contenteditable="false"]')
    await lockedRichText.waitFor()
    assert.match(await lockedRichText.innerText(), /Rich owner content/)
    assert.equal(await page.locator('[data-slot="rich-text-field"][data-readonly="true"] [contenteditable="true"]').count(), 0)
    await page.getByRole('tab', { name: 'Details', exact: true }).click()
    const sharedSwitch = page.locator('[id="field-shared.featured"]')
    await sharedSwitch.waitFor({ state: 'attached' })
    assert.equal(await sharedSwitch.isDisabled(), true)
    const categoryControl = page.locator('[id="field-shared.category"]')
    await categoryControl.waitFor({ state: 'attached' })
    assert.equal(await categoryControl.locator('button:enabled, input:enabled').count(), 0)
    const nestedLocked = page.locator('[id="field-translations.l1.seo.metaTitle"]')
    const nestedOpen = page.locator('[id="field-shared.seo.canonicalUrl"]')
    assert.equal(await nestedLocked.isEditable(), false)
    assert.equal(await nestedOpen.isEditable(), true)
    const releaseLocks = await coordinate('release', { paths: [...paths, ...additionalPaths],
      fences: Object.fromEntries(acquired.data.leases.map(lease => [lease.key, lease.fence]).filter(([, fence]) => fence)) })
    assert.equal(releaseLocks.status, 200)
    const remaining = (await coordinate('sync')).data.leases.filter(lease => !lease.mine)
    assert(remaining.every(lease => lease.path.join('.') === 'slug'))
    assert(remaining.every(lease => Date.parse(lease.expiresAt) <= Date.parse(slugExpiry)))
    assert.equal((await read('pl', 'published')).title, 'Original Polish')
    assert.deepEqual(errors, [])
    console.log('Passed autosave retention, PL/EN lease scopes, Rich Text, reference and shared switch lock controls.')
    await browser.close()
    process.exit(0)
  }
  await page.setViewportSize({ width: 390, height: 1000 })
  await page.goto(origin + '/dashboard/ui-playground')
  await page.getByRole('tab', { name: 'Patterns' }).click()
  const reorder = page.getByRole('list', { name: 'Reorderable fields', exact: true })
  const reorderIds = () => reorder.locator('li[data-reorder-index]').evaluateAll(rows => rows.map(row =>
    row.querySelector('[data-reorder-handle]')?.getAttribute('aria-label')?.replace(/^Reorder /, '').toLowerCase()))
  const commits = page.locator('[data-reorder-commits]')
  const categoryHandle = reorder.getByRole('button', { name: 'Reorder Category', exact: true })
  await categoryHandle.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Space')
  assert.deepEqual(await reorderIds(), ['category', 'title', 'summary'], 'Keyboard reorder should move C, A, B with stable IDs.')
  assert.equal(await commits.getAttribute('data-reorder-commits'), '1', 'A keyboard drop should invoke exactly one reorder callback.')
  const titleHandle = reorder.getByRole('button', { name: 'Reorder Title', exact: true })
  await titleHandle.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  assert.deepEqual(await reorderIds(), ['category', 'title', 'summary'], 'Escape should restore the original order.')
  assert.equal(await commits.getAttribute('data-reorder-commits'), '1', 'A cancelled keyboard reorder should not invoke the callback.')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Reorder Title', 'Cancel should restore focus to the handle.')
  const keyboardOrder = await reorderIds()
  await page.reload()
  await page.getByRole('tab', { name: 'Patterns' }).click()
  assert.deepEqual(await reorderIds(), ['title', 'summary', 'category'], 'Both inputs should start from the same order.')
  await reorder.evaluate(element => element.scrollIntoView({ block: 'center' }))
  const sourceBox = await categoryHandle.boundingBox()
  const targetBox = await titleHandle.locator('xpath=ancestor::li[@data-reorder-index]').boundingBox()
  assert(sourceBox && targetBox, 'Pointer reorder controls should be visible.')
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 4, { steps: 8 })
  await page.mouse.up()
  assert.deepEqual(await reorderIds(), keyboardOrder, 'Pointer and keyboard reorder should commit the same stable IDs.')
  assert.equal(await commits.getAttribute('data-reorder-commits'), '1', 'A pointer drop should invoke exactly one reorder callback.')
  const dropSource = page.getByRole('button', { name: 'Selected records', exact: true })
  const virtualSource = page.getByRole('list', { name: 'Selected records', exact: true })
  await dropSource.focus()
  await page.keyboard.press('Space')
  await virtualSource.evaluate(element => { element.scrollTop = element.scrollHeight })
  await page.waitForFunction(() => document.querySelector('[aria-posinset="100"]') !== null)
  assert.equal(await dropSource.getAttribute('aria-pressed'), 'true', 'Scrolling recycled virtual rows must keep the original drag source active.')
  assert.match(await page.locator('[role="status"]').last().innerText(), /Picked up 2/,
    'A recycled virtual row must not replace the two captured source identities.')
  await page.keyboard.press('Escape')
  assert.match(await page.locator('[role="status"]').last().innerText(), /cancelled/i, 'Cancelling after virtual scrolling should end the original source gesture.')
  const nestedTarget = dropSource.locator('xpath=../../aside')
  const targetButton = nestedTarget.getByRole('button', { name: /Read later/ })
  await targetButton.click()
  await page.getByRole('button', { name: 'Reject drop', exact: true }).click()
  await dropSource.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  assert.match(await page.locator('[role="status"]').last().innerText(), /unavailable/i, 'A rejected destination should announce its reason.')
  await page.keyboard.press('Enter')
  assert.equal(await targetButton.innerText(), 'Read later (0)', 'A rejected drop must not mutate the target.')
  await page.getByRole('button', { name: 'Allow drop', exact: true }).click()
  await page.getByRole('button', { name: 'Fail commit', exact: true }).click()
  await dropSource.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[role="status"]')].some(element => element.textContent?.includes('change failed')))
  assert.equal(await targetButton.innerText(), 'Read later (0)', 'A failed owning mutation must not display a successful effect.')
  await page.getByRole('button', { name: 'Allow commit', exact: true }).click()
  await targetButton.click()
  await dropSource.scrollIntoViewIfNeeded()
  const sourceBounds = await dropSource.boundingBox()
  const targetBounds = await nestedTarget.boundingBox()
  assert(sourceBounds && targetBounds, 'Touch source and nested target should be visible.')
  const touch = await context.newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1,
    x: sourceBounds.x + sourceBounds.width / 2, y: sourceBounds.y + sourceBounds.height / 2 }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1,
    x: targetBounds.x + targetBounds.width / 2, y: targetBounds.y + 12 }] })
  await page.waitForTimeout(650)
  assert.equal(await nestedTarget.getByRole('button', { name: /Read later/ }).getAttribute('aria-expanded'), 'true',
    'A collapsed nested destination should expand after a delayed touch hover.')
  await nestedTarget.evaluate(element => {
    const scrollFixture = document.createElement('ul')
    scrollFixture.dataset.testNestedScrollContent = 'true'
    for (let index = 0; index < 24; index++) {
      const item = document.createElement('li')
      item.textContent = `Nested target ${index + 1}`
      scrollFixture.append(item)
    }
    element.firstElementChild?.append(scrollFixture)
  })
  const expandedBounds = await nestedTarget.boundingBox()
  assert(expandedBounds, 'The expanded target should have visible bounds.')
  const edgeY = expandedBounds.y + expandedBounds.height - 2
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1,
    x: targetBounds.x + targetBounds.width / 2, y: edgeY }] })
  await nestedTarget.evaluate(async element => {
    const deadline = Date.now() + 2500
    while (element.scrollTop <= 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25))
  })
  const nestedScroll = await nestedTarget.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight,
    client: element.clientHeight, text: element.innerText, expanded: element.querySelector('button')?.getAttribute('aria-expanded'),
    bounds: element.getBoundingClientRect().toJSON(), viewport: innerHeight }))
  assert(nestedScroll.top > 0, `Dragging near the nested sidebar edge should scroll the nested container. ${JSON.stringify(nestedScroll)}`)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.getByRole('status').filter({ hasText: 'Changes applied.' }).waitFor()
  assert.equal(await nestedTarget.getByRole('button', { name: 'Read later (2)', exact: true }).count(), 1,
    'Touch drop should keep and apply all selected record identities.')
  await touch.detach()
  console.log('Passed keyboard, pointer, touch, nested edge scrolling, delayed expansion, cancellation, focus and callback checks.')
  if (process.env.AONIDA_REORDER_ONLY === '1' || process.env.AONIDA_DROP_ONLY === '1') {
    await page.goto(`${origin}/dashboard/media?collection=assets`)
    await button('Upload files').click()
    const queueFile = await page.evaluate(async id => {
      const response = await fetch(`/api/admin/models/assets/assets/${id}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      return btoa(String.fromCharCode(...bytes))
    }, ids.media)
    const queueUpload = page.waitForResponse(response => response.request().method() === 'POST' && (
      response.url().includes('/api/admin/models/assets/assets?') || response.url().includes('/api/admin/media/upload-intents/assets/') && response.url().endsWith('/finalize')))
    await page.getByRole('region', { name: 'Upload files', exact: true }).evaluate((element, base64) => {
      const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], 'queue-drop.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    }, queueFile)
    const queueResponse = await queueUpload
    assert([200, 201].includes(queueResponse.status()), 'A file drop should register the uploaded asset.')
    await page.getByRole('status').filter({ hasText: '1 of 1 uploaded' }).waitFor()
    await page.getByText('Complete', { exact: true }).waitFor()
    console.log('Passed upload queue file drop alongside reorder interactions.')
    await browser.close()
    process.exit(0)
  }
  await open()
  const tagName = `browser-undo-${Date.now()}`
  const tagEndpoint = '/api/admin/management/v1/tags'
  const createdTag = await request(tagEndpoint, 'POST', { action: 'create', name: tagName, color: '#2563eb' })
  assert.equal(createdTag.status, 200, 'The regression tag should be created through the management API.')
  const tagId = createdTag.data.tags[0]?.id
  assert(tagId, 'The management API should return the created tag.')
  undoTestTagId = tagId
  await button('Resource tags').click()
  const tagDialog = page.getByRole('dialog', { name: 'Resource tags', exact: true })
  await tagDialog.getByText(tagName, { exact: true }).locator('..').getByRole('checkbox').check()
  let droppedAssignmentResponse = false
  let retriedAssignment = false
  const assignmentRequests = []
  await page.route('**/api/admin/management/v1/tags', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    const body = route.request().postDataJSON()
    if (body.action !== 'assign') return route.continue()
    assignmentRequests.push(body)
    if (droppedAssignmentResponse) {
      retriedAssignment = true
      return route.continue()
    }
    droppedAssignmentResponse = true
    await route.fetch()
    await route.abort('failed')
  })
  const assignedTag = page.waitForResponse(response => response.url().includes(tagEndpoint) &&
    response.request().method() === 'POST' && response.request().postDataJSON().action === 'assign' && response.ok())
  const alertCountBeforeAssign = await page.getByRole('alert').count()
  const firstAssignmentRequest = page.waitForRequest(request => request.url().includes(tagEndpoint) &&
    request.method() === 'POST' && request.postDataJSON()?.action === 'assign')
  await tagDialog.getByRole('button', { name: 'Assign tags', exact: true }).click()
  const failedAssignment = await firstAssignmentRequest
  await page.waitForFunction(previous => document.querySelectorAll('[role="alert"]').length > previous, alertCountBeforeAssign)
  const firstRequestId = failedAssignment.postDataJSON()?.requestId
  assert(firstRequestId, 'The first assignment request should have an idempotency key.')
  await tagDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await button('Resource tags').click()
  const reopenedTagDialog = page.getByRole('dialog', { name: 'Resource tags', exact: true })
  await reopenedTagDialog.getByText(tagName, { exact: true }).locator('..').getByRole('checkbox').check()
  await reopenedTagDialog.getByRole('button', { name: 'Assign tags', exact: true }).click()
  const assignmentResponse = await assignedTag
  await page.unroute('**/api/admin/management/v1/tags')
  const assignment = await assignmentResponse.json()
  assert(retriedAssignment, 'The UI should retry after the first assignment response is lost.')
  assert.equal(assignmentRequests.length, 2, 'The UI should send one retry after losing the first response.')
  assert.equal(assignmentRequests[1].requestId, firstRequestId, 'The retry after reopening should reuse its request ID.')
  assert(assignment.undo?.receipt, 'A single new assignment should return an Undo receipt.')
  await button('Undo').click()
  await page.getByText('Tag assignments undone.', { exact: true }).waitFor()
  const afterUndo = await request(tagEndpoint, 'POST', { action: 'assigned', model: 'articles', documentIds: [ids.draft], locale: 'pl' })
  assert.equal(afterUndo.status, 200)
  assert.equal(afterUndo.data.assignments[ids.draft]?.includes(tagId), false, 'Undo should remove the assignment created by the UI.')
  const deletedTag = await request(tagEndpoint, 'POST', { action: 'delete', id: tagId })
  assert.equal(deletedTag.status, 200, 'The regression tag should be removed after the Undo check.')
  undoTestTagId = undefined
  console.log('Passed single-tag assignment and Dashboard Undo receipt flow.')

  const mediaUsage = page.getByRole('region', { name: 'Used in documents' })
  const findUsage = async target => {
    await mediaUsage.getByRole('listitem').first().waitFor()
    if (!await target.count()) {
      await mediaUsage.getByRole('button', { name: 'Next', exact: true }).click()
      await target.waitFor()
    }
    return target
  }
  const followUsage = async (name, id, locale, stage, tab, target) => {
    const link = await findUsage(mediaUsage.getByRole('link', { name }))
    await link.press('Enter')
    await page.waitForURL(url => url.pathname === `/dashboard/articles/${id}` &&
      url.searchParams.get('locale') === locale && url.searchParams.get('stage') === stage)
    await page.getByRole('tab', { name: tab, exact: true, selected: true }).waitFor()
    await page.locator(`${target}[data-editorial-media-id="${ids.media}"]:focus-within`).waitFor()
    await page.goBack()
    await page.waitForURL(url => url.pathname === mediaRoute)
    await link.and(page.locator(':focus')).waitFor()
  }
  await page.goto(`${origin}${mediaRoute}`)
  await followUsage(/EN · Draft · richContent\{first-image\}$/, ids.story, 'en', 'draft', 'Story',
    '[data-editorial-node="first-image"]')
  await followUsage(/EN · Draft · richContent\{second-image\}$/, ids.story, 'en', 'draft', 'Story',
    '[data-editorial-node="second-image"]')
  await followUsage(/PL · Published · illustration$/, ids.draft, 'pl', 'published', 'Details',
    `[data-editorial-field='["pl","illustration"]']`)
  const storyEndpoint = `/api/admin/models/articles/documents/${ids.story}`
  const storyUrl = `${storyEndpoint}?locale=en&stage=draft`
  const secondImageUse = /EN · Draft · richContent\{second-image\}$/
  const staleLink = await page.getByRole('link', { name: secondImageUse }).getAttribute('href')
  assert(staleLink, 'The occurrence link should have a destination.')
  await followUsage(/PL · Draft · richContent\{second-image\}$/, ids.story, 'pl', 'draft', 'Story',
    '[data-editorial-node="second-image"]')
  const baselineStory = (await request(storyUrl)).data.document
  const reversedContent = { ...baselineStory.richContent, content: [...baselineStory.richContent.content].reverse() }
  const reordered = await request(storyEndpoint, 'PATCH', {
    locale: 'en', expectedVersion: baselineStory.version, data: { richContent: reversedContent },
  })
  assert.equal(reordered.status, 200)
  await page.goto(`${origin}${mediaRoute}`)
  await followUsage(secondImageUse, ids.story, 'en', 'draft', 'Story', '[data-editorial-node="second-image"]')
  const afterReorder = (await request(storyUrl)).data.document
  const removed = await request(storyEndpoint, 'PATCH', {
    locale: 'en', expectedVersion: afterReorder.version,
    data: { richContent: { ...reversedContent, content: reversedContent.content.filter(node => node.attrs.id !== 'second-image') } },
  })
  assert.equal(removed.status, 200)
  const beforeHistoricalRead = (await request(storyUrl)).data.document
  await page.goto(new URL(staleLink, origin).href)
  await page.getByText('This field isn’t available in the current view.', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-editorial-node="first-image"]:focus-within').count(), 0)
  await page.goto(`${origin}${mediaRoute}`)
  const historicalUse = page.getByRole('listitem')
    .filter({ hasText: /EN · Revision/ })
    .filter({ has: page.getByText('richContent{second-image}', { exact: true }) }).first()
  await findUsage(historicalUse)
  await historicalUse.getByRole('button', { name: /Revision/ }).click()
  await historicalUse.getByText(/Read-only version/).waitFor()
  assert.deepEqual((await request(storyUrl)).data.document, beforeHistoricalRead)
  console.log('Passed media usage navigation to the second draft image and the published illustration.')

  await page.goto(`${origin}/dashboard/media?collection=assets`)
  await button('Upload files').click()
  const queueFile = await page.evaluate(async id => {
    const response = await fetch(`/api/admin/models/assets/assets/${id}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    return btoa(String.fromCharCode(...bytes))
  }, ids.media)
  const queueUpload = page.waitForResponse(response => response.request().method() === 'POST' && (
    response.url().includes('/api/admin/models/assets/assets?') || response.url().includes('/api/admin/media/upload-intents/assets/') && response.url().endsWith('/finalize')))
  await page.getByLabel('Choose files to upload').setInputFiles({ name: 'queue-upload.png', mimeType: 'image/png', buffer: Buffer.from(queueFile, 'base64') })
  const queueResponse = await queueUpload
  assert([200, 201].includes(queueResponse.status()), 'The upload queue should register the uploaded asset.')
  await page.getByRole('status').filter({ hasText: '1 of 1 uploaded' }).waitFor()
  await page.getByText('Complete', { exact: true }).waitFor()
  await button('Done').click()
  console.log('Passed native upload queue transfer and completion state')

  await page.goto(`${origin}${mediaRoute}`)
  await button('Edit image').click()
  const savedRendition = page.waitForResponse(response => response.url().includes(`/media/assets/${ids.media}/renditions`) && response.request().method() === 'POST')
  await button('Save as rendition').click()
  const renditionResponse = await savedRendition
  assert.equal(renditionResponse.status(), 201, 'The image editor should persist a verified rendition.')
  await button('Cancel').click()
  await page.getByText('Derived versions', { exact: true }).waitFor()
  const renditionLinks = page.getByRole('link', { name: 'Download', exact: true })
  await renditionLinks.first().waitFor()
  assert(await renditionLinks.count() > 0, 'Asset Details should expose saved renditions.')
  const renditionURL = await renditionLinks.first().getAttribute('href')
  assert(renditionURL)
  const renditionBinary = await page.evaluate(async url => {
    const response = await fetch(url)
    return { status: response.status, type: response.headers.get('content-type'), size: (await response.arrayBuffer()).byteLength }
  }, renditionURL)
  assert.equal(renditionBinary.status, 200)
  assert.equal(renditionBinary.type, 'image/png')
  assert(renditionBinary.size > 0)
  console.log('Passed browser image processing, rendition persistence and delivery')

  const videoFixture = await page.evaluate(async () => new Promise((resolve, reject) => {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 64; canvas.height = 48
      const context = canvas.getContext('2d')
      if (!context || !('MediaRecorder' in window) || !MediaRecorder.isTypeSupported('video/webm;codecs=vp8')) throw new Error('This browser cannot create a VP8 WebM test fixture.')
      const stream = canvas.captureStream(12)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
      const chunks = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = () => reject(new Error('Could not create the video test fixture.'))
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop())
        const blob = new Blob(chunks, { type: 'video/webm' })
        const data = await new Promise((done, fail) => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.onerror = fail; reader.readAsDataURL(blob) })
        resolve({ type: blob.type, data: String(data).split(',')[1] })
      }
      recorder.start()
      let frame = 0
      const interval = setInterval(() => { context.fillStyle = frame++ % 2 ? '#f00' : '#00f'; context.fillRect(0, 0, canvas.width, canvas.height) }, 100)
      setTimeout(() => { clearInterval(interval); recorder.stop() }, 1400)
    } catch (error) { reject(error) }
  }))
  const videoUpload = await page.evaluate(async ({ type, data }) => {
    const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0))
    const response = await fetch('/api/admin/models/assets/assets?filename=browser-fixture.webm&kind=video', { method: 'POST', headers: { 'content-type': type }, body: bytes })
    return { status: response.status, data: await response.json() }
  }, videoFixture)
  assert.equal(videoUpload.status, 201, 'The fixture video should upload through native CMS transport.')
  const videoId = videoUpload.data.document.id
  await page.goto(`${origin}/dashboard/media/assets~${videoId}`)
  await button('Edit video').click()
  const videoTimeline = page.getByRole('group', { name: 'Seek through media' })
  await videoTimeline.locator('img').first().waitFor({ timeout: 15000 })
  assert(await videoTimeline.locator('img').count() > 0, 'The video editor should show decoded filmstrip previews.')
  await button('Preview').click()
  const videoCountBeforeAmbient = await page.locator('video').count()
  await button('Ambient mode').click()
  assert.equal(await button('Ambient mode').getAttribute('aria-pressed'), 'true', 'Ambient Mode should toggle presentation without changing media output.')
  assert.equal(await page.locator('video[data-ambient-layer]').count(), 1, 'Ambient Mode should add one presentation-only media layer.')
  assert.equal(await page.locator('video').count(), videoCountBeforeAmbient + 1, 'Ambient Mode should leave all existing source videos in place.')
  const ambientLayer = page.locator('video[data-ambient-layer]')
  assert.equal(await ambientLayer.getAttribute('aria-hidden'), 'true', 'The decorative video should be hidden from assistive technology.')
  assert.equal(await ambientLayer.evaluate(element => element.tabIndex), -1, 'The decorative video should not enter keyboard navigation.')
  assert.equal(await ambientLayer.evaluate(element => element.muted), true, 'The decorative video should not create a second audio track.')
  const ambientStyles = await page.locator('video').evaluateAll(elements => elements.map(element => ({ transform: element.style.transform, classes: element.className, ambient: element.hasAttribute('data-ambient-layer') })))
  assert(ambientStyles.some(style => /scale\(0?\.88\)/.test(style.transform)) && ambientStyles.some(style => style.classes.includes('blur-[28px]')), `Ambient Mode should scale the source and blur a synchronized visual layer: ${JSON.stringify(ambientStyles)}`)
  const changedSourceURL = await page.locator('video').evaluateAll(async elements => {
    const source = elements.find(video => /scale\(0?\.88\)/.test(video.style.transform))
    if (!source) throw new Error('Ambient source video is missing.')
    const original = source.src
    const bytes = await fetch(source.currentSrc).then(response => response.blob())
    const next = URL.createObjectURL(bytes)
    source.src = next
    source.load()
    return { next, original }
  })
  await page.waitForFunction(() => {
    const layer = document.querySelector('video[data-ambient-layer]')
    const source = [...document.querySelectorAll('video')].find(video => /scale\(0?\.88\)/.test(video.style.transform))
    return Boolean(layer && source?.currentSrc && layer.currentSrc === source.currentSrc)
  })
  await page.locator('video').evaluateAll(async elements => { const source = elements.find(video => /scale\(0?\.88\)/.test(video.style.transform)); if (!source) throw new Error('Ambient source video is missing.'); source.muted = true; await source.play() })
  await page.waitForFunction(() => { const glow = document.querySelector('video[data-ambient-layer]'); const source = [...document.querySelectorAll('video')].find(video => /scale\(0?\.88\)/.test(video.style.transform)); return Boolean(glow && source && !glow.paused && !source.paused) })
  await page.locator('video').evaluateAll(elements => { const source = elements.find(video => /scale\(0?\.88\)/.test(video.style.transform)); source?.pause() })
  await page.waitForFunction(() => { const glow = document.querySelector('video[data-ambient-layer]'); const source = [...document.querySelectorAll('video')].find(video => /scale\(0?\.88\)/.test(video.style.transform)); return Boolean(glow && source && glow.paused && source.paused) })
  await button('Ambient mode').click()
  assert.equal(await page.locator('video[data-ambient-layer]').count(), 0, 'Disabling Ambient Mode should release its visual media layer.')
  assert.equal(await page.locator('video').count(), videoCountBeforeAmbient, 'Disabling Ambient Mode should preserve the existing video elements.')
  await page.locator('video').evaluateAll((elements, urls) => {
    const source = elements.find(video => /scale\(0?\.88\)/.test(video.style.transform))
    if (source) { source.src = urls.original; source.load() }
    URL.revokeObjectURL(urls.next)
  }, changedSourceURL)
  await button('Ambient mode').click()
  page.setDefaultTimeout(45000)
  const savedVideoRendition = page.waitForResponse(response => response.url().includes(`/media/assets/${videoId}/renditions`) && response.request().method() === 'POST', { timeout: 45000 })
  await button('Export selected range').click()
  const videoRenditionResponse = await savedVideoRendition
  assert.equal(videoRenditionResponse.status(), 201, 'The video editor should persist an encoded, verified rendition.')
  const videoRenditions = await request(`/api/admin/management/v1/media/assets/${videoId}/renditions`)
  const videoRendition = videoRenditions.data.renditions[0]
  assert(videoRendition?.file.size > 0 && videoRendition.file.contentType === 'video/webm')
  const videoOutput = await page.evaluate(async ({ id, renditionId }) => {
    const response = await fetch(`/api/admin/models/assets/assets/${id}?rendition=${encodeURIComponent(renditionId)}`)
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const video = document.createElement('video'); video.src = url
    await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject })
    URL.revokeObjectURL(url)
    return { status: response.status, type: blob.type, size: blob.size, duration: video.duration, width: video.videoWidth, height: video.videoHeight }
  }, { id: videoId, renditionId: videoRendition.renditionId })
  assert.equal(videoOutput.status, 200); assert.equal(videoOutput.type, 'video/webm')
  assert(videoOutput.size > 0 && videoOutput.duration > 0 && videoOutput.duration <= 1.5 && videoOutput.width === 64 && videoOutput.height === 48)
  console.log('Passed browser video trim, WebCodecs export, rendition persistence and verification')

  const audioFixture = await page.evaluate(() => {
    const sampleRate = 8000, frames = 8000, dataBytes = frames * 2
    const bytes = new Uint8Array(44 + dataBytes)
    const view = new DataView(bytes.buffer)
    const text = (offset, value) => { for (let index = 0; index < value.length; index++) bytes[offset + index] = value.charCodeAt(index) }
    text(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); text(8, 'WAVE'); text(12, 'fmt ')
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    text(36, 'data'); view.setUint32(40, dataBytes, true)
    for (let frame = 0; frame < frames; frame++) view.setInt16(44 + frame * 2, Math.sin(frame / sampleRate * Math.PI * 2 * 440) * 12000, true)
    return btoa(String.fromCharCode(...bytes))
  })
  const audioUpload = await page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0))
    const response = await fetch('/api/admin/models/assets/assets?filename=browser-fixture.wav&kind=audio', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: bytes })
    return { status: response.status, data: await response.json() }
  }, audioFixture)
  assert.equal(audioUpload.status, 201, 'The fixture audio should upload through native CMS transport.')
  const audioId = audioUpload.data.document.id
  await page.goto(`${origin}/dashboard/media/assets~${audioId}`)
  await button('Edit audio').click()
  const audioTimeline = page.getByRole('group', { name: 'Seek through media' })
  const waveformBars = audioTimeline.locator('div.absolute.inset-1 span')
  await waveformBars.nth(15).waitFor({ timeout: 15000 })
  assert(await waveformBars.count() >= 16, 'The audio editor should show a decoded waveform.')
  const savedAudioRendition = page.waitForResponse(response => response.url().includes(`/media/assets/${audioId}/renditions`) && response.request().method() === 'POST', { timeout: 45000 })
  await button('Export selected range').click()
  const audioRenditionResponse = await savedAudioRendition
  if (!audioRenditionResponse.ok()) console.error('Audio rendition response:', await audioRenditionResponse.text())
  assert.equal(audioRenditionResponse.status(), 201, 'The audio editor should persist an encoded, verified rendition.')
  const audioRenditions = await request(`/api/admin/management/v1/media/assets/${audioId}/renditions`)
  const audioRendition = audioRenditions.data.renditions[0]
  assert(audioRendition?.file.size > 44 && audioRendition.file.contentType === 'audio/wav')
  const audioOutput = await page.evaluate(async ({ id, renditionId }) => {
    const response = await fetch(`/api/admin/models/assets/assets/${id}?rendition=${encodeURIComponent(renditionId)}`)
    const bytes = await response.arrayBuffer()
    const context = new AudioContext()
    const decoded = await context.decodeAudioData(bytes.slice(0))
    await context.close()
    return { status: response.status, type: response.headers.get('content-type'), size: bytes.byteLength, duration: decoded.duration, channels: decoded.numberOfChannels }
  }, { id: audioId, renditionId: audioRendition.renditionId })
  assert.equal(audioOutput.status, 200); assert.equal(audioOutput.type, 'audio/wav')
  assert(audioOutput.size > 44 && audioOutput.duration > .9 && audioOutput.duration <= 1.1 && audioOutput.channels === 1)
  console.log('Passed browser audio trim, WebCodecs export, rendition persistence and verification')
  page.setDefaultTimeout(7500)
  if (process.env.AONIDA_DASHBOARD_MEDIA_ONLY === '1') {
    assert.deepEqual(errors, [], 'The browser media scenarios should not produce uncaught application errors.')
    console.log('Dashboard media browser acceptance passed: image, video, audio, Ambient Mode, rendition persistence, delivery, and cleanup.')
    await browser.close()
    process.exit(0)
  }

  {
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
    // A fast local read can finish before the refresh indicator is painted.
    const refreshed = page.waitForResponse(response =>
      match(new URL(response.url())) && response.request().method() === 'GET' && response.ok())
    const restoreTitle = patchResponse(true)
    await localizedTitle.fill('Utility recovery')
    await restoreTitle
    await saved()
    await page.getByRole('tab', { name: 'Story', exact: true }).click()
    const refreshedDocument = page.getByText(/Refreshing the saved document/)
    await refreshed
    await refreshedDocument.waitFor({ state: 'hidden' })
    await localizedTitle.evaluate(element => element.focus())
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Original Polish')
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
    await page.getByRole('tab', { name: 'Story', exact: true }).click()
    await localizedTitle.fill('Original Polish')
    await excerpt.fill('Fixture excerpt')
    await saved()
    await page.getByRole('tab', { name: 'Details', exact: true }).click()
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
  }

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
  await page.getByRole('alert').filter({ hasText: /result couldn’t be confirmed/i }).waitFor()
  await pickPerspective('Published')
  const keepEditing = button('Keep editing')
  await keepEditing.waitFor()
  assert.equal(new URL(page.url()).searchParams.get('stage'), 'draft')
  assert.equal(await title.inputValue(), 'Unsaved after failure')
  assert.equal((await read()).title, 'Original Polish')
  await keepEditing.click()
  await stopFailure()
  const retried = page.waitForResponse(response => response.request().method() === 'PATCH' && response.ok())
  await button('Resolve conflict').click()
  await page.locator('[aria-label^="Resolution for"]').first().click()
  await page.getByRole('option', { name: 'Keep my value' }).click()
  await button('Apply resolution').click()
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
  await pickPerspective('Published')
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
  await pickPerspective('All content')
  await timed(staleArrived.promise)
  await pickPerspective('Published')
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original English')
  sendStale.release()
  await timed(staleDone.promise)
  await page.unroute(staleMatch, holdRead)
  assert.equal(await title.inputValue(), 'Original English')

  await pickPerspective('All content')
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
  controlledConflict = true
  const conflict = page.waitForResponse(response => response.request().method() === 'PATCH' && response.status() === 409)
  await title.fill('Keep local conflicting text')
  await conflict
  await page.getByRole('status').filter({ hasText: /version conflict/i }).waitFor()
  controlledConflict = false
  await screenshot('conflict-light')
  await pickPerspective('Published')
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
  await page.getByRole('button', { name: 'categories', exact: true }).click()
  const categoryPicker = page.getByRole('dialog', { name: /categories/i })
  const categoryNode = categoryPicker.getByRole('row', { name: /Browser category/ })
  await categoryNode.click()
  await categoryNode.focus()
  await page.keyboard.press('Space')
  await page.waitForFunction(() => document.querySelector('[role="dialog"] [role="row"][aria-selected="true"]') !== null)
  await categoryPicker.getByRole('button', { name: 'Confirm', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Other document', exact: true }).click()
  await button('Remove media').click()
  await button('Choose media').click()
  const mediaDialog = page.getByRole('dialog', { name: 'Select media' })
  await mediaDialog.getByRole('checkbox', { name: 'Select browser-fixture.png' }).focus()
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const activeInsidePicker = await mediaDialog.evaluate(element => element.contains(document.activeElement))
    if (!activeInsidePicker) console.log('Media picker focus escaped at tab', i + 1, JSON.stringify(await page.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label'), text: document.activeElement?.textContent?.slice(0, 100) }))))
    assert(activeInsidePicker, 'Focus escaped the media picker.')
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
  const restoreRevision = page.waitForResponse(response => response.request().method() === 'POST' &&
    response.url().includes(`${endpoint}/revisions/`) && response.url().endsWith('/restore'))
  await page.getByRole('alertdialog', { name: 'Restore revision as draft?' }).getByRole('button', { name: 'Restore revision', exact: true }).click()
  assert.equal((await restoreRevision).status(), 200)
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

  await pickPerspective('Published')
  await page.waitForURL(/stage=published/)
  await waitForTitle('Original Polish')
  assert(await title.isDisabled())
  assert.equal(await button('Add item').count(), 0)
  assert.equal(await button('Remove media').count(), 0)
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
  assert.equal(await publishedPerspective().count(), 0)
  assert(darkContrast >= 4.5)
  const outlineTrigger = button('Outline')
  await outlineTrigger.focus()
  await page.keyboard.press('Enter')
  const outlineDialog = page.getByRole('dialog', { name: 'Outline', exact: true })
  await outlineDialog.waitFor()
  await page.keyboard.press('Escape')
  await outlineDialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Outline')
  console.log('Representative contrast ratios', { lightContrast, darkContrast })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(origin + '/dashboard/ui-playground')
  await page.getByRole('tab', { name: 'Patterns' }).click()
  const demo = page.getByRole('heading', { name: 'Global header', exact: true }).locator('..')
  const demoPublished = demo.getByRole('radio', { name: 'Published', exact: true })
  await demoPublished.focus()
  await page.keyboard.press('Space')
  assert.equal(await demoPublished.getAttribute('aria-checked'), 'true')
  assert(await contrast(demoPublished) >= 4.5)
  const localeTrigger = demo.getByRole('combobox', { name: /Content locale:/ })
  await localeTrigger.focus()
  await page.keyboard.press('Enter')
  const languageMenu = page.getByRole('listbox')
  await languageMenu.getByRole('option', { name: /English/ }).waitFor()
  await screenshot('playground-header-dark-narrow')
  await page.keyboard.press('Escape')
  await languageMenu.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Content locale:'))
  assert.equal(await demoPublished.getAttribute('aria-checked'), 'true')

  const nativeRoutes = [
    '/dashboard/inbox', '/dashboard/content-calendar', '/dashboard/releases',
    '/dashboard/extensions/example/reference', '/dashboard/settings', '/dashboard/settings/jobs',
    '/dashboard/settings/schedules', '/dashboard/settings/scheduling', '/dashboard/settings/publication-schedules',
    '/dashboard/settings/access/teams', '/dashboard/settings/access/api-keys', '/dashboard/access-management',
  ]
  for (const path of nativeRoutes) {
    const response = await page.goto(origin + path)
    assert.equal(response?.status(), 200, `Native Dashboard route failed to mount: ${path}`)
    const heading = page.locator('h1, h2').first()
    await heading.waitFor({ state: 'visible' })
    const headingText = (await heading.textContent())?.trim()
    assert(headingText && !/not found|unavailable/i.test(headingText), `Native Dashboard route did not resolve: ${path} (${headingText})`)
  }

  await open()
  await waitForTitle('Original Polish')
  assert.equal(await title.inputValue(), 'Original Polish', 'The authenticated marker must be visible before session rejection.')
  const unrelatedPreference = 'browser-test-unrelated-preference'
  await page.evaluate(key => localStorage.setItem(key, 'keep'), unrelatedPreference)
  const rejectBootstrap = route => route.fulfill({
    status: 401,
    json: { error: { code: 'UNAUTHENTICATED', message: 'Session is no longer valid.' } },
  })
  expectedBootstrap401ConsoleErrors++
  await page.route('**/api/admin/bootstrap', rejectBootstrap)
  rejectingBootstrap = true
  try {
    const rejected = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/admin/bootstrap' && response.status() === 401)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    assert.equal((await rejected).status(), 401)
    await title.waitFor({ state: 'hidden' })
    assert.equal(await title.count(), 0, 'Confirmed authentication rejection must remove the prior account view.')
    assert.equal(await page.evaluate(key => localStorage.getItem(key), unrelatedPreference), 'keep',
      'Authentication cleanup must not wipe unrelated origin preferences.')
  } finally {
    rejectingBootstrap = false
    expectedBootstrap401ConsoleErrors = 0
    await page.unroute('**/api/admin/bootstrap', rejectBootstrap)
  }

  const secondTab = await context.newPage()
  try {
    await secondTab.goto(`${origin}/dashboard/media?collection=assets`)
    await secondTab.goto(`${origin}${route}?locale=pl&stage=draft`)
    const secondTitle = secondTab.locator('[id^="field-translations.l"][id$=".title"]')
    await waitForTitle('Original Polish', secondTitle)
    await secondTab.route('**/api/admin/bootstrap', rejectBootstrap)
    const waitForRejection = () => secondTab.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/admin/bootstrap' && response.status() === 401)
    const rejectedOnResume = waitForRejection()
    await secondTab.evaluate(() => window.dispatchEvent(new Event('focus')))
    assert.equal((await rejectedOnResume).status(), 401)
    await secondTitle.waitFor({ state: 'hidden' })
    assert.equal(await secondTitle.count(), 0, 'Confirmed rejection in a second tab must remove its prior account view.')

    await secondTab.goBack()
    await secondTab.waitForURL(url => url.pathname === '/dashboard/media')
    const rejectedOnReturn = waitForRejection()
    await secondTab.goForward()
    await secondTab.waitForURL(url => url.pathname === route)
    await rejectedOnReturn
    await secondTitle.waitFor({ state: 'hidden' })
    assert.equal(await secondTitle.count(), 0,
      'Back and forward navigation must not restore the rejected account marker.')
    await secondTab.unroute('**/api/admin/bootstrap', rejectBootstrap)
  } finally {
    await secondTab.close()
  }

  assert.deepEqual(errors, [])
  assert.deepEqual(consoleErrors, [])
  assert.deepEqual(failedResponses, [])
  console.log('Browser regression passed: save queue, rejected saves, context switches, version conflict, localization, missing translation, nested form persistence, relationships, stable IDs, revision restore, auth rejection cleanup and second-tab history restoration.')
} catch (error) {
  console.error(page.url())
  console.error('Page errors:', errors)
  console.error('Console errors:', consoleErrors)
  console.error('Forbidden responses:', forbiddenResponses)
  console.error('Server failures:', failedResponses)
  try {
    console.error('Alerts:', await page.getByRole('alert').allTextContents())
  } catch (diagnosticError) { console.error('Could not collect page diagnostics:', diagnosticError.message) }
  throw error
} finally {
  if (undoTestTagId) await request('/api/admin/management/v1/tags', 'POST', { action: 'delete', id: undoTestTagId }).catch(() => {})
  await browser.close()
}
