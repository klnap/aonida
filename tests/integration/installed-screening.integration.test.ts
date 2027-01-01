import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vite-plus/test'
import { migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'
import { installPackedConsumer } from './packed-consumer.js'

test('installed password policy preserves credentials and recovery proofs on refusal', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'aonida-screening-'))
  try {
    await installPackedConsumer(cwd)
    await writeFile(join(cwd, 'screen.mjs'), String.raw`
      import assert from 'node:assert/strict'
      import { createHash, randomUUID } from 'node:crypto'
      import { readFileSync } from 'node:fs'
      import { passwordBaseline } from './node_modules/aonida/dist/packages/modules/auth/password-baseline.js'
      import { Config } from 'aonida'
      import { createAppHost } from './node_modules/aonida/dist/packages/aonida/src/application/instance.js'

      const digest = value => createHash('sha256').update(value).digest('hex')
      // Report only a fixed phase on failure, never errors containing credentials or proofs.
      let phase = 'configuration'
      process.on('uncaughtException', () => { process.stdout.write(phase); process.exit(1) })
      assert.equal(new Set(passwordBaseline).size, 5404)
      assert.equal(digest(passwordBaseline.join('')), '15e54731ddb2472131ee9e82b7b40294c1653bc0211bc2fe62d88c7a4ae0fb0e')
      assert.match(readFileSync('./node_modules/aonida/dist/third-party/pwdb-MIT.txt', 'utf8'), /MIT License/)
      const denied = '1'.repeat(15)
      const additional = randomUUID()
      const excluded = digest(additional)
      const unranked = Array.from({ length: 5404 }, () => digest(randomUUID()))
      for (const passwordBlocklistSha256 of [null, [], [excluded], unranked]) {
        assert.throws(() => Config({ authentication: { passwordBlocklistSha256 } }), /passwordBlocklistSha256/)
      }
      assert.throws(() => Config({ authentication: { blockedPasswordSha256: ['invalid'] } }), /blockedPasswordSha256/)
      const baseURL = 'http://127.0.0.1:4178'
      let token
      const delivery = { name: 'capture', delivers: true, async send(message) {
        token = message.html?.split('reset-password#token=')[1]?.split(/[^a-zA-Z0-9_-]/)[0]
        return { accepted: true }
      } }
      phase = 'startup'
      const host = await createAppHost({
        models: [], database: { url: process.env.DATABASE_URL, migrations: process.env.FIXTURE_MIGRATIONS },
        providers: { email: { from: 'cms@example.test', adapter: delivery } },
        authentication: { baseURL, secret: randomUUID(), blockedPasswordSha256: [excluded] },
      }, { production: false })
      try {
        const auth = host.authentication
        const access = host.services.accessManagement
        const post = (path, body, cookie = '') => auth.handle(new Request(baseURL + '/api/auth/' + path, {
          method: 'POST', headers: { origin: baseURL, cookie, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }), body.email === 'reader@example.test' ? '127.0.0.2' : '127.0.0.1')
        const login = async (email, password) => {
          const result = await post('sign-in/email', { email, password })
          assert.equal(result.status, 200)
          return result.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
        }
        const blocked = async response => {
          assert.equal(response.status, 400)
          assert.equal((await response.json()).code, 'PASSWORD_BLOCKED')
        }
        const email = 'owner@example.test'
        const password = randomUUID()
        phase = 'setup'
        await assert.rejects(auth.provisionSuperAdmin({ name: 'Owner', email, password: additional }), /Choose a different password/)
        await assert.rejects(auth.provisionSuperAdmin({ name: 'Owner', email, password: denied }), /Choose a different password/)
        await auth.provisionSuperAdmin({ name: 'Owner', email, password })
        const cookie = await login(email, password)
        const session = () => auth.actor(new Request(baseURL, { headers: { cookie } }))
        phase = 'operator refusal'
        await assert.rejects(auth.operatorResetPassword(email, denied), /Choose a different password/)
        assert.equal((await session()).status, 'ok')
        await login(email, password)
        phase = 'change'
        await blocked(await post('change-password', { currentPassword: password, newPassword: denied }, cookie))
        assert.equal((await session()).status, 'ok')
        const changed = randomUUID()
        assert.equal((await post('change-password', { currentPassword: password, newPassword: changed }, cookie)).status, 200)
        await login(email, changed)
        phase = 'operator recovery'
        await auth.operatorResetPassword(email, password)
        await login(email, password)
        phase = 'invitation'
        const [owner] = await access.lookupActiveUsers({ query: email, limit: 1 })
        const reader = { email: 'reader@example.test', firstName: 'Read', lastName: 'Only' }
        const invitation = await access.createInvitation({ email: reader.email, expiresInDays: 1, actorId: owner.id })
        await assert.rejects(auth.establishInvitedAccount({ ...reader, password: denied }), /Choose a different password/)
        const initial = randomUUID()
        const userId = await auth.establishInvitedAccount({ ...reader, password: initial })
        await access.acceptInvitation({ token: invitation.token, userId, firstName: reader.firstName, lastName: reader.lastName })
        phase = 'email reset'
        assert.equal((await post('request-password-reset', { email: reader.email })).status, 200)
        assert.ok(token)
        await blocked(await post('reset-password', { token, newPassword: denied }))
        phase = 'retained login'
        await login(reader.email, initial)
        phase = 'reuse proof'
        const restored = randomUUID()
        assert.equal((await post('reset-password', { token, newPassword: restored })).status, 200)
        phase = 'restored login'
        await login(reader.email, restored)
      } finally { await host.close() }
    `)
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      const result = spawnSync('bun', ['screen.mjs'], {
        cwd, timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
        env: {
          PATH: process.env.PATH, HOME: cwd, DATABASE_URL: url, FIXTURE_MIGRATIONS: playgroundMigrations,
        },
      })
      const phases = ['configuration', 'startup', 'setup', 'operator refusal', 'change', 'operator recovery', 'invitation', 'email reset', 'retained login', 'reuse proof', 'restored login']
      const phase = phases.find(value => value === result.stdout) ?? 'consumer process'
      expect(result.status, phase).toBe(0)
    })
  } finally { await rm(cwd, { force: true, recursive: true }) }
}, 210_000)
