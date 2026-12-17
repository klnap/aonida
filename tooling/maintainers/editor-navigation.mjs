// Disposable bilingual Article fixture, two en/pl drafts and editor credentials.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const [tools, port, consent] = process.argv.slice(2)
assert.equal(consent, '--disposable')
assert.match(port, /^[1-9]\d{0,4}$/)
const origin = new URL('http://127.0.0.1:' + port).origin
const require = createRequire(resolve(tools, 'package.json'))
const { chromium } = require('playwright')
const password = process.env.AONIDA_FIXTURE_PASSWORD
assert.ok(password)
const browser = await chromium.launch({ executablePath: process.env.CHROME })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.setDefaultTimeout(15000)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first()
  await page.goto(origin + '/dashboard/')
  await page.locator('input[type=email]').fill('editor@example.test')
  await page.locator('input[type=password]').fill(password)
  await page.keyboard.press('Enter')
  await text('Articles').waitFor()
  // DOCS lists First article / Pierwszy tekst and Second article / Drugi tekst in that order.
  const [first, second] = process.env.DOCS.split(',')
  assert.ok(first && second && first !== second)
  const url = (id) => origin + '/dashboard/article/' + encodeURIComponent(id) + '?locale=en'
  const editor = page.getByRole('textbox', { name: /Title/ }).first()
  const verify = async (value) => {
    await page.waitForFunction(
      (value) =>
        Array.from(document.querySelectorAll('input')).some((input) => input.value === value),
      value,
    )
    assert.equal(await editor.inputValue(), value)
  }
  await page.goto(url(first))
  await verify('First article')
  const pending = []
  const writes = []
  await page.route(origin + '/api/admin/models/article/documents/*', async (route) => {
    const req = route.request()
    if (req.method() !== 'PATCH') return route.continue()
    const hold = pending.shift()
    writes.push({ path: new URL(req.url()).pathname, ...req.postDataJSON() })
    const response = hold?.reject ? undefined : await route.fetch()
    if (hold) {
      hold.started.resolve()
      await hold.release.promise
    }
    if (response) await route.fulfill({ response })
    else
      await route.fulfill({
        status: 400,
        json: { error: { code: 'INVALID_OPERATION', message: 'Rejected edit' } },
      })
  })
  async function edit(value, reject = false) {
    const hold = { started: Promise.withResolvers(), release: Promise.withResolvers(), reject }
    pending.push(hold)
    await editor.fill(value)
    await editor.blur()
    await hold.started.promise
    return hold.release.resolve
  }
  const releaseEnglish = await edit('English saved')
  await page.locator('[aria-label^="Content locale"]').click()
  await text('Polski').click()
  releaseEnglish()
  await verify('Pierwszy tekst')
  assert.equal(writes[0].locale, 'en')
  const releasePolish = await edit('Polski zapis')
  await editor.fill('Nowszy tekst')
  await text('Articles').click()
  releasePolish()
  await text('Create Article').waitFor()
  assert.equal(writes.length, 3)
  assert.equal(writes[2].expectedVersion, writes[1].expectedVersion + 1)
  assert.ok(writes.every((write) => write.path.endsWith('/' + first)))
  assert.equal(writes[2].locale, 'pl')
  await text('Drugi tekst').click()
  await verify('Drugi tekst')
  const reject = await edit('Preserve after failure', true)
  await text('Articles').click()
  reject()
  await text('Keep editing').click()
  await verify('Preserve after failure')
  await text('Try again').click()
  await text('Saved').waitFor()
  assert.deepEqual(writes[4], writes[3])
  assert.ok(writes[4].path.endsWith('/' + second))
  for (const [id, en, pl] of [
    [first, 'English saved', 'Nowszy tekst'],
    [second, 'Second article', 'Preserve after failure'],
  ]) {
    await page.goto(url(id))
    await verify(en)
    await page.locator('[aria-label^="Content locale"]').click()
    await text('Polski').click()
    await verify(pl)
  }
  // A read already answered by the server can still be outstanding when leaving the editor.
  const started = Promise.withResolvers(),
    release = Promise.withResolvers(),
    done = Promise.withResolvers()
  await page.route(
    origin + '/api/admin/models/article/documents/' + second + '?*',
    async (route) => {
      const response = await route.fetch()
      started.resolve()
      await release.promise
      try {
        await route.fulfill({ response })
      } finally {
        done.resolve()
      }
    },
    { times: 1 },
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await started.promise
  await text('Articles').click()
  await text('Nowszy tekst').click()
  await verify('Nowszy tekst')
  release.resolve()
  await done.promise
  await verify('Nowszy tekst')
  assert.equal(new URL(page.url()).pathname, '/dashboard/article/' + first)
  assert.equal(writes.length, 5)
} finally {
  await browser.close()
}
