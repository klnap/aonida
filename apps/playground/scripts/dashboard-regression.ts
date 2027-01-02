import { SQL } from 'bun'
import { createAppServices, actorOperationContext } from 'aonida/internal'
import type { LayoutPreference } from 'aonida/dashboard-contract'
import assert from 'node:assert/strict'
import { createHash, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { serveStatic } from '@hono/bun'
import { compileAppSchema, localStorage, Model } from 'aonida'
import { boolean, reference } from 'aonida/fields'
import { sanityStorage, type SanityStorageClient } from 'aonida/storage/sanity'
import { compilePostgresSchema, diffSchema, postgres } from 'aonida/database/postgres'
import cloudflareUploadWorker from '@aonida/cloudflare-upload'
import { config } from '../app.config.js'
import { createAdminAPI } from 'aonida'
import { withIsolatedFixture } from './isolated-fixture.js'

const playwrightModule = process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE
const executable = process.env.AONIDA_DASHBOARD_CHROMIUM
const presentation = process.argv.includes('--presentation')
const secret = process.env.MY_CUSTOM_SECRET
if (presentation && (!secret || secret.length < 24)) throw new Error('Provide MY_CUSTOM_SECRET for Presentation.')
if (!presentation && (!playwrightModule || !executable)) throw new Error('Set AONIDA_DASHBOARD_PLAYWRIGHT_MODULE and AONIDA_DASHBOARD_CHROMIUM to the existing Playwright module and Chromium executable.')

const editorial = process.argv.includes('--editorial')
const preview = process.env.AONIDA_PLAYGROUND_PREVIEW
const previewReaderToken = preview ? crypto.randomUUID() : undefined
const previewReviewModel = Model({
  name: 'articleReview',
  localization: 'none',
  lifecycle: { drafts: false, revisions: false },
  labels: { singular: 'Article review', plural: 'Article reviews' },
  schema: {
    article: reference('articles', { required: true, localized: false }),
    approved: boolean({ required: false, localized: false, defaultValue: false, label: 'Approved for review' }),
  },
})
try {
await withIsolatedFixture(async ({ url, storageDirectory }) => {
  const mediaProvider = process.env.AONIDA_DASHBOARD_MEDIA_PROVIDER ?? 'local'
  const uploadSecret = 'dashboard-media-fixture-secret-with-32-bytes-minimum'
  const sanity = mediaProvider === 'local' ? undefined : createFixtureSanityStorage()
  const workerEnvironment: Record<string, string> | undefined = mediaProvider === 'sanity-cloudflare' ? {
    CMS_BASE_URL: 'http://127.0.0.1:1', SANITY_PROJECT_ID: 'testproject', SANITY_DATASET: 'testdataset',
    SANITY_STORAGE_ID: 'sanity', SANITY_API_TOKEN: 'test-only-dashboard-worker-token', SANITY_UPLOAD_SECRET: uploadSecret,
    ALLOW_LOCAL_HTTP: 'true', ALLOWED_ORIGINS: '*',
  } : undefined
  if (mediaProvider !== 'local' && mediaProvider !== 'sanity-native' && mediaProvider !== 'sanity-cloudflare') throw new Error('AONIDA_DASHBOARD_MEDIA_PROVIDER must be local, sanity-native, or sanity-cloudflare.')
  const workerServer = workerEnvironment ? Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => cloudflareUploadWorker.fetch(request, workerEnvironment) }) : undefined
  const storage = sanity?.adapter ?? localStorage({ directory: storageDirectory })
  const previewStorage = preview ? localStorage({ id: 'content-transfer', directory: join(storageDirectory, 'transfer'), durable: true }) : undefined
  const originalFetch = globalThis.fetch
  let cms: Awaited<ReturnType<typeof createAppServices>> | undefined
  const fixtureConfig = {
    ...config,
    ...(presentation && { presentation: { url: 'http://127.0.0.1:3144', secret: secret! } }),
    models: [...config.models.map(model => presentation && model.id === 'categories' ? { ...model, presentation: false } : editorial && model.id === 'site-settings' ? {
      ...model,
      fields: model.fields.map(field => field.name === 'siteName' && field.type === 'text' ? { ...field, minLength: 3 } : field),
      admin: { ...model.admin, layout: [
        { type: 'row', fields: ['siteName', 'websiteLocales'] },
        { type: 'row', fields: ['defaultWebsiteLocale'], aside: true },
      ] as const },
    } : model.id !== 'articles' ? model : {
      ...model,
      fields: model.fields.map(field => field.name === 'title' && field.type === 'text'
        ? { ...field, minLength: 3, maxLength: 32 }
        : field.name === 'externalId' && field.type === 'text'
          ? { ...field, minLength: 2, maxLength: 24 }
          : field.name === 'excerpt' && field.type === 'textarea'
            ? { ...field, minLength: 2, maxLength: 32, admin: { ...field.admin, condition: { field: 'featured', equals: true } } }
            : field),
    }), ...(preview ? [previewReviewModel] : [])],
  }
  if (preview) {
    const schema = compilePostgresSchema(compileAppSchema(fixtureConfig))
    const fixtureDatabase = new SQL(url, { max: 1 })
    try {
      const [existingReviewTable] = await fixtureDatabase`SELECT to_regclass('public.article_review_records') AS relation`
      if (existingReviewTable?.relation) throw new Error('The disposable fixture already contains the preview review table.')
      const statements = await diffSchema({ url, schema })
      const plannedDrops = statements.filter(statement => /\bDROP\s+(?:TABLE|COLUMN)\b/i.test(statement))
      const unexpectedDrops = plannedDrops.filter(statement =>
        !(/ALTER TABLE/i.test(statement) && /article_review_records/i.test(statement) && /DROP COLUMN "article"/i.test(statement)))
      if (unexpectedDrops.length || plannedDrops.length > 1) {
        throw new Error('The task preview fixture schema plan contains destructive changes.')
      }
      await fixtureDatabase.begin(async tx => { for (const statement of statements) await tx.unsafe(statement) })
    }
    finally { await fixtureDatabase.close() }
  }
  try {
    cms = await createAppServices({ ...fixtureConfig, database: postgres({ url, receiptScope: 'dashboard-regression' }), providers: {
      ...fixtureConfig.providers,
      storage: { ...fixtureConfig.providers?.storage, media: storage, ...(previewStorage && { private: previewStorage }) },
      ...(workerServer ? { upload: { id: 'cloudflare', endpoint: workerServer.url.origin, storage: 'sanity', protocol: 'sanity-assets-v1', secret: uploadSecret, maxSizeBytes: 90_000_000 } } : {}),
    } })
    const runtime = cms
    if (preview) console.log(JSON.stringify({ previewStage: 'runtime-ready' }))
    if (sanity) globalThis.fetch = sanity.fetch(originalFetch)
    const png = fixturePng()
    const upload = (filename: string) => runtime.media.upload({ model: 'assets', filename, contentType: 'image/png', data: {}, body: new Blob([new Uint8Array(png)]).stream() })
    let uploaded
    try { uploaded = await upload('reference-check.png') }
    catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' &&
        /^[A-Z0-9_]{2,32}$/.test(error.code) ? error.code : undefined
      console.error(JSON.stringify({ previewFailure: 'media-upload', errorName: error instanceof Error ? error.name : 'unknown', ...(code && { code }) }))
      throw error
    }
    if (preview) console.log(JSON.stringify({ previewStage: 'media-uploaded' }))
    const target = { model: 'assets', id: uploaded.document.id }
    assert.equal((await runtime.media.usage(target)).ready, false)
    assert.equal((await runtime.media.deleteMany([target]))[0]?.errorReason, 'mediaReferenceIndexUnavailable')
    const illustration = { model: 'assets', assetId: target.id, framing: {} }
    const owner = await runtime.api.create({ model: 'articles', locale: 'pl', data: { title: 'Media reference owner', illustration } })
    const rebuild = await runtime.media.reconcile()
    assert(!rebuild.issues.some(issue => issue.status === 'index-failed' || issue.status === 'cleanup-failed'))
    assert.equal((await runtime.media.usage(target)).ready, true)
    assert.equal((await runtime.media.usage(target)).working, 1)
    assert.equal((await runtime.media.deleteMany([target]))[0]?.errorReason, 'mediaDeleteReferences')
    const removed = await runtime.api.update({ model: 'articles', id: owner.id, locale: 'pl', expectedVersion: owner.version!, data: { illustration: null } })
    const afterRemoval = await runtime.media.usage(target)
    assert.equal(afterRemoval.working, 0)
    assert(afterRemoval.historical > 0)
    assert.equal((await runtime.media.deleteMany([target]))[0]?.status, 'blocked')
    await runtime.api.delete({ model: 'articles', id: owner.id, expectedVersion: removed.version! })
    assert((await runtime.media.usage(target)).historical > 0)
    assert.equal((await runtime.media.deleteMany([target]))[0]?.status, 'blocked')
    const unreferenced = await upload('unreferenced.png')
    const unusedTarget = { model: 'assets', id: unreferenced.document.id }
    assert.equal((await runtime.media.deleteMany([unusedTarget]))[0]?.status, 'deleted')
    assert.equal(await runtime.media.stat(unusedTarget), null)
    console.log('Media reference lifecycle passed: fail closed, reconcile, retained history, and unreferenced physical deletion.')

    const fixtureMedia = await upload('browser-fixture.png')
    const usage = { model: 'assets', assetId: fixtureMedia.document.id, framing: {} }
    const storyContent = { type: 'doc', content: ['first-image', 'second-image'].map(id => ({
      type: 'mediaImage', attrs: { id, usage },
    })) }
    const story = await runtime.api.create({ model: 'articles', locale: 'en', data: {
      title: 'Repeated image', richContent: storyContent,
    } })
    await runtime.api.createLocale({
      model: 'articles', id: story.id, locale: 'pl', expectedVersion: story.version!,
      data: { title: 'Powtórzony obraz', richContent: storyContent },
    })
    if (editorial || process.env.AONIDA_LOCALE_RACE_ONLY === '1') await runtime.api.update({ model: 'site-settings', data: { siteName: 'Editorial fixture' } })
    const category = await runtime.api.create({ model: 'categories', data: { identifier: 'browser' } })
    await runtime.api.update({ model: 'categories', id: category.id, locale: 'pl', expectedVersion: category.version!, data: { name: 'Browser category' } })
    const other = await runtime.api.create({ model: 'articles', locale: 'pl', data: { title: 'Other document', ...(presentation && { slug: 'inny-artykul' }) } })
    const draft = await runtime.api.create({ model: 'articles', locale: 'pl', data: { title: 'Original Polish', ...(presentation && { slug: 'moj-artykul' }), externalId: 'shared-base', seo: { metaTitle: 'Polish meta', canonicalUrl: 'https://example.test/base' }, illustration: { model: 'assets', assetId: fixtureMedia.document.id, framing: {} } } })
    const keyboardData = preview
      ? { title: 'Keyboard publish', externalId: 'task-2026-01-01-' + createHash('sha256').update('aonida-preview-346-seed-1').digest('hex').slice(0, 8) }
      : { title: 'Keyboard publish' }
    const keyboardPublish = await runtime.api.create({ model: 'articles', locale: 'pl', data: keyboardData })
    const approval = preview ? await runtime.api.create({ model: 'articleReview', data: { article: keyboardPublish.id, approved: false } }) : undefined
    const english = await runtime.api.createLocale({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: draft.version!, data: { title: 'Original English', ...(presentation && { slug: 'my-article' }), seo: { metaTitle: 'English meta' } } })
    const published = await runtime.api.publish({ model: 'articles', id: draft.id, locale: 'pl', expectedVersion: english.version!, includeShared: true })
    await runtime.api.publish({ model: 'articles', id: draft.id, locale: 'en', expectedVersion: published.version! })

    // Editor coordination verifies both the session and the administrator grant in PostgreSQL.
    const browserApp = async (userId: string, returning = false) => {
      const sessionId = crypto.randomUUID()
      const email = userId + '@example.test'
      const sql = new SQL(url, { max: 1 })
      try {
        await sql.begin(async tx => {
          if (!returning) {
            await tx`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${userId}, 'Fixture', ${email}, true)`
            if (userId === 'fixture') await tx`INSERT INTO public.cms_administrators (user_id, origin) VALUES (${userId}, 'first-administrator')`
            await tx`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${userId}, 'Fixture', 'Editor', 'active')`
            if (preview) {
              for (const [id, name, email] of [
                ['preview-reader', 'Preview reader', 'preview-reader@example.test'],
              ]) {
                await tx`INSERT INTO public."user" (id, name, email, "emailVerified") VALUES (${id}, ${name}, ${email}, true)`
                await tx`INSERT INTO public.cms_users (user_id, first_name, last_name, status) VALUES (${id}, ${name}, 'Fixture', 'active')`
              }
            }
          }
          await tx`INSERT INTO public.session (id, "userId", token, "createdAt", "updatedAt", "expiresAt")
            VALUES (${sessionId}, ${userId}, ${crypto.randomUUID()}, now(), now(), now() + interval '1 hour')`
        })
      } finally { await sql.close() }
      // Synthetic sessions exercise server-side grants without a real sign-in flow.
      if (userId !== 'fixture') {
        const role = await runtime.accessManagement.createRole({ name: 'Session fixture editor', actorId: 'fixture',
          permissions: ['documents:read', 'documents:write', 'model.articles:read', 'model.articles:update',
            'field.articles.title:read', 'field.articles.title:write'] })
        await runtime.accessManagement.assignRoles({ userId, roleIds: [role.id], actorId: 'fixture' })
      }
      if (preview) {
        const articleFieldReads = runtime.permissions.all().map(permission => permission.id)
          .filter(permission => permission.startsWith('field.articles.') && permission.endsWith(':read'))
        const targetFieldReads = runtime.permissions.all().map(permission => permission.id)
          .filter(permission => (permission.startsWith('field.categories.') || permission.startsWith('field.assets.')) && permission.endsWith(':read'))
        const approvalReads = runtime.permissions.all().map(permission => permission.id)
          .filter(permission => permission.toLowerCase().includes('articlereview') && permission.endsWith(':read'))
        const readerRole = await runtime.accessManagement.createRole({ name: 'Preview reader', description: 'Read-only task preview fixture.',
          permissions: [...new Set(['schema:read', 'content:draft', 'documents:read', 'media:read', 'model.articles:read', 'model.assets:read',
            ...articleFieldReads, ...targetFieldReads, ...approvalReads])], actorId: userId })
        await runtime.accessManagement.assignRoles({ userId: 'preview-reader', roleIds: [readerRole.id], actorId: userId })
      }
      const access = await runtime.accessManagement.resolveUser(userId)
      assert(access?.status === 'active')
      const fixtureActor = Object.freeze({ type: 'user' as const, id: `user:${userId}` as const, name: 'Fixture', email,
        superAdmin: access.superAdmin, permissions: access.permissions, roles: access.roles.map(role => role.id) })
      const commentSelection = process.env.AONIDA_COMMENT_SELECTION_ONLY === '1'
      const reviewer = Object.freeze({ ...fixtureActor, id: 'user:fixture-reviewer', name: 'Fixture reviewer', email: 'reviewer@example.test' })
      const actorFor = (request: Request) => commentSelection && request.headers.get('x-aonida-fixture-reviewer') === '1' &&
        new URL(request.url).pathname.endsWith('/comments') ? reviewer : fixtureActor
      const trusted = (value: unknown): value is typeof fixtureActor | typeof reviewer => value === fixtureActor || value === reviewer
      const previewSession = (request: Request) => {
        const cookies = request.headers.get('cookie')?.split(/;\s*/) ?? []
        if (previewReaderToken && cookies.includes(`aonida-preview-reader=${previewReaderToken}`)) {
          return { status: 'ok' as const, user: { id: 'preview-reader', name: 'Preview reader', email: 'preview-reader@example.test' }, setCookies: [] }
        }
        return { status: 'unauthenticated' as const }
      }
      const fixtureAuthentication = {
        recoveryEnabled: false, otpEnabled: false, minPasswordLength: 15,
        actor: async (request: Request) => previewSession(request).status === 'ok' ? { status: 'forbidden' as const } : ({ status: 'ok' as const, setCookies: [], actor: actorFor(request) }),
        humanActor: async (request: Request) => previewSession(request).status !== 'ok' && fixtureActor.superAdmin ? { status: 'ok' as const, setCookies: [], actor: actorFor(request) } : { status: 'forbidden' as const },
        roleActor: async (request: Request) => previewSession(request).status === 'ok' ? { status: 'forbidden' as const } : ({ status: 'ok' as const, setCookies: [], actor: fixtureActor }),
        isTrustedActor: trusted,
        currentActor: async (value: unknown) => trusted(value) ? value : undefined,
        sessionId: () => sessionId,
        sessionIdentity: async (request: Request) => preview ? previewSession(request) : ({ status: 'ok' as const, sessionId, user: { id: userId, name: 'Fixture', email }, setCookies: [] }),
        listCredentials: async () => [], createCredential: async () => { throw new Error('Not available in the fixture.') },
        updateCredential: async () => false, rotateCredential: async () => undefined, revokeCredential: async () => false,
        remote: undefined,
        handle: async (request: Request) => request.method === 'GET' && new URL(request.url).pathname === '/api/auth/get-session'
          ? Response.json({ session: { id: sessionId }, user: { id: userId } })
          : new Response(null, { status: 404 }),
        status: async () => ({ schema: 'available' as const, superAdmin: 'provisioned' as const }),
        provisionSuperAdmin: async () => { throw new Error('Not available in the fixture.') },
        establishInvitedAccount: async () => { throw new Error('Not available in the fixture.') },
        revokeUserSessions: async () => undefined,
        listUserSessions: async () => presentation ? [{ id: sessionId, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(), ipAddress: null, userAgent: null }] : [],
        revokeUserSession: async () => false,
        resolveClientAddress: (_request: Request, socketAddress: string | undefined) => socketAddress,
        layouts: {
          getTable: async () => ({ preference: { version: 1 as const, items: [] }, revision: null }),
          saveTable: async (_scope: string, _user: string, preference: import('aonida/dashboard-contract').TablePerspectives) => ({ preference, revision: 1 }),
          get: async () => ({}),
          savePersonal: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
          deletePersonal: async () => undefined,
          saveProject: async (_scope: string, _user: string, preference: LayoutPreference) => ({ preference, revision: 1 }),
          deleteProject: async () => 'ok' as const,
        },
      }

      const app = createAdminAPI(runtime, { allowLocalMutations: true, authentication: fixtureAuthentication,
        ...(editorial || commentSelection ? { comments: (_request, actor) => ({
          actor: { id: actor.id, name: actor.name },
          allows: () => true,
          mentionable: async () => [{ id: 'user:reader', name: 'Editorial Reader' }],
        }) } : {}),
        runRequest: (actor, source, work) => {
          if (!actor) return Promise.reject(new Error('The Dashboard fixture requires an authenticated actor.'))
          return runtime.execution.run({ actor, context: actorOperationContext(actor, source) }, () => work(actor))
        } })
      const assets = join(import.meta.dir, '../.aonida/build/dashboard/')
      if (preview) app.get('/_preview/instance', context => context.json(JSON.parse(preview), 200, { 'Cache-Control': 'no-store' }))
      app.get('/dashboard/_assets/*', serveStatic({
        root: assets,
        rewriteRequestPath: path => path.slice('/dashboard/'.length),
      }), context => context.notFound())
      app.get('/dashboard/*', async context => context.html(await Bun.file(join(assets, 'index.html')).text()))
      return app
    }
    let app = await browserApp('fixture')
    const second = process.env.AONIDA_SESSION_RACE_ONLY === '1' ? await browserApp('other-fixture') : undefined
    let expired = false
    const fetch = async (request: Request) => {
      if (presentation && new URL(request.url).pathname === '/fixture/article') {
        // Only the local example server knows the fixture credential.
        const header = Buffer.from(request.headers.get('authorization') ?? '')
        const expected = Buffer.from('Bearer ' + secret)
        if (header.length !== expected.length || !timingSafeEqual(header, expected)) return new Response(null, { status: 403 })
        const params = new URL(request.url).searchParams
        const id = params.get('document') === other.id ? other.id : draft.id
        const doc = await runtime.api.findById({ model: 'articles', id, locale: params.get('locale') === 'pl' ? 'pl' : 'en',
          stage: params.get('stage') === 'draft' ? 'draft' : 'published' })
        return Response.json({ id, title: doc?.title }, { headers: { 'cache-control': 'private, no-store' } })
      }
      const session = second && request.headers.get('x-fixture-session')
      if (session === 'expired' && !expired && new URL(request.url).pathname === '/api/admin/bootstrap') {
        const sql = new SQL(url, { max: 1 })
        try {
          await sql`UPDATE public.session SET "expiresAt"=now() WHERE "userId"='fixture'`
          expired = true
          app = await browserApp('fixture', true)
        } finally { await sql.close() }
      }
      if (session === 'expired') return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Expired' } }, { status: 401 })
      return (session === 'second' && second ? second : app).fetch(request)
    }
    const publicArticle = () => runtime.content.query({
      operation: 'findById', model: 'articles', id: draft.id, locale: 'pl', select: { title: true },
    })
    const publishedBefore = second ? await publicArticle() : undefined
    if (second) assert.deepEqual(publishedBefore, { title: 'Original Polish' })
    const server = Bun.serve({ fetch, hostname: '127.0.0.1', port: presentation ? 4144 : 0 })
    if (workerEnvironment) workerEnvironment.CMS_BASE_URL = server.url.origin
    try {
      if (presentation) {
        console.log('Presentation fixture', server.url.origin, draft.id, category.id, other.id)
        await new Promise<void>(resolve => {
          process.once('SIGINT', () => resolve())
          process.once('SIGTERM', () => resolve())
        })
        return
      }
      const browserScript = preview ? 'dashboard-task-preview.mjs' : editorial ? 'dashboard-editorial.mjs' : 'dashboard-regression.mjs'
      const job = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, browserScript)], {
        stdout: 'inherit', stderr: 'inherit',
        env: { ...process.env, ...(process.env.AONIDA_TAG_DROP_ONLY === '1' ? { AONIDA_TAG_FIXTURE_DATABASE: url } : {}), AONIDA_DASHBOARD_FIXTURE_ORIGIN: server.url.origin, AONIDA_DASHBOARD_FIXTURE_IDS: JSON.stringify({ draft: draft.id, story: story.id, other: other.id, category: category.id, keyboardPublish: keyboardPublish.id, media: fixtureMedia.document.id, ...(approval && { approval: approval.id }) }),
          ...(previewReaderToken && { AONIDA_PLAYGROUND_PREVIEW_READER: previewReaderToken }) },
      })
      assert.equal(await job.exited, 0, 'Dashboard browser regression scenarios failed.')
      if (second) assert.deepEqual(await publicArticle(), publishedBefore)
    } finally { await server.stop(true) }
  } finally { globalThis.fetch = originalFetch; await workerServer?.stop(true); await cms?.close() }
}) } catch (error) {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' &&
    /^[A-Z0-9_]{2,32}$/.test(error.code) ? error.code : undefined
  if (preview) console.error(JSON.stringify({ previewFailure: 'dashboard-regression', errorName: error instanceof Error ? error.name : 'unknown', ...(code && { code }) }))
  throw error
}

