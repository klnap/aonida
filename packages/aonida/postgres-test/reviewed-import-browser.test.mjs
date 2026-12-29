import { test, expect } from 'vite-plus/test'
import { createRequire } from 'node:module'
import { importExportModule } from '../../modules/content-transfer/module.js'
import { scenario } from './testing/management.mjs'

const tools = process.env.AONIDA_BROWSER_TOOLS
const build = process.env.AONIDA_BROWSER_BUILD
const origin = 'http://127.0.0.1:4178'

test.runIf(tools && build)('review and retry only a conflicting import row', () =>
  scenario(async ({ dashboard, services }) => {
    const client = await dashboard()
    const { chromium } = createRequire(tools + '/package.json')('playwright')
    const browser = await chromium.launch({ executablePath: process.env.CHROME })
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
    page.setDefaultTimeout(10000)
    try {
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (url.pathname.startsWith('/api/')) {
          const response = await client.fetcher(request.url(), {
            method: request.method(), headers: request.headers(), body: request.postDataBuffer(),
          })
          return route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()),
            contentType: response.headers.get('content-type') ?? 'application/json' })
        }
        if (/^\/dashboard\/_assets\/[A-Za-z0-9._-]+$/.test(url.pathname))
          return route.fulfill({ path: build + '/' + url.pathname.slice(11) })
        if (request.resourceType() !== 'document') return route.abort()
        return route.fulfill({ path: build + '/index.html' })
      })
      const button = name => page.getByRole('button', { name, exact: true }).first()
      await page.goto(origin + '/dashboard/categories?locale=en')
      await button('Collection actions').click()
      await page.getByRole('menuitem', { name: 'Import content' }).click()
      await page.locator('input[type=file]').last().setInputFiles({
        name: 'categories.csv', mimeType: 'text/csv',
        buffer: Buffer.from('identifier,name,slug\nnews,Spreadsheet,news\nmusic,Music,music'),
      })
      await page.locator('label').filter({ hasText: 'Import mode' }).getByRole('combobox').click()
      await page.getByRole('option', { name: 'Create or update' }).click()
      await page.locator('label').filter({ hasText: 'Match' }).getByRole('combobox').click()
      await page.getByRole('option', { name: 'Identifier', exact: true }).click()
      await button('Validate import').click()
      await button('Review and confirm').click()
      const model = 'categories', locale = 'en'
      await services.api.create({ model, locale, data: { identifier: 'news', name: 'Manual', slug: 'news' } })
      await button('Import 2 create · 0 update').click()
      await button('Validate import (1)').waitFor()
      const before = (await services.api.find({ model, locale })).results
      expect(before.map(row => row.name).sort()).toEqual(['Manual', 'Music'])
      await button('Validate import (1)').click()
      await button('Review and confirm').click()
      await button('Import 0 create · 1 update').click()
      await button('Done').waitFor()
      const after = (await services.api.find({ model, locale })).results
      expect(after).toContainEqual(before.find(row => row.identifier === 'music'))
      expect(after.find(row => row.identifier === 'news')?.name).toBe('Spreadsheet')
    } finally { await browser.close() }
  }, [importExportModule]), 60000)
