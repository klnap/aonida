import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { test, expect } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'
import { Model, text, slug, telephone, measurement, select, multiSelect } from '../src/models/declarations.js'
import { createRequire } from 'node:module'
const tools = process.env.AONIDA_BROWSER_TOOLS
const origin = 'http://127.0.0.1:4178'
async function routeDashboardPage(page, client, { onApiRequest, onApiResponse, onAsset } = {}) {
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/')) {
      onApiRequest?.(request, url)
      const result = await client.fetcher(request.url(), {
        method: request.method(),
        headers: request.headers(),
        body: request.postData(),
      })
      onApiResponse?.(request, url, result)
      return route.fulfill({
        status: result.status,
        contentType: result.headers.get('content-type') || 'application/json',
        body: Buffer.from(await result.arrayBuffer()),
      })
    }
    if (/^\/dashboard\/_assets\/[A-Za-z0-9._-]+$/.test(url.pathname)) {
      onAsset?.(url.pathname)
      return route.fulfill({ path: process.env.AONIDA_BROWSER_BUILD + '/' + url.pathname.slice(11) })
    }
    if (request.resourceType() !== 'document') return route.abort()
    return route.fulfill({ path: process.env.AONIDA_BROWSER_BUILD + '/index.html' })
  })
}
const models = [
  Model({
    name: 'managed',
    dashboard: { layout: { primary: [
      { type: 'row', fields: ['title'], legend: 'Copy', collapsible: true },
      { type: 'preview', id: 'title-preview', label: 'Title preview', field: 'title' },
      'permalink', 'phone', 'weight', 'country', 'city', 'extras', 'region', 'summary',
    ] } },
    localization: 'none',
    schema: {
      title: text({ required: false }),
      permalink: slug({ source: 'title', required: false }),
      region: text({ required: { field: 'country', equals: 'PL' },
        dashboard: { condition: { and: [{ field: 'country', exists: true }, { not: { field: 'country', equals: 'DE' } }] } } }),
      summary: text({ required: false, dashboard: { readOnly: { field: 'country', equals: 'DE' } } }),
      extras: multiSelect({ required: false, options: () => ['Gift', 'Wrap'] }),
      phone: telephone({ required: false, encrypted: true, defaultCountry: 'PL', dashboard: { preferredCountries: ['PL', 'DE'] } }),
      weight: measurement({ required: false, unit: 'kg', units: ['kg', 'lb'], precision: 3 }),
      country: select({ required: false, options: ['PL', 'DE'] }),
      city: select({
        required: false,
        dependsOn: ['country'],
        options: ({ document }) => (document.country === 'PL' ? ['Warsaw'] : ['Berlin']),
      }),
    },
    lifecycle: { drafts: true, revisions: true },
  }),
]
test.runIf(tools)(
  'specialized fields in the managed collection editor',
  async () =>
    scenario(
      async (context) => {
        const { dashboard, services } = context
        const { chromium } = createRequire(tools + '/package.json')('playwright')
        const browser = await chromium.launch({ executablePath: process.env.CHROME })
        try {
          const client = await dashboard()
          const { id } = await services.api.create({
            model: 'managed',
            data: { title: 'Fixture', region: 'Mazovia', country: 'PL', weight: { value: '10', unit: 'lb' } },
          })
          const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
          page.setDefaultTimeout(10000)
          const scripts = new Map()
          const calls = []
          const errors = []
          page.on('pageerror', (err) => errors.push(err.message))

          await routeDashboardPage(page, client, {
            onApiRequest: (request, url) => calls.push(
              url.pathname.endsWith('/tags') ? request.postDataJSON().action : request.method() + ' ' + url.pathname,
            ),
            onAsset: path => {
              if (path.endsWith('.js') && !scripts.has(path)) {
                const file = process.env.AONIDA_BROWSER_BUILD + '/' + path.slice(11)
                scripts.set(path, gzipSync(readFileSync(file)).length)
              }
            },
          })

          await page.goto(origin + '/dashboard/managed')
          await page.getByText('Fixture', { exact: true }).first().waitFor()
          await page.waitForLoadState('networkidle')
          const initial = new Map(scripts)
          expect(initial.size).toBeGreaterThan(0)
          expect([...initial.keys()].some(path => /\/(telephone|measurement)-field-control-/.test(path))).toBe(false)
          await page.goto(origin + '/dashboard/managed/' + id)
          const summary = page.locator('summary').filter({ hasText: 'Copy' })
          await summary.click()
          expect(await page.locator('output[aria-label="Title preview"]').textContent()).toBe('Fixture')
          await summary.click()
          await page.locator('input[type=tel]').waitFor()
          await page.locator('input[inputmode=decimal]').waitFor()
          await page.waitForLoadState('networkidle')
          // Compare unique requested chunks. Intercepted responses do not measure wire transfer.
          const editorOnly = [...scripts].filter(([path]) => !initial.has(path))
          for (const control of ['telephone', 'measurement'])
            expect(editorOnly.some(([path]) => path.includes('/' + control + '-field-control-'))).toBe(true)
          const initialBytes = [...initial.values()].reduce((sum, size) => sum + size, 0)
          const editorBytes = editorOnly.reduce((sum, [, size]) => sum + size, 0)
          console.info('Dashboard requested JavaScript (gzip bytes)', { initialBytes, editorBytes })
          expect(calls.filter((s) => s.endsWith('field-options'))).toHaveLength(0)
          const choose = async (control, value) => {
            await control.click()
            await page.getByRole('option', { name: value, exact: true }).click()
          }
          await choose(page.locator('#field-city'), 'Warsaw')
          expect(calls.filter((s) => s.endsWith('field-options'))).toHaveLength(1)
          await choose(page.getByLabel('Measurement unit', { exact: true }), 'kg')
          const weight = page.locator('input[inputmode=decimal]')
          expect(await weight.inputValue()).toBe('4.536')
          const phone = page.locator('input[type=tel]')
          await page.getByText('Encrypted in storage', { exact: false }).first().waitFor()
          await phone.fill('512 345 678')
          await phone.press('Tab')
          const read = () => services.api.findById({ model: 'managed', id, stage: 'draft' })
          await expect
            .poll(async () => (await read()).phone, { timeout: 10000 })
            .toBe('+48512345678')
          expect((await read()).weight).toEqual({ value: '10', unit: 'lb' })
          expect((await read()).city).toBe('Warsaw')
          await weight.fill('4.25')
          await weight.press('Tab')
          await expect
            .poll(async () => (await read()).weight, { timeout: 10000 })
            .toEqual({ value: '4.25', unit: 'kg' })
          const region = page.locator('#field-region')
          const description = page.locator('#field-summary')
          expect(await region.inputValue()).toBe('Mazovia')
          expect(await region.getAttribute('aria-required')).toBe('true')
          expect(await description.isEditable()).toBe(true)
          await choose(page.locator('#field-country'), 'DE')
          await region.waitFor({ state: 'hidden' })
          expect(await description.isEditable()).toBe(false)
          await page.getByText('This choice is unavailable. Select another value.').waitFor()
          await choose(page.locator('#field-city'), 'Berlin')
          await expect.poll(async () => (await read()).city, { timeout: 10000 }).toBe('Berlin')
          expect(calls.filter((s) => s.endsWith('field-options'))).toHaveLength(2)
          await choose(page.locator('#field-extras'), 'Gift')
          await choose(page.locator('#field-extras'), 'Wrap')
          await expect.poll(async () => (await read()).extras, { timeout: 10000 }).toEqual(['Gift', 'Wrap'])
          expect((await read()).region).toBe('Mazovia')
          const title = page.locator('#field-title')
          const permalink = page.locator('#field-permalink')
          await title.fill('First title')
          await page.getByRole('heading', { name: 'First title', exact: true }).waitFor()
          expect(await page.locator('output[aria-label="Title preview"]').textContent()).toBe('First title')
          await expect.poll(() => permalink.inputValue()).toBe('first-title')
          await expect.poll(async () => (await read()).permalink, { timeout: 10000 }).toBe('first-title')
          await permalink.fill('editor-choice')
          await title.fill('Second title')
          await expect.poll(async () => {
            const saved = await read()
            return [saved.title, saved.permalink]
          }, { timeout: 10000 }).toEqual(['Second title', 'editor-choice'])
          await page.getByRole('button', { name: 'Regenerate slug', exact: true }).click()
          await expect.poll(() => permalink.inputValue()).toBe('second-title')
          await title.fill('Last title')
          await expect.poll(async () => (await read()).permalink, { timeout: 10000 }).toBe('last-title')
          expect(errors).toEqual([])
        } finally {
          await browser.close()
        }
      },
      [],
      undefined,
      undefined,
      undefined,
      { models, encryption: { key: randomBytes(32).toString('base64') } },
    ),
  90000,
)

