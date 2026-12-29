import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'

const now = '2026-01-01T00:00:00Z'
const audit = { createdBy: 'author', createdAt: now, updatedAt: now, version: 2 }
function receipt(id) {
  return {
    job: { id, name: 'content.export', status: 'running', attempts: 1, scheduledAt: now },
    item: {
      id,
      type: 'assignment',
      category: 'content',
      actorId: null,
      resource: null,
      groupKey: null,
      createdAt: now,
      readAt: null,
      data: {},
    },
    release: { ...audit, id, name: 'Campaign', entries: [], status: 'draft' },
    review: { ready: false, issues: ['Missing translation'] },
    schedule: {
      ...audit,
      id,
      model: 'posts',
      documentId: 'post',
      action: 'publish',
      locales: ['en'],
      startsAt: now,
      timeZone: 'UTC',
      expectedVersion: 2,
      includeShared: false,
      status: 'scheduled',
      generation: 1,
    },
  }
}
for (const [method, key, ...args] of [
  ['notification', 'item'],
  ['contentTransferJob', 'job'],
  ['cancelContentTransferJob', 'job'],
  ['getPublicationSchedule', 'schedule'],
  ['updatePublicationSchedule', 'schedule', { expectedVersion: 1, startsAt: now }],
  ['cancelPublicationSchedule', 'schedule', 1],
  ['retryPublicationSchedule', 'schedule', 1],
  ['getContentRelease', 'release'],
  ['updateContentRelease', 'release', { expectedVersion: 1, name: 'Campaign', entries: [] }],
  ['reviewContentRelease', 'release', 2],
  ['publishContentRelease', 'release', 1],
  ['retryContentRelease', 'release', 1],
  ['scheduleContentRelease', 'release', 1, now, 'UTC'],
  ['cancelContentRelease', 'release', 1],
  ['archiveContentRelease', 'release', 1],
]) {
  test(method + ' refuses another resource even when the response shape is valid', async () => {
    const expected = receipt('target')
    let payload = expected
    const client = new DashboardClient('/api/admin', async () => Response.json(payload))
    const result = await client[method]('target', ...args)
    expect(result[key] ?? result).toEqual(expected[key])
    payload = receipt('other')
    const write = args.length > 0 || method === 'cancelContentTransferJob'
    await expect(client[method]('target', ...args)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
      outcome: write ? 'unknown' : undefined,
    })
  })
}

test('release review does not expose structured values as plain text issues', async () => {
  const client = new DashboardClient('/api/admin', async () =>
    Response.json({ ...receipt('target'), review: { ready: false, issues: [{ secret: true }] } }),
  )
  await expect(client.reviewContentRelease('target', 2)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE',
    outcome: 'unknown',
  })
})

test('release review preserves typed findings and rejects malformed severity', async () => {
  const finding = { model: 'article', documentId: 'target', scope: 'localized', locale: 'pl',
    field: 'author', code: 'INVALID_REFERENCE', severity: 'blocking', message: 'Unavailable author' }
  const client = new DashboardClient('/api/admin', async () =>
    Response.json({ ...receipt('target'), review: { ready: false, issues: [finding.message], findings: [finding] } }),
  )
  expect((await client.reviewContentRelease('target', 2)).review.findings).toEqual([finding])
  finding.severity = 'unexpected'
  await expect(client.reviewContentRelease('target', 2)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
})
