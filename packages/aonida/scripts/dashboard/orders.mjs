import assert from 'node:assert/strict'

const { chromium } = await import(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE)
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
const origin = process.env.AUTH_BASE_URL
try {
  let mention
  for (const name of ['owner', 'writer', 'reader']) {
    const page = await browser.newPage()
    page.on('pageerror', error => console.error(error.message.slice(0, 200)))
    const jar = JSON.parse(process.env.ORDER_SESSIONS)
    await page.context().addCookies(jar[name].split('; ').map(pair => ({
      name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url: origin,
    })))
    if (name === 'owner') {
      const post = await page.request.post(origin + '/api/admin/models/order/documents/' + process.env.ORDER_ID + '/comments?stage=draft', {
        headers: { origin }, data: { action: 'create', anchor: { scope: 'document' },
          content: [{ type: 'mention', id: 'user:' + process.env.ORDER_READER }] },
      })
      assert.equal(post.status(), 200)
      mention = await post.json()
      for (const id of [process.env.ORDER_EDIT, process.env.ORDER_CONFLICT]) {
        await page.goto(origin + '/dashboard/order/' + id)
        const timeline = page.getByRole('region', { name: 'Order timeline' })
        const ship = timeline.getByRole('button', { name: 'Ship order' })
        await ship.waitFor({ timeout: 12000 })
        const number = page.getByRole('textbox', { name: /number/i })
        const competing = id === process.env.ORDER_CONFLICT
        if (competing) {
          const changed = await page.request.patch(origin + '/api/admin/management/v1/models/order/documents/' + id, {
            headers: { origin }, data: { expectedVersion: 1, data: { number: 'Updated elsewhere' } },
          })
          assert.equal(changed.status(), 200, (await changed.json()).error?.code)
        }
        await number.fill('Unsaved number', { timeout: 5000 })
        await ship.click()
        await timeline.getByText(competing ? /Order changed/ : /Shipment confirmed/).waitFor({ timeout: 8000 })
        await timeline.getByText(competing ? /No activity yet/ : /Order shipped/).waitFor({ timeout: 8000 })
        assert.equal(await number.inputValue(), 'Unsaved number')
      }
      console.log('Verified unsaved editor data after a shipment and a concurrent edit.')
      await page.close()
      continue
    }
    await page.goto(origin + '/dashboard/order/' + process.env.ORDER_ID)
    const inbox = await page.evaluate(async () => {
      const response = await fetch('/api/admin/notifications?type=comment.mentioned')
      if (!response.ok) throw new Error('Inbox returned ' + response.status)
      return response.json()
    })
    assert.equal(inbox.unreadCount, name === 'reader' ? 1 : 0)
    if (name === 'reader') {
      assert.equal(inbox.items[0].resource.threadId, mention.threadId)
      assert.equal(inbox.items[0].resource.commentId, mention.commentId)
    }
    const timeline = page.getByRole('region', { name: 'Order timeline' })
    if (name === 'writer') {
      await timeline.getByText('No activity yet.').waitFor({ timeout: 12000 })
      const keys = []
      await page.route('**/management/v1/operations/orders.shipOrder', async route => {
        keys.push(route.request().headers()['idempotency-key'])
        const response = await route.fetch()
        assert.equal(response.status(), 200)
        if (keys.length === 1) return route.abort('failed') // lose the response after commit
        await route.fulfill({ response })
      })
      const button = timeline.getByRole('button', { name: 'Ship order' })
      await button.evaluate(element => { element.click(); element.click() })
      await timeline.getByText(/Shipment unconfirmed/).waitFor()
      assert.equal(keys.length, 1)
      await timeline.getByRole('button', { name: 'Retry shipment' }).click()
      await timeline.getByText(/Shipment confirmed/).waitFor()
      await timeline.getByText(/Order shipped/).waitFor()
      assert.equal(await timeline.getByRole('listitem').count(), 1)
      assert.ok(keys[0])
      assert.deepEqual(keys, [keys[0], keys[0]])
    } else {
      await timeline.getByText('Activity unavailable.').waitFor({ timeout: 12000 })
      assert.equal(await timeline.getByRole('button', { name: 'Ship order' }).count(), 0)
      assert.equal(await timeline.getByRole('listitem').count(), 0)
    }
    const queue = origin + '/dashboard/extensions/orders/dispatch'
    const detail = queue + '/' + process.env.ORDER_DISPATCH
    if (name === 'writer') {
      const assets = () => page.evaluate(() => performance.getEntriesByType('resource').filter(entry => entry.name.includes('.js'))
        .map(entry => ({ name: new URL(entry.name).pathname.split('/').pop(), bytes: entry.encodedBodySize })))
      const initial = await assets()
      assert.equal(initial.some(item => item.name.startsWith('dispatch-')), false)
      await page.getByText('Dispatch queue', { exact: true }).first().click()
      await page.getByRole('button', { name: 'Show all orders' }).click()
      await page.getByRole('link', { name: 'ORD-1', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Pending only' }).click()
      await page.getByRole('link', { name: 'ORD-6', exact: true }).click()
      const prepare = page.getByRole('button', { name: 'Prepare shipment' })
      await prepare.waitFor()
      assert.ok(page.url().startsWith(detail))
      const loaded = await assets()
      console.log(JSON.stringify({ initialJS: initial.length, initialBytes: initial.reduce((sum, item) => sum + item.bytes, 0), additional: loaded.slice(initial.length) }))
      assert.ok(loaded.some(item => item.name.startsWith('dispatch-')))
      await page.goBack()
      await page.getByRole('button', { name: 'Show all orders' }).waitFor()
      await page.goForward()
      await prepare.waitFor()
      await page.reload()
      await prepare.click()
      await page.getByRole('button', { name: 'Confirm shipment' }).click()
      await page.getByText('Choose a dispatch date.').waitFor()
      await page.getByLabel('Carrier reference').fill('AB-1234')
      await page.getByLabel('Dispatch date').fill('2026-12-22')
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await page.getByRole('button', { name: 'Keep editing' }).click()
      assert.equal(await page.getByLabel('Carrier reference').inputValue(), 'AB-1234')
      await page.getByRole('button', { name: 'Confirm shipment' }).click()
      await page.getByText('Shipment confirmed.', { exact: true }).waitFor()
      await page.getByText(/Order shipped.*AB-1234/).waitFor()
      await page.getByText('shipped', { exact: true }).waitFor()
      console.log('Verified split queue, filters, direct record, history navigation, validation, unsaved confirmation and dispatch.')
    } else {
      await page.goto(detail)
      await page.getByText(/Page not found|This page does not exist/i).first().waitFor({ timeout: 10000 })
      assert.equal(await page.getByText('Dispatch queue', { exact: true }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Prepare shipment' }).count(), 0)
    }
    await page.goto(origin + '/dashboard/inbox')
    const mentions = page.getByRole('button', { name: 'Mentions only', exact: true })
    await mentions.focus()
    await page.keyboard.press('Space')
    const group = page.getByRole('group', { name: 'Filter notifications by category' })
    assert.deepEqual(await group.locator('[aria-pressed=true]').allTextContents(), ['Mentions only'])
    if (name === 'writer') await page.getByText('No matching notifications').waitFor()
    else await page.getByRole('button', { name: 'Mark as read', exact: true }).waitFor()
    await group.getByRole('button', { name: 'All', exact: true }).click()
    assert.deepEqual(await group.locator('[aria-pressed=true]').allTextContents(), ['All'])
    await page.close()
  }
  console.log('Verified authorized shipment, duplicate suppression, lost-response recovery, restricted timelines and reader-only mention delivery.')
} finally { await browser.close() }
