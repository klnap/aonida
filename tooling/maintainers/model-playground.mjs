// Run against a disposable migrated Playground with English controls and Polish content.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const [tools,port,consent] = process.argv.slice(2)
assert.equal(consent, '--disposable')
assert.equal(process.env.AONIDA_VERIFICATION_DATABASE, '1')
assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/aonida_verification_[a-f0-9]{12}$/)
assert.match(port,/^[1-9]\d{0,4}$/)
const password = process.env.AONIDA_FIXTURE_PASSWORD
assert.ok(password)
const origin = new URL('http://127.0.0.1:'+port).origin
const { chromium } = createRequire(resolve(tools,'package.json'))('playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({serviceWorkers:'block'})
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', e => errors.push(e.name))
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(origin+'/dashboard/')
  await page.locator('input[type=email]').fill('editor@example.test')
  const setup = page.getByText('Create the Super Admin',{exact:true})
  if (await setup.isVisible()) await page.locator('input:not([type]),input[type=text]').first().fill('Test Editor')
  for (const field of await page.locator('input[type=password]').all()) await field.fill(password)
  await page.locator('button[type=submit]').first().click()
  await page.locator('a[href*="/site-settings"]').first().click()
  await page.getByText('Singleton not created',{exact:true}).waitFor()
  await page.locator('a[href*="/articles"]').first().click()
  await page.getByRole('button',{name:'Create Article'}).first().click()
  const initial = 'Museum '+randomUUID()
  await page.locator('#field-title').fill(initial)
  await page.waitForFunction(value=>document.getElementById('field-heading')?.value===value,initial.toUpperCase())
  await page.getByRole('button',{name:'Create draft'}).click()
  const title = page.locator('input[id^="field-translations."][id$=".title"]:visible')
  await title.waitFor()
  assert.equal(await title.inputValue(),initial)
  const writes = []
  const started = Promise.withResolvers()
  await page.route(origin+'/api/admin/models/articles/documents/*', async route=>{
    const req = route.request()
    if (req.method()!=='PATCH') return route.continue()
    const { data, expectedVersion } = req.postDataJSON()
    writes.push({title:data.title,expectedVersion})
    if (writes.length===1) {
      started.resolve()
      await new Promise(resolve=>setTimeout(resolve,1500))
    }
    await route.continue()
  })
  const later = initial+' later'
  const saved = page.waitForResponse(response=> response.request().method()==='PATCH' &&
    response.request().postDataJSON().data.title===later)
  await title.fill(initial+' first')
  await Promise.race([started.promise,saved])
  await title.fill(later)
  assert.equal((await saved).status(),200)
  assert.equal(writes.length,2)
  assert.equal(writes[1].expectedVersion,writes[0].expectedVersion+1)
  await page.reload()
  await title.waitFor()
  assert.equal(await title.inputValue(),later)
  assert.deepEqual(errors,[])
  console.log('Singleton navigation, reactive heading, draft, pending edit, version and reload passed')
} finally { await browser.close() }
