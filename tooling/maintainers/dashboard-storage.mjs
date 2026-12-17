// Run against the rebuilt framework in a fresh browser context with no network or application database.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [tools] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const moduleText = (path) =>
  readFileSync(new URL('../../packages/aonida/dist/packages/' + path, import.meta.url), 'utf8')
const scripts = new Map([
  ['/state.js', moduleText('modules/content/dashboard/query-playground/workspace-state.js')],
  ['/draft.js', moduleText('aonida/src/dashboard/models/components/draft-recovery.js')],
])
const origin = 'https://workspace.test'
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const script = scripts.get(url.pathname)
    return route.fulfill(
      script
        ? { contentType: 'text/javascript', body: script }
        : { contentType: 'text/html', body: '<!doctype html><title>Storage test</title>' },
    )
  })
  const pages = await Promise.all([context.newPage(), context.newPage()])
  for (const page of pages) await page.goto(origin)
  await checkConcurrentQueries(pages)
  await checkDraftRecovery(pages[0])
  console.log('Dashboard query and editor storage passed in Chromium', browser.version())
} finally {
  await browser.close()
}

async function checkConcurrentQueries(pages) {
  const id = crypto.randomUUID()
  for (const page of pages) {
    await page.evaluate(async (id) => {
      const { createWorkspace } = await import('/state.js')
      window.createWorkspace = createWorkspace
      const handle = createWorkspace('desk')
      window.save = (text) =>
        handle.save({
          working: {
            [id]: {
              querySource: text,
              variablesSource: '{}',
              name: 'Draft',
              updatedAt: 10,
              baseVersion: 1,
            },
          },
        })
      await handle.load()
    }, id)
  }
  const results = await Promise.all(
    pages.map((page, i) => page.evaluate((i) => window.save('edit-' + i), i)),
  )
  assert.equal(results.filter(Boolean).length, 1)
  const [a, b] = pages
  assert.equal(
    await b.evaluate(
      async (id) => (await window.createWorkspace('desk').load()).working[id].querySource,
      id,
    ),
    'edit-' + results.indexOf(true),
  )
  assert.deepEqual(await a.evaluate(() => window.createWorkspace('other').load()), {})
  const check = await a.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('tbd-cms-query-workspace', 1)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      const tx = db.transaction('workspaces', 'readwrite')
      tx.objectStore('workspaces').put({
        id: 'next',
        scope: 'next',
        version: 2,
        updatedAt: Date.now(),
        snapshot: { future: 'keep' },
      })
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      const old = window.createWorkspace('next')
      await old.load()
      const saved = await old.save({})
      const result = await new Promise((resolve, reject) => {
        const req = db.transaction('workspaces').objectStore('workspaces').get('next')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      return { saved, version: result.version, future: result.snapshot.future }
    } finally {
      db.close()
    }
  })
  assert.deepEqual(check, { saved: false, version: 2, future: 'keep' })
}

async function checkDraftRecovery(page) {
  const setup = async () => {
    const api = await import('/draft.js')
    const title = { type: 'text', name: 'title', localized: true }
    const model = {
      id: 'article',
      fields: [title, { type: 'text', name: 'restricted', localized: true, trackChanges: false }],
    }
    const scope = (actor = 'a', doc = 'doc', schema = model) =>
      api.recoveryScope(actor, location.origin, schema, doc, 'all')
    const key = await scope()
    const other = [
      await scope('b'),
      await scope('a', 'second'),
      await scope('a', 'doc', { ...model, fields: [title] }),
    ]
    window.fixture = { api, model, key, other }
  }
  await page.evaluate(setup)
  const stored = await page.evaluate(async () => {
    const { api, model, key } = window.fixture
    return api.storeRecovery(
      'editor',
      key,
      7,
      model.fields.map((field) => ({
        key: JSON.stringify(['pl', field.name]),
        field,
        before: 'before',
        after: field.name === 'title' ? 'after' : 'not recoverable',
      })),
    )
  })
  assert.equal(stored, false, 'a filtered field must prevent full recovery acknowledgement')
  await page.reload()
  await page.evaluate(setup)
  const result = await page.evaluate(async () => {
    const { api, model, key, other } = window.fixture
    const records = await api.listRecovery(key)
    const seen = await api.activeRecoveryScopes(new Set([key, ...other]))
    const patches = api.recoveryChanges(records[0], model, [
      { key: 'translations.l1', locale: 'pl' },
    ])
    const skipped = api.recoveryChanges(records[0], model, [
      { key: 'translations.l0', locale: 'en' },
    ])
    const foreign = await Promise.all(other.map((k) => api.listRecovery(k)))
    await api.discardRecovery('editor')
    return {
      version: records[0].version,
      entries: records[0].entries.length,
      onlyCurrent: seen.size === 1 && seen.has(key),
      patches: patches.map((p) => [p.name, p.after]),
      wrongLocale: skipped.length,
      foreign: foreign.flat().length,
      remaining: (await api.listRecovery(key)).length,
    }
  })
  assert.deepEqual(result, {
    version: 7,
    entries: 1,
    onlyCurrent: true,
    patches: [['translations.l1.title', 'after']],
    wrongLocale: 0,
    foreign: 0,
    remaining: 0,
  })
}
