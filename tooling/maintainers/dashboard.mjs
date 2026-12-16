// Run only against a disposable English starter. This creates and publishes an article.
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
  await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first()
  const findings = []
  async function check(view, ready) {
    await ready.waitFor({ state: 'visible' })
    const violations = await page.evaluate(async () => {
      await document.fonts.ready
      // Sample fully painted toasts and overlays, including their text contrast.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
          .map((a) => a.finished),
      )
      const result = await window.axe.run()
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map((n) => n.target),
      }))
    })
    console.log(view, violations.length)
    if (violations.length) findings.push({ view, violations })
  }
  await page.goto(origin + '/dashboard/')
  const email = page.locator('input[type=email]')
  await check('login', email)
  await email.fill('editor@example.test')
  await page.locator('input[type=password]').fill(password)
  await page.keyboard.press('Enter')
  await check('navigation', text('Articles'))
  await text('Articles').click()
  await check('list', text('Create Article'))
  await text('Create Article').click()
  const title = page.locator('#field-title')
  await check('creation', title)
  await title.fill('x')
  await text('Create draft').click()
  await check('validation', page.getByText(/Too small/).first())
  await title.fill('Browser qualification ' + crypto.randomUUID())
  await text('Create draft').click()
  await check('draft', text('Publish'))
  await text('Publish').click()
  await check('publication', text('Published'))
  await text('Settings').click()
  await check('settings', text('Add locale'))
  await text('Access Management').click()
  await check('access', text('Users'))
  assert.deepEqual(findings, [])
} finally {
  await browser.close()
}
