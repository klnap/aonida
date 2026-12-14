import assert from 'node:assert/strict'

const { chromium } = await import(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE)
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
const origin = process.env.AUTH_BASE_URL
try {
  let mention
  for (const name of ['owner', 'writer', 'reader']) {
    const page = await browser.newPage()
    page.on('pageerror', error => console.error(error.message.slice(0, 200)))
    const signIn = () => page.request.post(origin + '/api/auth/sign-in/email', {
      headers: { origin }, data: { email: name + '@example.test', password: process.env.ORDER_TEST_PASSWORD },
    })
    let login = await signIn()
    if (login.status() === 429) {
      const seconds = Number(login.headers()['retry-after'] ?? 60)
      assert.ok(seconds > 0 && seconds <= 120)
      await new Promise(resolve => setTimeout(resolve, (seconds + 1) * 1000))
      login = await signIn()
    }
    assert.equal(login.status(), 200)
    if (name === 'owner') {
      const post = await page.request.post(origin + '/api/admin/models/order/documents/' + process.env.ORDER_ID + '/comments?stage=draft', {
        headers: { origin }, data: { action: 'create', anchor: { scope: 'document' },
          content: [{ type: 'mention', id: 'user:' + process.env.ORDER_READER }] },
      })
      assert.equal(post.status(), 200)
      mention = await post.json()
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
    await timeline.getByText(name === 'writer' ? 'Order shipped' : 'Activity unavailable.', { exact: false }).waitFor({ timeout: 12000 })
    const items = await timeline.getByRole('listitem').allTextContents()
    assert.equal(items.length, name === 'writer' ? 2 : 0)
    if (name === 'writer') {
      assert.match(items[0], /Order received/)
      assert.match(items[1], /Order shipped/)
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
  console.log('Verified authorized, chronological and denied Dashboard timelines and reader-only mention delivery.')
} finally { await browser.close() }
