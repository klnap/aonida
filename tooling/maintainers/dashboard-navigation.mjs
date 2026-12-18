import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [tools, bundle] = process.argv.slice(2)
const { chromium } = createRequire(resolve(tools, 'package.json'))('playwright')
const script = readFileSync(bundle, 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
const observations = {}
try {
  for (const change of [
    'unchanged',
    'another request',
    'direct document',
    'destination',
    'palette destination',
    'invalid document',
    'close',
    'route',
    'stage',
    'account',
    'locale',
    'removed',
    'denied',
    'disabled',
    'singleton',
    'equivalent',
  ]) {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    try {
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url())
        if (url.origin !== 'https://workspace.test') return route.abort()
        return route.fulfill(
          url.pathname === '/app.js'
            ? { body: script, contentType: 'text/javascript' }
            : {
                contentType: 'text/html',
                body: '<!doctype html><script type="module" src="/app.js"></script>',
              },
        )
      })
      await page.goto('https://workspace.test/')
      await page.waitForFunction(() => window.p?.recents.length === 1)
      await page.evaluate(() =>
        window.mount({
          surface: 'dashboard',
          documentId: undefined,
          model: undefined,
          openedId: undefined,
          pathname: '/dashboard',
          destinations: [{ id: 'home', label: 'Home', value: { kind: 'home' } }],
        }),
      )
      await page.waitForFunction(
        () => window.p?.workspace.context.surface === 'dashboard' && window.p.recents.length === 1,
      )
      if (change === 'palette destination') {
        await page.evaluate(() => window.p.palette.run())
        await page.waitForFunction(() => window.p.workspace.paletteOpen)
      }
      const result = await page.evaluate(async (change) => {
        const { p, mount, openRecent } = window
        openRecent()
        const { pending } = window
        switch (change) {
          case 'direct document':
          case 'invalid document':
            p.overlay.onDocument({
              model: 'articles',
              id: 'two',
              singleton: false,
              stage: change === 'direct document' ? 'draft' : 'published',
            })
            break
          case 'palette destination':
          case 'destination':
            p.overlay.destinations[0].run()
            break
          case 'another request':
            p.recents[0].run()
            break
          case 'close':
            p.overlay.onClose()
            break
          case 'route':
            mount({ pathname: '/media' })
            break
          case 'stage':
            mount({ stage: 'published' })
            break
          case 'account':
            mount({}, { workspaceIdentity: 'different' })
            break
          case 'locale':
            mount({ locale: 'en', navigationLocale: 'en' })
            break
          case 'equivalent':
            mount(
              {},
              {
                models: [
                  {
                    id: 'articles',
                    label: 'Renamed',
                    publishing: true,
                    singleton: false,
                    access: { read: true },
                  },
                ],
              },
            )
            break
          case 'singleton':
            mount(
              {},
              {
                models: [
                  {
                    id: 'articles',
                    label: 'Articles',
                    publishing: true,
                    singleton: true,
                    access: { read: true },
                  },
                ],
              },
            )
            break
          case 'removed':
            mount({}, { models: [] })
            break
          case 'denied':
            mount({}, { models: [{ id: 'articles', label: 'Articles', access: { read: false } }] })
            break
          case 'disabled':
            mount({}, { dashboardSearch: false })
            break
        }
        if (!['another request', 'unchanged', 'close'].includes(change)) await window.committed
        if (change === 'palette destination') {
          if (window.out.length) throw new Error('Navigation must wait for focus restoration')
          p.overlay.restoreFocus()
          p.overlay.restoreFocus()
        }
        pending.finish()
        await Promise.resolve()
        await new Promise((resolve) => queueMicrotask(resolve))
        return {
          cancelled: pending.signal.aborted,
          destinations: window.out.map((value) => value.id ?? value.kind),
        }
      }, change)
      observations[change] = result
    } finally {
      await page.close()
    }
  }
  console.log(JSON.stringify(observations))
  for (const [change, result] of Object.entries(observations)) {
    assert.equal(
      result.cancelled,
      !['unchanged', 'equivalent', 'invalid document'].includes(change),
      change,
    )
    assert.deepEqual(
      result.destinations,
      change === 'direct document'
        ? ['two']
        : change === 'destination' || change === 'palette destination'
          ? ['home']
          : ['unchanged', 'equivalent', 'another request', 'invalid document'].includes(change)
            ? ['one']
            : [],
      change,
    )
  }
} finally {
  await browser.close()
}
