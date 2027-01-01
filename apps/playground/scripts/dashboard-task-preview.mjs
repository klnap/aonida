import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const { chromium } = await import(pathToFileURL(process.env.AONIDA_DASHBOARD_PLAYWRIGHT_MODULE).href)
const expected = JSON.parse(process.env.AONIDA_PLAYGROUND_PREVIEW)
const origin = new URL(process.env.AONIDA_DASHBOARD_FIXTURE_ORIGIN)
assert.equal(origin.hostname, '127.0.0.1')
const browser = await chromium.launch({ executablePath: process.env.AONIDA_DASHBOARD_CHROMIUM })
try {
  const reviewer = await browser.newContext()
  const reader = await browser.newContext()
  await reader.addCookies([{ name: 'aonida-preview-reader', value: process.env.AONIDA_PLAYGROUND_PREVIEW_READER,
    url: origin.origin, httpOnly: true, sameSite: 'Strict' }])
  const page = await reviewer.newPage()
  page.setDefaultTimeout(7500)
  const evidence = await page.request.get(new URL('/_preview/instance', origin).href)
  assert.equal(evidence.status(), 200, 'The browser could not reach its preview instance.')
  const observed = await evidence.json()
  assert.deepEqual(observed, expected, 'The browser reached another preview instance or revision.')
  console.log(JSON.stringify({ previewReady: observed.instance, port: Number(origin.port) }))
  const reviewerBootstrap = await (await reviewer.request.get(new URL('/api/admin/bootstrap', origin).href)).json()
  assert.equal(reviewerBootstrap.workspaceIdentity, 'user:fixture')
  assert.equal(reviewerBootstrap.administrator, true)
  const readerBootstrap = await (await reader.request.get(new URL('/api/admin/bootstrap', origin).href)).json()
  assert.equal(readerBootstrap.workspaceIdentity, 'user:preview-reader')
  assert.equal(readerBootstrap.administrator, false)
  assert.equal(readerBootstrap.permissions.includes('publication:publish'), false)

  const { keyboardPublish: articleId, approval: approvalId } = JSON.parse(process.env.AONIDA_DASHBOARD_FIXTURE_IDS)
  assert.equal(typeof approvalId, 'string', 'The preview must seed a persisted article review.')
  const articlePath = `/api/admin/models/articles/documents/${articleId}`
  const approvalPath = `/api/admin/models/articleReview/documents/${approvalId}`
  const articleDraft = new URL(articlePath + '?locale=pl&stage=draft', origin).href
  const fetchArticle = async () => (await (await reviewer.request.get(articleDraft)).json()).document
  const fetchApproval = async () => (await (await reviewer.request.get(new URL(approvalPath, origin).href)).json()).document
  const beforeArticle = await fetchArticle()
  const beforeApproval = await fetchApproval()
  assert.equal(beforeArticle.title, 'Keyboard publish')
  assert.match(beforeArticle.externalId, /^task-2026-01-01-[a-f0-9]{8}$/)
  assert.equal(beforeApproval.article, articleId)
  assert.equal(beforeApproval.approved, false)
  const seedDigest = createHash('sha256').update(JSON.stringify({ title: beforeArticle.title, externalId: beforeArticle.externalId, approval: beforeApproval.approved, reviewModel: 'articleReview', locale: 'pl', stage: 'draft' })).digest('hex')

  const deny = await reader.request.patch(new URL(approvalPath, origin).href, {
    headers: { origin: origin.origin }, data: { expectedVersion: beforeApproval.version, data: { approved: true } },
  })
  assert.equal(deny.status(), 403, 'The reader should be denied by the review approval action.')
  assert.deepEqual(await fetchApproval(), beforeApproval)
  assert.deepEqual(await fetchArticle(), beforeArticle)

  const editor = new URL(`/dashboard/articleReview/${approvalId}`, origin)
  const editorResponse = await page.goto(editor.href)
  assert.equal(editorResponse?.status(), 200, 'The review record editor did not load.')
  const approval = page.getByRole('switch', { name: /Approved for review/ })
  const submitted = page.waitForResponse(response => new URL(response.url()).pathname === approvalPath && response.request().method() === 'PATCH')
  await approval.click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  assert((await submitted).ok(), 'The authorized reviewer should approve the seeded article.')
  assert.equal((await fetchApproval()).approved, true)
  assert.deepEqual(await fetchArticle(), beforeArticle)
  console.log(JSON.stringify({ task: observed.task, revision: observed.revision, fixtureVersion: observed.fixtureVersion,
    scenario: observed.scenario, instance: observed.instance, browser: 'passed',
    seedDigest,
    actions: { readerApprove: 'denied', reviewerApprove: 'committed' } }))
} finally { await browser.close() }
