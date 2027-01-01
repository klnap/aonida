import { createServer } from 'node:http'
import assert from 'node:assert/strict'

export async function visitCampaign({ services, authentication, cookie, enter, releaseSite, release, item }) {
  const { chromium } = await import(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE)
  const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
  let site, origin
  const server = createServer(async (req, res) => {
    const response = await site(new Request(origin + req.url, { method: req.method, headers: req.headers }))
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    origin = 'http://127.0.0.1:' + server.address().port
    let now = Date.now()
    site = releaseSite(services, authentication, origin, () => now)
    const page = await browser.newPage()
    const anonymous = await browser.newPage()
    await page.context().addCookies(cookie.split('; ').map(pair => ({
      name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url: origin, httpOnly: true,
    })))
    const live = origin + '/campaign'
    const enterStack = () => page.evaluate(async path => {
      const form = document.createElement('form')
      form.method = 'POST'
      form.action = path
      document.body.append(form)
      form.submit()
    }, live + enter)
    await anonymous.goto(live)
    await page.goto(live)
    await enterStack()
    await page.getByRole('link', { name: 'Private <item>' }).click({ timeout: 5000 })
    await page.reload()
    assert.equal(await page.locator('h1').innerText(), 'Private <item>')
    const edit = new URL(await page.locator('header a').first().getAttribute('href'), origin)
    assert.equal(edit.searchParams.get('releaseId'), release.id)
    assert.equal(edit.searchParams.get('documentId'), item.id)
    await page.getByRole('link', { name: 'Linked collection' }).click()
    assert.equal(await page.locator('h1').innerText(), 'Linked collection')
    await anonymous.reload()
    assert.equal(await anonymous.locator('body').innerText().then(text => text.includes('Private')), false)
    await page.getByRole('button', { name: 'Exit preview' }).click()
    await page.waitForURL(live)
    assert.equal((await page.goBack())?.status(), 403)
    await page.goto(live)
    await enterStack()
    await page.waitForURL(live + '/preview')
    now += 300_000
    assert.equal((await page.reload()).status(), 403)
  } finally {
    await browser.close()
    server.close()
  }
}
