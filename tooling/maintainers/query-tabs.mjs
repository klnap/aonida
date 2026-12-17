import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [tools, bundle] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const script = readFileSync(bundle, 'utf8')
const origin = 'https://workspace.test'
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    return route.fulfill(
      url.pathname === '/session.js'
        ? { contentType: 'text/javascript', body: script }
        : { contentType: 'text/html', body: '<!doctype html><title>Session</title>' },
    )
  })
  const first = await context.newPage()
  await first.goto(origin)
  const pages = [first]
  const ids = []
  for (const name of ['first', 'second', 'third']) {
    const page = pages.at(-1)
    const { inherited, id, drafts } = await load(page)
    if (ids.length) assert.equal(inherited, ids.at(-1))
    assert.deepEqual(drafts, [])
    assert.ok(id && !ids.includes(id))
    ids.push(id)
    assert.equal(await save(page, name), true)
    if (pages.length < 3) {
      const next = page.waitForEvent('popup')
      await page.evaluate(() => {
        window.open('/', '_blank')
      })
      const child = await next
      await child.waitForLoadState()
      pages.push(child)
    }
  }
  assert.equal(await countLocks(first), 3)
  await Promise.all(
    pages.map(async (page, index) => {
      assert.equal(await save(page, 'revised ' + index), true)
      await page.reload()
      const { id, drafts } = await load(page)
      assert.equal(id, ids[index])
      assert.deepEqual(drafts, ['revised ' + index])
    }),
  )
  const other = await load(first, 'other-account')
  assert.deepEqual(other.drafts, [])
  assert.equal(await save(first, 'private'), true)
  await first.reload()
  assert.deepEqual((await load(first)).drafts, ['revised 0'])
  await pages[2].close()
  await first.waitForFunction(async () => (await navigator.locks.query()).held.length === 2)
  // Reopen the surviving tab's workspace after disposing with an unflushed edit.
  await save(pages[1], 'on dispose', false)
  await pages[1].evaluate(() => window.editor.dispose())
  await first.waitForFunction(async () => (await navigator.locks.query()).held.length === 1)
  assert.deepEqual((await load(pages[1])).drafts, ['on dispose'])
  await first.reload()
  assert.deepEqual((await load(first, 'other-account')).drafts, ['private'])
  console.log('Query tab isolation and recovery passed in Chromium', browser.version())
} finally {
  await browser.close()
}

async function countLocks(page) {
  return page.evaluate(async () => (await navigator.locks.query()).held.length)
}
async function load(page, scope = 'editor') {
  return page.evaluate(async (scope) => {
    const { createSession } = await import('/session.js')
    const key = 'tbd-query-tab:' + scope
    const inherited = sessionStorage.getItem(key)
    const session = (window.editor = createSession(scope))
    const current = await session.load()
    return {
      inherited,
      id: sessionStorage.getItem(key),
      drafts: Object.values(current.working ?? {}).map((v) => v.querySource),
    }
  }, scope)
}
async function save(page, name, flush = true) {
  return page.evaluate(
    async ({ name, flush }) => {
      const active = 'new:' + crypto.randomUUID()
      window.editor.update(
        {
          active,
          working: {
            [active]: {
              name,
              querySource: name,
              variablesSource: '{}',
              updatedAt: Date.now(),
              queryId: null,
              baseVersion: null,
            },
          },
        },
        () => {},
      )
      if (flush) return window.editor.flush()
    },
    { name, flush },
  )
}
