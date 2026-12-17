import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const [tools, bundle] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const script = readFileSync(bundle, 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  )
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto('https://navigation.test')
    await page.addScriptTag({ content: script })
    await page.waitForFunction(() => window.shell)
    return page
  }
  const a = await open(),
    b = await open()
  await a.evaluate(() => shell.nav.setExpanded('articles', false))
  await a.waitForFunction(
    () => JSON.parse(localStorage.getItem('first:navigation:v1'))?.expanded.articles === false,
  )
  await b.evaluate(() => shell.nav.setSidebarOpen(false))
  await b.waitForFunction(
    () => JSON.parse(localStorage.getItem('first:navigation:v1'))?.sidebarOpen === false,
  )
  await a.evaluate(() => shell.visit('news'))
  await a.waitForFunction(
    () => JSON.parse(localStorage.getItem('first:navigation:v1'))?.last.desk === 'news',
  )
  const c = await open()
  const read = (page) =>
    page.evaluate(() => ({
      open: shell.nav.sidebarOpen,
      expanded: shell.nav.expanded,
      destination: shell.nav.sectionDestination({ id: 'desk', destinations: ['articles', 'news'] }),
    }))
  assert.deepEqual(await read(c), {
    open: false,
    expanded: { articles: false },
    destination: 'news',
  })
  await c.evaluate(() => shell.account('second'))
  await c.waitForFunction(() => shell.nav.sidebarOpen)
  assert.deepEqual(await read(c), { open: true, expanded: {}, destination: 'articles' })
  await c.evaluate(() => shell.account('first'))
  await c.waitForFunction(() => !shell.nav.sidebarOpen)
  await c.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error('Storage unavailable')
    }
    shell.nav.reveal(['articles'])
  })
  await c.waitForFunction(() => shell.nav.expanded.articles)
  await c.evaluate(() => shell.nav.setExpanded('tools', false))
  await c.waitForFunction(() => shell.nav.expanded.tools === false)
  assert.deepEqual((await read(c)).expanded, { articles: true, tools: false })
  console.log(
    'Navigation state survived independent tab edits, account switching and storage errors.',
  )
} finally {
  await browser.close()
}
