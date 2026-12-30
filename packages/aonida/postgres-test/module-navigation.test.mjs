import { test, expect } from 'vite-plus/test'
import { Model, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'
import { Module } from '../src/models/types.js'
import { createRequire } from 'node:module'
const tools = process.env.AONIDA_BROWSER_TOOLS
const origin = 'http://127.0.0.1:4178'
// The built Playground sidebar validates every configured model before routing.
const models = ['articles', 'categories', 'products', 'pages', 'site-settings', 'example-records'].map(
  (name, index) => Model({ name, tableName: 'navigation_' + index, localization: 'none', schema: { title: text() } }),
)
const example = Module({
  name: 'example',
  dashboardTranslations: { en: { navigation: { reference: 'Module reference' } } },
})

// Build the playground Dashboard with dashboard/config.tsx for this opt-in check.
test.runIf(tools && process.env.AONIDA_MODULE_BROWSER_BUILD)(
  'activation controls navigation and direct extension access',
  async () => {
    const { chromium } = createRequire(tools + '/package.json')('playwright')
    const browser = await chromium.launch({ executablePath: process.env.CHROME })
    try {
      for (const enabled of [true, false])
        await customScenario(
          models,
          async ({ dashboard }) => {
            const client = await dashboard()
            expect((await client.getBootstrap()).dashboardModules.includes('example')).toBe(enabled)
            const page = await browser.newPage()
            page.setDefaultTimeout(8000)
            const errors = []
            page.on('pageerror', (error) => errors.push(error.message))
            await page.route('**/*', async (r) => {
              const req = r.request(),
                url = new URL(req.url()),
                path = url.pathname
              if (url.origin !== origin) return r.abort()
              if (path.startsWith('/api/')) {
                const result = await client.fetcher(req.url(), {
                  method: req.method(),
                  headers: req.headers(),
                  body: req.postData(),
                })
                return r.fulfill({
                  status: result.status,
                  contentType: result.headers.get('content-type') || 'application/json',
                  body: Buffer.from(await result.arrayBuffer()),
                })
              }
              if (/^\/dashboard\/_assets\/[A-Za-z0-9._-]+$/.test(path))
                return r.fulfill({
                  path: process.env.AONIDA_MODULE_BROWSER_BUILD + '/' + path.slice(11),
                })
              if (req.resourceType() !== 'document') return r.abort()
              return r.fulfill({ path: process.env.AONIDA_MODULE_BROWSER_BUILD + '/index.html' })
            })

            await page.goto(origin + '/dashboard/extensions/example/reference')
            await page.getByRole('main').waitFor()
            const heading = page.getByText(
              /^(Example module reference|developer\.navigationExample\.moduleReference)$/,
            )
            const link = page.getByText('Module reference', { exact: true })
            if (enabled) {
              await heading.first().waitFor()
              await link.first().waitFor()
            } else {
              await page.getByText('Page not found', { exact: true }).first().waitFor()
              expect(await heading.count()).toBe(0)
              expect(await link.count()).toBe(0)
            }
            expect(errors).toEqual([])
            await page.close()
          },
          [example({ enabled })],
        )
    } finally {
      await browser.close()
    }
  },
  60000,
)
