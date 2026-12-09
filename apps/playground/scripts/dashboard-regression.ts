import type { LayoutPreference } from '@aonida/cms/dashboard-contract'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { serveStatic } from '@hono/bun'
import { createCMS, localStorage } from '@aonida/cms'
import { postgres } from '@aonida/database-postgres'
import { config } from '../aonida.config.js'
import { createAdminAPI } from '@aonida/http'
import { withIsolatedFixture } from './isolated-fixture.js'

const playwrightModule = process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE
const executable = process.env.AONIDA_DASHBOARD_CHROMIUM
if (!playwrightModule || !executable) throw new Error('Set AONIDA_DASHBOARD_PLAYWRIGHT_MODULE and AONIDA_DASHBOARD_CHROMIUM to the existing Playwright module and Chromium executable.')

await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const cms = await createCMS({ ...config, database: postgres({ url }), storage: [localStorage({ directory: storageDirectory })] })
  try {
    const png = fixturePng()
    const upload = (filename: string) => cms.media.upload({ model: 'assets', filename, contentType: 'image/png', data: {}, body: new Blob([new Uint8Array(png)]).stream() })
    const uploaded = await upload('reference-check.png')
    const target = { model: 'assets', id: uploaded.document.id }
    assert.equal((await cms.media.usage(target)).ready, false)
    assert.equal((await cms.media.deleteMany([target]))[0]?.errorReason, 'mediaReferenceIndexUnavailable')
    const illustration = { model: 'assets', assetId: target.id, framing: {} }
    const owner = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: 'Media reference owner', illustration } })
    const rebuild = await cms.media.reconcile()
    assert(!rebuild.issues.some(issue => issue.status === 'index-failed' || issue.status === 'cleanup-failed'))
    assert.equal((await cms.media.usage(target)).ready, true)
    assert.equal((await cms.media.usage(target)).working, 1)
    assert.equal((await cms.media.deleteMany([target]))[0]?.errorReason, 'mediaDeleteReferences')
    const removed = await cms.api.update({ model: 'articles', id: owner.id, locale: 'pl', expectedVersion: owner.version!, data: { illustration: null } })
    const afterRemoval = await cms.media.usage(target)
    assert.equal(afterRemoval.working, 0)
    assert(afterRemoval.historical > 0)
    assert.equal((await cms.media.deleteMany([target]))[0]?.status, 'blocked')
    await cms.api.delete({ model: 'articles', id: owner.id, expectedVersion: removed.version! })
    assert((await cms.media.usage(target)).historical > 0)
    assert.equal((await cms.media.deleteMany([target]))[0]?.status, 'blocked')
    const unreferenced = await upload('unreferenced.png')
    const unusedTarget = { model: 'assets', id: unreferenced.document.id }
    assert.equal((await cms.media.deleteMany([unusedTarget]))[0]?.status, 'deleted')
    assert.equal(await cms.media.stat(unusedTarget), null)
    console.log('Media reference lifecycle passed: fail closed, reconcile, retained history, and unreferenced physical deletion.')

    const fixtureMedia = await upload('browser-fixture.png')
    const category = await cms.api.create({ model: 'categories', data: { identifier: 'browser' } })
    await cms.api.update({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: category.version!, data: { name: 'Browser category' } })
    const other = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: 'Other document' } })
    const draft = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: 'Original Polish', externalId: 'shared-base', seo: { metaTitle: 'Polish meta', canonicalUrl: 'https://example.test/base' }, illustration: { model: 'assets', assetId: fixtureMedia.document.id, framing: {} } } })
    const keyboardPublish = await cms.api.create({ model: 'articles', locale: 'pl', data: { title: 'Keyboard publish' } })
    const english = await cms.api.createLocale({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: draft.version!, data: { title: 'Original English', seo: { metaTitle: 'English meta' } } })
    const published = await cms.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: english.version!, includeShared: true })
    await cms.api.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: published.version! })

    // Isolated fixture database only: a fixed fixture principal stands in for a session. The server never uses this.
    const fixtureAuthentication = {
      recoveryEnabled: false, otpEnabled: false, minPasswordLength: 15,
      principal: async () => ({ status: 'ok' as const, setCookies: [], principal: { type: 'user' as const, id: 'user:fixture', name: 'Fixture', email: 'fixture@example.test', administrator: true as const, permissions: [] } }),
      humanPrincipal: async () => ({ status: 'ok' as const, setCookies: [], principal: { type: 'user' as const, id: 'user:fixture', name: 'Fixture', email: 'fixture@example.test', administrator: true as const, permissions: [] } }),
      listCredentials: async () => [], createCredential: async () => { throw new Error('Not available in the fixture.') },
      updateCredential: async () => false, rotateCredential: async () => undefined, revokeCredential: async () => false,
      remote: undefined,
      handle: async () => new Response(null, { status: 404 }),
      status: async () => ({ schema: 'available' as const, administrator: 'provisioned' as const }),
      provisionFirstAdministrator: async () => { throw new Error('Not available in the fixture.') },
      establishInvitedAccount: async () => { throw new Error('Not available in the fixture.') },
      revokeUserSessions: async () => undefined,
      listUserSessions: async () => [],
      revokeUserSession: async () => false,
      resolveClientAddress: (_request: Request, socketAddress: string | undefined) => socketAddress,
      layouts: {
        get: async () => ({}),
        savePersonal: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
        deletePersonal: async () => undefined,
        saveProject: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
        deleteProject: async () => 'ok' as const,
      },
    }

    const app = createAdminAPI(cms, { allowLocalMutations: true, authentication: fixtureAuthentication })
    const assets = join(import.meta.dir, '../.aonida/build/dashboard/')
    app.get('/dashboard/_assets/*', serveStatic({
      root: assets,
      rewriteRequestPath: path => path.slice('/dashboard/'.length),
    }), context => context.notFound())
    app.get('/dashboard/*', async context => context.html(await Bun.file(join(assets, 'index.html')).text()))
    const server = Bun.serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    try {
      const job = Bun.spawn([process.execPath, join(import.meta.dir, 'dashboard-regression.mjs')], {
        stdout: 'inherit', stderr: 'inherit',
        env: { ...process.env, AONIDA_DASHBOARD_FIXTURE_ORIGIN: server.url.origin, AONIDA_DASHBOARD_FIXTURE_IDS: JSON.stringify({ draft: draft.id, other: other.id, category: category.id, keyboardPublish: keyboardPublish.id, media: fixtureMedia.document.id }) },
      })
      assert.equal(await job.exited, 0, 'Dashboard browser regression scenarios failed.')
    } finally { server.stop(true) }
  } finally { await cms.close() }
})

function fixturePng(): Buffer {
  const chunk = (name: string, data: Buffer) => {
    const type = Buffer.from(name)
    const body = Buffer.concat([type, data])
    const output = Buffer.alloc(12 + data.length)
    output.writeUInt32BE(data.length, 0); body.copy(output, 4); output.writeUInt32BE(crc32(body), 8 + data.length)
    return output
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(2, 0); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 6
  const pixels = Buffer.from([0, 240, 40, 40, 255, 0, 0, 0, 255, 0, 40, 220, 40, 255, 240, 200, 30, 255])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
