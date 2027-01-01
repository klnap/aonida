import { serveCampaign } from '../examples/campaign-server.js'
import assert from 'node:assert/strict'

export async function visitCampaign({ services, authentication, dashboardFetch, cookie, enter, release, item }) {
  const { chromium } = await import(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE)
  const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
  let now = Date.now()
  const { server, origin } = await serveCampaign(services, authentication, dashboardFetch, () => now)
  try {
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
    assert.equal(edit.searchParams.get('version'), String(release.version))
    assert.equal(edit.searchParams.get('documentId'), item.id)
    assert.equal(edit.searchParams.get('model'), 'product')
    assert.equal(edit.searchParams.get('locale'), 'pl')
    const comparison = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/release-preview'), { timeout: 10000 })
    await page.locator('header a').first().click()
    assert.equal((await comparison).status(), 200)
    await page.getByText('product · ' + item.id + ' · pl', { exact: true }).first().waitFor({ timeout: 10000 })
    await page.goBack()
    await page.getByRole('link', { name: 'Linked collection' }).click()
    assert.equal(await page.locator('h1').innerText(), 'Linked collection')
    await anonymous.reload()
    assert.equal(await anonymous.locator('body').innerText().then(text => text.includes('Private')), false)
    await page.getByRole('button', { name: 'Exit preview' }).click()
    await page.waitForURL(live)
    assert.equal((await page.goBack())?.status(), 403)
    await page.goto(live)
    await enterStack()
    await page.waitForURL(live + '/preview?locale=pl')
    now += 300_000
    assert.equal((await page.reload()).status(), 403)
  } finally {
    await browser.close()
    server.close()
  }
}
