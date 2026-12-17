import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const [tools, bundle] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const script = readFileSync(bundle, 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
const results = {}
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  for (const scenario of [
    'click',
    'escape',
    'blur',
    'outside',
    'refresh',
    'disable',
    'sibling',
    'child',
    'rtl',
    'scroll',
    'collapse',
  ]) {
    await page.goto('about:blank')
    await page.setContent('<!doctype html><body style="margin:0"></body>')
    await page.addScriptTag({ content: script })
    await page.waitForFunction(() => window.fixture)
    if (scenario === 'rtl')
      await page.evaluate(() => (document.querySelector('main > div').dir = 'rtl'))
    const x = scenario === 'rtl' ? 350 : 50
    await page.mouse.move(x, 140)
    await page.mouse.down()
    if (scenario === 'click') await page.mouse.move(x + 2, 142)
    else {
      await page.mouse.move(
        scenario === 'child' ? x + 20 : scenario === 'rtl' ? x - 20 : x,
        scenario === 'scroll' ? 235 : 100,
      )
      await page.waitForFunction(() => window.fixture.active === '3')
      if (scenario === 'escape') await page.keyboard.press('Escape')
      if (scenario === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      if (scenario === 'outside') await page.mouse.move(450, 100)
      if (scenario === 'scroll')
        await page.waitForFunction(() => document.querySelector('main > div').scrollTop > 160)
      if (['disable', 'refresh', 'collapse'].includes(scenario))
        await page.evaluate(async (action) => {
          window.fixture[action]()
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          )
        }, scenario)
    }
    await page.mouse.up()
    results[scenario] = await page.evaluate(() => window.fixture.moves)
  }
  console.log(JSON.stringify(results))
  for (const action of ['click', 'escape', 'blur', 'outside', 'refresh', 'disable', 'collapse'])
    assert.deepEqual(results[action], [], action)
  assert.deepEqual(results.sibling, [{ id: '3', parentId: null, rank: 1 }])
  for (const action of ['child', 'rtl'])
    assert.deepEqual(results[action], [{ id: '3', parentId: '0', rank: 1 }])
  assert.equal(results.scroll.length, 1)
  assert.ok(results.scroll[0].rank > 5)
} finally {
  await browser.close()
}
