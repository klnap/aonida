import { SQL } from 'bun'
import assert from 'node:assert/strict'

export async function verifyTagAssignment({ page, origin, ids, request }) {
  const tags = '/api/admin/management/v1/tags'
  const articleEndpoint = '/api/admin/models/articles/documents'
  const assignmentResponse = pageResponse => pageResponse.ok() && new URL(pageResponse.url()).pathname === tags &&
    pageResponse.request().postDataJSON()?.action === 'assign'
  const tag = async (name, parentId) => {
    const created = await request(tags, 'POST', { action: 'create', name, color: '#2563eb', ...(parentId ? { parentId } : {}) })
    assert.equal(created.status, 200)
    return created.data.tags[0].id
  }
  const assign = async (model, documentIds, tagId) => {
    const result = await request(tags, 'POST', { action: 'assign', model, documentIds, ids: [tagId], requestId: `${Date.now()}:${crypto.randomUUID()}` })
    assert.equal(result.status, 200)
  }
  const assignments = async (model, documentIds) => {
    const result = await request(tags, 'POST', { action: 'assigned', model, documentIds })
    assert.equal(result.status, 200)
    return result.data.assignments
  }
  const collection = () => page.goto(origin + '/dashboard/articles?locale=pl&stage=draft&sort=title')
  const destination = name => page.locator('[data-drop-compatible="true"]').filter({ hasText: name }).last()

  async function drag(handle, name) {
    await handle.scrollIntoViewIfNeeded()
    const source = await handle.boundingBox()
    assert(source, 'The resource handle must be visible.')
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await page.mouse.down()
    try {
      await page.mouse.move(source.x + source.width / 2 + 12, source.y + source.height / 2, { steps: 4 })
      const target = destination(name)
      await target.waitFor()
      await target.scrollIntoViewIfNeeded()
      const box = await target.boundingBox()
      assert(box, 'The authorized tag destination must be visible.')
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 })
      assert.equal(await target.getAttribute('data-drop-intent'), 'assign')
    } finally { await page.mouse.up() }
  }

  const singleName = 'Single resource assignment'
  const singleTag = await tag(singleName)
  const articleUrl = articleEndpoint + '/' + ids.draft + '?locale=pl&stage=draft'
  const publicUrl = articleUrl.replace('stage=draft', 'stage=published')
  const publishedBefore = await request(publicUrl)
  assert.equal(publishedBefore.status, 200)
  const articleBefore = (await request(articleUrl)).data.document
  await collection()
  const article = page.getByRole('row').filter({ hasText: 'Original Polish' })
  const single = page.waitForResponse(assignmentResponse)
  await drag(article.locator('[data-drop-handle]'), singleName)
  assert.deepEqual((await single).request().postDataJSON().documentIds, [ids.draft])
  assert((await assignments('articles', [ids.draft]))[ids.draft]?.includes(singleTag))
  assert.equal((await request(articleUrl)).data.document.version, articleBefore.version)

  assert.deepEqual((await request(publicUrl)).data.document, publishedBefore.data.document)
  const assetUrl = '/api/admin/models/assets/assets/' + ids.media
  const readAsset = () => page.evaluate(async path => {
    const response = await fetch(path)
    const bytes = await response.arrayBuffer()
    return { status: response.status, size: bytes.byteLength,
      digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) }
  }, assetUrl)
  const assetBefore = await readAsset()
  assert.equal(assetBefore.status, 200)
  const pointerTag = await tag('Pointer image assignment')
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto(origin + '/dashboard/media')
  const assetHandle = page.locator('article, tr').filter({ hasText: 'browser-fixture.png' }).locator('[data-drop-handle]').first()
  await assetHandle.focus()
  await page.keyboard.press('Enter')
  const narrow = page.getByRole('complementary', { name: 'Tags', exact: true })
  await narrow.waitFor()
  await destination(singleName).waitFor()
  for (let step = 0; step < 20 && await destination(singleName).getAttribute('data-drop-intent') !== 'assign'; step++)
    await page.keyboard.press('ArrowDown')
  assert.equal(await destination(singleName).getAttribute('data-drop-intent'), 'assign')
  const image = page.waitForResponse(assignmentResponse)
  await page.keyboard.press('Enter')
  const imagePayload = (await image).request().postDataJSON()
  assert.equal(imagePayload.model, 'assets')
  assert.deepEqual(imagePayload.documentIds, [ids.media])
  assert((await assignments('assets', [ids.media]))[ids.media]?.includes(singleTag))
  assert.deepEqual(await readAsset(), assetBefore)
  await page.setViewportSize({ width: 1440, height: 940 })

  await page.goto(origin + '/dashboard/media')
  const pointerImage = page.waitForResponse(assignmentResponse)
  await drag(assetHandle, 'Pointer image assignment')
  assert.deepEqual((await pointerImage).request().postDataJSON().documentIds, [ids.media])
  const imageTags = (await assignments('assets', [ids.media]))[ids.media]
  assert(imageTags.includes(singleTag) && imageTags.includes(pointerTag))
  assert.deepEqual(await readAsset(), assetBefore)

  await collection()
  const duplicate = page.waitForResponse(assignmentResponse)
  await drag(article.locator('[data-drop-handle]'), singleName)
  const repeated = await (await duplicate).json()
  assert.equal(repeated.added, 0)
  assert.equal(repeated.unchanged, 1)
  assert.equal(repeated.undo, undefined)
  const noChange = page.locator('[data-sonner-toast]').filter({ hasText: 'Added 0 · Unchanged 1' })
  await noChange.waitFor()
  assert.equal(await noChange.getByRole('button', { name: 'Undo', exact: true }).count(), 0)

  const batchName = 'Batch tag assignment'
  const batchTag = await tag(batchName)
  const unrelatedTag = await tag('Unrelated assignment')
  const batch = new Map()
  for (let index = 1; index <= 21; index++) {
    const title = '00 Drop fixture ' + String(index).padStart(2, '0')
    const created = await request(articleEndpoint, 'POST', { locale: 'pl', data: { title } })
    assert.equal(created.status, 201)
    batch.set(title, created.data.document.id)
  }
  await collection()
  const rows = page.getByRole('row').filter({ hasText: /Drop fixture \d\d/ })
  await rows.nth(19).waitFor()
  const selected = []
  async function select(row) {
    const title = (await row.innerText()).match(/00 Drop fixture \d\d/)?.[0]
    const id = batch.get(title)
    assert(id, 'A selected row must belong to the fixture.')
    selected.push(id)
    await row.getByRole('checkbox', { name: 'Select row', exact: true }).check()
  }
  for (let index = 0; index < 19; index++) await select(rows.nth(index))
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('tr')].filter(row => /Drop fixture \d\d/.test(row.textContent ?? '')).length === 1)
  await select(rows.first())
  assert.equal(new Set(selected).size, 20)
  await assign('articles', selected.slice(0, 8), batchTag)
  await assign('articles', [selected[0]], unrelatedTag)
  const batchHandle = rows.first().locator('[data-drop-handle]')
  await batchHandle.focus()
  await page.keyboard.press('Enter')
  await destination(batchName).waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('Move cancelled.', { exact: true }).waitFor()
  assert.equal(await rows.first().getByRole('checkbox', { name: 'Select row', exact: true }).getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Enter')
  await destination(batchName).waitFor()
  const selectedCheckbox = rows.first().getByRole('checkbox', { name: 'Select row', exact: true })
  await selectedCheckbox.evaluate(checkbox => checkbox.click())
  await page.getByText('Move cancelled.', { exact: true }).waitFor()
  await selectedCheckbox.check()
  const beforeDrop = await assignments('articles', selected)
  assert.deepEqual(selected.filter(id => beforeDrop[id]?.includes(batchTag)), selected.slice(0, 8))

  const attempts = []
  const route = '**/api/admin/management/v1/tags'
  await page.route(route, async intercept => {
    if (intercept.request().method() !== 'POST') return intercept.continue()
    const command = intercept.request().postDataJSON()
    if (command.action !== 'assign') return intercept.continue()
    attempts.push(command)
    if (attempts.length > 1) return intercept.continue()
    await intercept.fetch()
    await intercept.abort('failed')
  })
  const result = page.waitForResponse(assignmentResponse)
  await drag(rows.first().locator('[data-drop-handle]'), batchName)
  const applied = await (await result).json()
  await page.unroute(route)
  assert.deepEqual({ added: applied.added, unchanged: applied.unchanged }, { added: 12, unchanged: 8 })
  assert(applied.undo?.receipt)
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[1], attempts[0])
  assert.deepEqual(new Set(attempts[0].documentIds), new Set(selected))
  const allAssigned = await assignments('articles', selected)
  assert(selected.every(id => allAssigned[id]?.includes(batchTag)))
  const summary = page.getByText('Added 12 · Unchanged 8', { exact: true })
  await summary.waitFor()
  const undone = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === tags &&
    response.request().postDataJSON()?.action === 'undo')
  await page.locator('[data-sonner-toast]').filter({ hasText: 'Added 12 · Unchanged 8' }).getByRole('button', { name: 'Undo', exact: true }).click()
  await undone
  await page.reload()
  const restored = await assignments('articles', selected)
  assert.deepEqual(selected.filter(id => restored[id]?.includes(batchTag)), selected.slice(0, 8))
  assert(restored[selected[0]]?.includes(unrelatedTag))
  const parentName = 'Touch assignment parent'
  const childName = 'Touch assignment child'
  const childTag = await tag(childName, await tag(parentName))
  await collection()
  await page.getByRole('button', { name: 'Filter by tags', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Without tags', exact: true }).check()
  await page.getByRole('button', { name: 'Apply filter', exact: true }).click()
  const untaggedTitle = [...batch].find(([, id]) => id === selected[10])[0]
  const untaggedRow = page.getByRole('row').filter({ hasText: untaggedTitle })
  const untaggedHandle = untaggedRow.locator('[data-drop-handle]')
  await untaggedHandle.scrollIntoViewIfNeeded()
  await untaggedHandle.focus()
  const touch = await page.context().newCDPSession(page)
  const finger = async locator => {
    const bounds = await locator.boundingBox()
    assert(bounds, 'Touch requires visible bounds.')
    return { id: 1, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  }
  try {
    const pickup = await finger(untaggedHandle)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pickup] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...pickup, x: pickup.x + 14 }] })
    const parentTarget = destination(parentName)
    await parentTarget.waitFor()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await finger(parentTarget)] })
    const childTarget = destination(childName)
    await childTarget.waitFor()
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await finger(childTarget)] })
    const touchAssignment = page.waitForResponse(assignmentResponse)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const touchPayload = (await touchAssignment).request().postDataJSON()
    assert.deepEqual(touchPayload.documentIds, [selected[10]])
    assert.deepEqual(touchPayload.ids, [childTag])
    await untaggedRow.waitFor({ state: 'detached' })
    try {
      await page.waitForFunction(() => document.activeElement?.matches('[data-dashboard-shell] main'))
    } catch (error) {
      const focus = await page.evaluate(() => ({
        active: document.activeElement?.nodeName, id: document.activeElement?.id,
        label: document.activeElement?.getAttribute('aria-label'),
        main: document.querySelector('[data-dashboard-shell] main')?.getAttribute('tabindex'),
        status: [...document.querySelectorAll('[aria-atomic="true"]')].map(element => element.textContent),
      }))
      throw new Error('Focus after filtered touch assignment: ' + JSON.stringify(focus), { cause: error })
    }
    assert((await assignments('articles', [selected[10]]))[selected[10]]?.includes(childTag))
    await page.getByRole('tab', { name: 'Tags', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: 'Toggle ' + parentName, exact: true }).getAttribute('aria-expanded'), 'false')
  } finally { await touch.detach() }
  // Check server-side atomicity independently of the visible selection and toasts.
  const [first, second] = selected.slice(11)
  const boundary = await tag('Boundary checks')
  const baseline = await assignments('articles', [first, second])
  async function rejected(documentIds, tagId) {
    const response = await request(tags, 'POST', { action: 'assign', model: 'articles', documentIds,
      ids: [tagId], requestId: `${Date.now()}:${crypto.randomUUID()}` })
    assert(response.status >= 400 && response.status < 500, 'Expected a rejected assignment, got ' + response.status)
    assert.equal(response.data.undo, undefined)
  }
  await rejected([first, ids.media], boundary)
  await rejected([first, ...Array.from({ length: 100 }, () => crypto.randomUUID())], boundary)
  const removed = await tag('Removed before drop')
  assert.equal((await request(tags, 'POST', { action: 'delete', id: removed })).status, 200)
  await rejected([first, second], removed)
  assert.deepEqual(await assignments('articles', [first, second]), baseline)

  const tracked = await request(tags, 'POST', { action: 'assign', model: 'articles', documentIds: [first],
    ids: [boundary], requestId: `${Date.now()}:${crypto.randomUUID()}` })
  assert(tracked.data.undo?.receipt)
  const database = process.env.AONIDA_TAG_FIXTURE_DATABASE
  assert(database, 'Expected the isolated tag fixture database.')
  const sql = new SQL(database, { max: 1 })
  try {
    const grants = await sql`DELETE FROM public.cms_administrators WHERE user_id='fixture' RETURNING origin`
    assert.equal(grants.length, 1)
    try {
      await rejected([second], boundary)
      const denied = await request(tags, 'POST', { action: 'undo', receipt: tracked.data.undo.receipt })
      assert(denied.status >= 400 && denied.status < 500)
      assert.deepEqual(await sql`SELECT document_id FROM public.aonida_tag_assignments
        WHERE model='articles' AND tag_id=${boundary}`.then(rows => rows.map(row => row.document_id)), [first])
    } finally {
      await sql`INSERT INTO public.cms_administrators (user_id, origin) VALUES ('fixture', ${grants[0].origin})`
    }
  } finally { await sql.close() }
  const capacity = []
  for (let index = 0; index < 50; index++) capacity.push(await tag('Capacity ' + index))
  assert.equal((await request(tags, 'POST', { action: 'assign', model: 'articles', documentIds: [second], ids: capacity })).status, 200)
  const full = await assignments('articles', [first, second])
  assert.equal(full[second].length, 50)
  await rejected([first, second], unrelatedTag)
  assert.deepEqual(await assignments('articles', [first, second]), full)
  console.log('Passed pointer, keyboard and touch assignments, exact cross-page selection, duplicate and cancelled drops, lost-response recovery, selective Undo and filtered-row focus.')
}
