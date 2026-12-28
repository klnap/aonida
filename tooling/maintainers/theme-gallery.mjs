import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [tools, bundle] = process.argv.slice(2)
const loadTool = createRequire(resolve(tools, 'package.json'))
const { chromium } = loadTool('playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1280, height: 1000 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.stack ?? error.message))
  await page.route('**/*', route => route.request().resourceType() === 'document'
    ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><title>Theme gallery</title>
      <main style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr))"></main>
      <div class="dark"><div class="border border-ui-border-base bg-ui-bg-base shadow-borders-base"></div></div>
      <div data-mode="dark"><div class="border border-ui-border-base bg-ui-bg-base shadow-borders-base"></div></div></html>` })
    : route.abort())
  const north = page.locator('#North')
  const south = page.locator('#South')
  const mode = root => root.locator('.dashboard-theme-root').getAttribute('data-mode')
  async function render() {
    await page.goto('https://gallery.test/')
    await page.addStyleTag({ path: 'packages/aonida/dist/packages/aonida/src/dashboard/styles.css' })
    await page.addScriptTag({ path: bundle, type: 'module' })
    await page.getByRole('menu').nth(1).waitFor()
    assert.deepEqual(errors, [])
  }
  await render()
  assert.equal(await mode(north), 'light')
  assert.equal(await mode(south), 'dark')
  const surfaces = await page.locator('body > div > div').evaluateAll(elements => elements.map(element => {
    const s = getComputedStyle(element)
    return [s.backgroundColor, s.borderColor, s.boxShadow]
  }))
  assert.equal(surfaces.length, 2)
  assert.deepEqual(surfaces[0], surfaces[1])
  assert.notEqual(surfaces[0][2], 'none')
  async function checkContrast() {
    await page.addScriptTag({ path: loadTool.resolve('axe-core/axe.min.js') })
    const contrast = await page.evaluate(async () => {
      const report = await window.axe.run({ runOnly: ['color-contrast'] })
      return report.violations.flatMap(rule => rule.nodes.map(node => [node.target, node.failureSummary]))
    })
    assert.deepEqual(contrast, [])
  }
  await checkContrast()
  const accents = new Set()
  for (const root of [north, south]) {
    const accent = await root.locator('section').evaluate(el => getComputedStyle(el).getPropertyValue('--fg-interactive'))
    accents.add(accent)
    const menu = page.getByRole('menu', { name: (await root.getAttribute('id')) + ' actions' })
    assert.equal(await menu.evaluate(el => getComputedStyle(el).getPropertyValue('--fg-interactive')), accent)
    const row = root.getByRole('button', { name: /Jahresabschluss/ })
    const shadow = () => row.evaluate(el => getComputedStyle(el).boxShadow)
    const resting = await shadow()
    await page.keyboard.press('Tab')
    await row.focus()
    assert.notEqual(await shadow(), resting)
    await row.press('Space')
    assert.equal(await row.getAttribute('aria-pressed'), 'false')
    await root.getByRole('button', { name: 'Publish' }).hover()
    await page.mouse.down()
    await page.mouse.up()
    assert(await root.getByRole('button', { name: 'Archive' }).isDisabled())
  }
  assert.equal(accents.size, 2)
  await north.getByText('Switch mode').click()
  assert.equal(await mode(north), 'dark')
  await render()
  assert.equal(await mode(north), 'dark')
  assert.equal(await mode(south), 'dark')
  await checkContrast()
  await page.addStyleTag({ content: 'html { font-size: 200% }' })
  for (const root of [north, south]) {
    assert(await root.getByText('Publish', { exact: true }).isVisible())
    assert(await root.getByText('Delete').isVisible())
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