function createFixtureSanityStorage() {
  const projectId = 'testproject', dataset = 'testdataset'
  const assets = new Map<string, { document: Record<string, unknown>; bytes: Uint8Array }>()
  const save = (bytes: Uint8Array, filename: string, contentType: string) => {
    const hash = createHash('sha1').update(bytes).digest('hex')
    const image = contentType.startsWith('image/')
    const dimensions = image && contentType === 'image/png' && bytes.byteLength >= 24 ? `${readUInt32(bytes, 16)}x${readUInt32(bytes, 20)}` : '2x2'
    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin'
    const assetId = image ? `image-${hash}-${dimensions}-${extension}` : `file-${hash}-${extension}`
    const url = image ? `https://cdn.sanity.io/images/${projectId}/${dataset}/${hash}-${dimensions}.${extension}` : `https://cdn.sanity.io/files/${projectId}/${dataset}/${hash}.${extension}`
    const document = { _id: assetId, _type: image ? 'sanity.imageAsset' : 'sanity.fileAsset', assetId: hash,
      _createdAt: new Date().toISOString(), url, originalFilename: filename, mimeType: contentType, size: bytes.byteLength }
    assets.set(assetId, { document, bytes: new Uint8Array(bytes) })
    return document
  }
  const client: SanityStorageClient = { assets: { async upload(_type, body, options) {
    const chunks: Uint8Array[] = []
    for await (const chunk of body) chunks.push(new Uint8Array(chunk as Uint8Array))
    const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0), bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return save(bytes, options.filename, options.contentType)
  } }, async getDocument(id) { return assets.get(id)?.document ?? null } }
  const adapter = sanityStorage({ projectId, dataset, client, fetch: (async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    const value = [...assets.values()].find(item => item.document.url === url)
    if (!value) return new Response(null, { status: 404 })
    const range = new Headers(init?.headers).get('range')
    if (!range) return new Response(Buffer.from(value.bytes), { headers: { 'content-length': String(value.bytes.byteLength) } })
    const match = /^bytes=(\d+)-(\d+)$/.exec(range)
    if (!match) return new Response(null, { status: 416 })
    const start = Number(match[1]), end = Number(match[2]), bytes = value.bytes.slice(start, end + 1)
    return new Response(Buffer.from(bytes), { status: 206, headers: { 'content-length': String(bytes.byteLength), 'content-range': `bytes ${start}-${end}/${value.bytes.byteLength}` } })
  }) as typeof globalThis.fetch })
  return { adapter, fetch: (fallback: typeof globalThis.fetch): typeof globalThis.fetch => (async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input))
    if (target.hostname === `${projectId}.api.sanity.io`) {
      const bytes = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer())
      const filename = target.searchParams.get('filename') ?? 'asset.bin'
      const contentType = new Headers(init?.headers).get('content-type') ?? 'application/octet-stream'
      return Response.json({ document: save(bytes, filename, contentType) }, { status: 201 })
    }
    return fallback(input, init)
  }) as typeof globalThis.fetch }
}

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

function readUInt32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}
