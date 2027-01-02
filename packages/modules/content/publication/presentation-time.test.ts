import { expect, test } from 'vite-plus/test'
import { scheduledAction } from './presentation-time.js'

test('campaigns start inclusively, end exclusively and ignore cancelled intent', () => {
  const window = { action: 'publish', status: 'scheduled', startsAt: '2027-01-01T10:00:00Z', endsAt: '2027-01-01T12:00:00Z' } as const
  const start = Date.parse(window.startsAt)
  const end = Date.parse(window.endsAt)
  expect(scheduledAction(window, start - 1)).toBeUndefined()
  expect(scheduledAction(window, start)).toBe('publish')
  expect(scheduledAction({ ...window, status: 'active' }, end - 1)).toBe('publish')
  expect(scheduledAction(window, end)).toBeUndefined()
  expect(scheduledAction({ ...window, status: 'cancelled' }, start)).toBeUndefined()
  expect(scheduledAction({ ...window, action: 'unpublish' }, start)).toBe('unpublish')
})

test('time simulation validates the scheduled version and leaves the published base outside the window', async () => {
  const { previewPlan } = await import('./perspective.js')
  const model = { id: 'article', publishing: true, fields: [], localization: 'none', lifecycle: { actions: { publish: true } } } as unknown as Parameters<typeof previewPlan>[3]
  const startsAt = '2027-01-01T10:00:00Z'
  const endsAt = '2027-01-01T12:00:00Z'
  const db = {
    previewSchedules: async () => [{ startsAt, endsAt, model: model.id, status: 'scheduled', action: 'publish',
      documentId: 'document', locales: [], includeShared: true, version: 5, expectedVersion: 12 }],
    validatePreview: async (_id: string, rows: { version: number }[]) => rows[0]?.version === 12,
  } as unknown as Parameters<typeof previewPlan>[0]
  const simulate = (at: string) => {
    const perspective = { layers: [], at }
    return previewPlan(db, [model], { model: model.id, perspective,
      context: { actor: { type: 'user', id: 'editor' }, authorization: { superAdmin: true, permissions: [] } } as never }, model)
  }
  expect((await simulate(startsAt)).byModel.get('article')).toMatchObject([{ id: 'document', publish: true }])
  expect((await simulate(endsAt)).byModel.size).toBe(0)
})

test('campaign fields compose independently, recording only conflicting changes', async () => {
  const { projectCheckpoint, mergeCheckpoint } = await import('./presentation-fields.js')
  const base = { title: 'Published', body: 'Original', link: 'Old' }
  const projection = projectCheckpoint(base, { title: 'Campaign', body: 'Original' }, 'campaign')
  mergeCheckpoint(projection, base, { ...base, title: 'Scheduled', body: 'New' }, 'scheduled')
  expect(projection.values).toEqual({ title: 'Campaign', body: 'New' })
  expect(Object.fromEntries(projection.sources)).toEqual({ title: 'campaign', link: 'campaign', body: 'scheduled' })
  expect(Object.fromEntries(projection.conflicts)).toEqual({ title: ['campaign', 'scheduled'] })
})