test.runIf(tools)(
  'authenticated Dashboard sign-out is accessible in wide and narrow layouts',
  async () =>
    scenario(async ({ dashboard }) => {
      const { chromium } = createRequire(tools + '/package.json')('playwright')
      const browser = await chromium.launch({ executablePath: process.env.CHROME })
      try {
        for (const { name, width, mobile } of [
          { name: 'wide', width: 1440, mobile: false },
          { name: 'narrow', width: 390, mobile: true },
        ]) {
          const client = await dashboard()
          const page = await browser.newPage({ viewport: { width, height: 900 } })
          page.setDefaultTimeout(10000)
          const signOutCalls = []
          try {
            await routeDashboardPage(page, client, {
              onApiRequest: (request, url) => {
                if (url.pathname === '/api/auth/sign-out') signOutCalls.push({ method: request.method() })
              },
              onApiResponse: (_request, url, response) => {
                if (url.pathname === '/api/auth/sign-out') signOutCalls.at(-1).status = response.status
              },
            })

            await page.goto(origin + '/dashboard')
            await page.getByRole('main').waitFor()
            const account = page.getByRole('button', { name: 'Owner', exact: true })
            if (mobile) {
              await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
            }
            await account.waitFor({ state: 'visible' })
            await account.click()
            const signOut = page.getByRole('menuitem', { name: 'Sign out', exact: true })
            await signOut.waitFor({ state: 'visible' })
            await signOut.click()
            await page.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor()
            expect(signOutCalls, name).toEqual([{ method: 'POST', status: 200 }])
          } finally {
            await page.close()
          }
        }
      } finally {
        await browser.close()
      }
    }),
  60000,
)
