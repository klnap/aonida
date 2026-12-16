// Run only against a disposable English starter. Publishes an article, updates the fixture profile and assigns a new role to an empty team.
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
  await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first()
  const findings = []
  async function check(view, ready) {
    await ready.waitFor({ state: 'visible' })
    const violations = await page.evaluate(async () => {
      await document.fonts.ready
      // Sample fully painted toasts and overlays, including their text contrast.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
          .map((a) => a.finished),
      )
      const result = await window.axe.run()
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map((n) => n.target),
      }))
    })
    console.log(view, violations.length)
    if (violations.length) findings.push({ view, violations })
  }
  await page.goto(origin + '/dashboard/')
  const email = page.locator('input[type=email]')
  await check('login', email)
  await email.fill('editor@example.test')
  await page.locator('input[type=password]').fill(password)
  await page.keyboard.press('Enter')
  await check('navigation', text('Articles'))
  await text('Articles').click()
  await check('list', text('Create Article'))
  await text('Create Article').click()
  const title = page.locator('#field-title')
  await check('creation', title)
  await title.fill('x')
  await text('Create draft').click()
  await check('validation', page.getByText(/Too small/).first())
  await title.fill('Browser qualification ' + crypto.randomUUID())
  await text('Create draft').click()
  await check('draft', text('Publish'))
  await text('Publish').click()
  await check('publication', text('Published'))
  await text('Settings').click()
  await check('settings', text('Add locale'))
  await text('Access Management').click()
  await check('access', text('Users'))
  assert.deepEqual(findings, [])
  await checkAccessContracts(page)
} finally {
  await browser.close()
}

async function checkAccessContracts(page) {
  const local = createRequire(resolve('package.json'))
  const Ajv = local('ajv/dist/2020.js').Ajv2020
  const spec = local('./docs/management-openapi.json')
  const ajv = new Ajv({ strict: false, validateFormats: false })
  async function request(path, name, body, method = body ? 'PUT' : 'GET') {
    const r = await page.request.fetch(origin + '/api/admin/management/v1' + path, {
      method,
      headers: { origin },
      data: body,
      maxRedirects: 0,
    })
    console.log(name, r.status())
    assert.ok(r.ok())
    const json = await r.json()
    const ok = ajv.compile({ components: spec.components, $ref: '#/components/schemas/' + name })
    if (!ok(json)) {
      console.log(ok.errors)
      throw Error(name)
    }
    return json
  }
  const { profile } = await request('/account/profile', 'AccountProfileResponse')
  const replacement = {
    firstName: 'Fixture',
    lastName: 'Editor',
    profile: {},
    expectedVersion: profile.version,
  }
  const changed = await request('/account/profile', 'AccountProfileResponse', replacement)
  assert.equal(changed.profile.version, profile.version + 1)
  const label = 'Review ' + crypto.randomUUID()
  const { team } = await request('/access/teams', 'AccessTeamResponse', { name: label }, 'POST')
  const { role } = await request(
    '/access/roles',
    'AccessRoleResponse',
    { name: label, permissions: ['documents:read'] },
    'POST',
  )
  const { roles } = await request('/access/team-role-options', 'AccessAssignableTeamRolesResponse')
  assert.ok(roles.some((r) => r.id === role.id))
  const path = '/access/teams/' + team.id + '/roles'
  await request(path, 'AccessTeamRolesChangeResponse', { addRoleIds: [role.id], removeRoleIds: [] })
  assert.deepEqual(
    (await request(path, 'AccessTeamRolesResponse')).roles.map((r) => r.id),
    [role.id],
  )
  assert.equal(
    (await request('/access/roles/' + role.id + '/teams', 'AccessRoleTeamsResponse')).teams[0].id,
    team.id,
  )
}
