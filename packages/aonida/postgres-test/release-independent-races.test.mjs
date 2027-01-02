import { Client } from 'pg'
import { expect, test } from 'vite-plus/test'
import { Model, reference, text } from '../src/models/declarations.js'
import { customScenario } from './testing/management.mjs'

const targets = Model({ name: 'raceTargets', localization: 'none', lifecycle: { drafts: true, revisions: true },
  schema: { name: text({ required: true }) } })
const sources = Model({ name: 'raceSources', localization: 'none', lifecycle: { drafts: true, revisions: true },
  schema: { name: text({ required: true }), target: reference('raceTargets') } })

async function waitForBlocked(client, minimum = 1) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const result = await client.query(`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`)
    if (result.rowCount >= minimum) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('The competing PostgreSQL transaction did not block.')
}

function release(services, owner, entry, name) {
  return services.contentReleases.create({ name, entries: [entry] }, owner.id)
}

test('independent release transactions preserve reference integrity for a new incoming edge', () =>
  customScenario([targets, sources], async ({ services, owner, sql }) => {
    const target = await services.api.create({ model: 'raceTargets', data: { name: 'Target' } })
    const liveTarget = await services.api.publish({ model: 'raceTargets', id: target.id,
      expectedVersion: target.version, includeShared: true })
    const source = await services.api.create({ model: 'raceSources', data: { name: 'Incoming', target: target.id } })
    const retire = await release(services, owner, { model: 'raceTargets', documentId: target.id,
      operation: 'unpublish', locales: [], expectedVersion: liveTarget.version, includeShared: true }, 'Retire target')
    const publishIncoming = await release(services, owner, { model: 'raceSources', documentId: source.id,
      operation: 'publish', locales: [], expectedVersion: source.version, includeShared: true }, 'Publish incoming edge')
    const eventIdsBefore = new Set((await sql`SELECT id FROM content_outbox_event`).map(row => row.id))
    const operationCountBefore = Number((await sql`SELECT count(*)::int AS count FROM operation_logs`)[0].count)

    const results = await Promise.allSettled([
      services.contentReleases.publish(retire.id, retire.version, owner.id),
      services.contentReleases.publish(publishIncoming.id, publishIncoming.version, owner.id),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const targetAfter = await services.api.findById({ model: 'raceTargets', id: target.id, stage: 'published' })
    const sourceAfter = await services.api.findById({ model: 'raceSources', id: source.id, stage: 'published' })
    expect(sourceAfter && !targetAfter).toBeFalsy()
    expect(Number((await sql`SELECT count(*)::int AS count FROM operation_logs`)[0].count)).toBeGreaterThan(operationCountBefore)
    const newEvents = await sql`SELECT id FROM content_outbox_event`
    expect(newEvents.filter(row => !eventIdsBefore.has(row.id))).toHaveLength(0) // The isolated fixture has no delivery provider.
    const finalReleases = await Promise.all([services.contentReleases.get(retire.id), services.contentReleases.get(publishIncoming.id)])
    expect(finalReleases.filter(item => item.status === 'completed')).toHaveLength(1)
  }), 60000)

test('grant revocation on an independent connection wins before release authorization', () =>
  customScenario([targets, sources], async ({ services, owner, url }) => {
    const document = await services.api.create({ model: 'raceTargets', data: { name: 'Must remain draft' } })
    const candidate = await release(services, owner, { model: 'raceTargets', documentId: document.id,
      operation: 'publish', locales: [], expectedVersion: document.version, includeShared: true }, 'Revoked publisher')
    const revoker = new Client({ connectionString: url })
    await revoker.connect()
    let publishPromise
    try {
      await revoker.query('BEGIN')
      await revoker.query('SELECT user_id FROM cms_administrators WHERE user_id = $1 FOR UPDATE', [owner.id])
      publishPromise = services.contentReleases.publish(candidate.id, candidate.version, owner.id)
      await waitForBlocked(revoker)
      await revoker.query('DELETE FROM cms_administrators WHERE user_id = $1', [owner.id])
      await revoker.query('COMMIT')
      const publishResult = await Promise.allSettled([publishPromise])
      expect(publishResult[0].status).toBe('rejected')
      if (publishResult[0].status === 'rejected') expect(String(publishResult[0].reason)).toMatch(/model\.racetargets:publish/i)
    } catch (error) {
      await revoker.query('ROLLBACK').catch(() => undefined)
      if (publishPromise) await Promise.allSettled([publishPromise])
      throw error
    } finally { await revoker.end() }
    expect(await services.api.findById({ model: 'raceTargets', id: document.id, stage: 'published' })).toBeNull()
    expect(await services.contentReleases.get(candidate.id)).toMatchObject({ status: expect.stringMatching(/^(?:conflict|failed)$/) })
  }), 60000)

test('an independent live edit serialized before publication invalidates the reviewed version', () =>
  customScenario([targets, sources], async ({ services, owner, url }) => {
    const document = await services.api.create({ model: 'raceTargets', data: { name: 'Before race' } })
    const candidate = await release(services, owner, { model: 'raceTargets', documentId: document.id,
      operation: 'publish', locales: [], expectedVersion: document.version, includeShared: true }, 'Live edit race')
    const blocker = new Client({ connectionString: url })
    await blocker.connect()
    let editPromise
    let publishPromise
    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT id FROM race_targets WHERE id = $1 FOR UPDATE', [document.id])
      editPromise = services.api.update({ model: 'raceTargets', id: document.id, expectedVersion: document.version,
        data: { name: 'Edited during release' } })
      await waitForBlocked(blocker)
      publishPromise = services.contentReleases.publish(candidate.id, candidate.version, owner.id)
      await waitForBlocked(blocker, 2)
      await blocker.query('COMMIT')
      const edited = await editPromise
      expect(edited.name).toBe('Edited during release')
      await expect(publishPromise).rejects.toMatchObject({ code: expect.stringMatching(/RELEASE_CONTENT_STALE|CONCURRENCY_CONFLICT/) })
    } catch (error) {
      await blocker.query('ROLLBACK').catch(() => undefined)
      await Promise.allSettled([editPromise, publishPromise].filter(Boolean))
      throw error
    } finally { await blocker.end() }
    expect(await services.api.findById({ model: 'raceTargets', id: document.id, stage: 'published' })).toBeNull()
    expect(await services.api.findById({ model: 'raceTargets', id: document.id })).toMatchObject({ name: 'Edited during release' })
    expect(await services.contentReleases.get(candidate.id)).toMatchObject({ status: expect.stringMatching(/^(?:conflict|failed)$/) })
  }), 60000)

test('two independent publishers commit one release and one document revision', () =>
  customScenario([targets, sources], async ({ services, owner }) => {
    const document = await services.api.create({ model: 'raceTargets', data: { name: 'Once only' } })
    const candidate = await release(services, owner, { model: 'raceTargets', documentId: document.id,
      operation: 'publish', locales: [], expectedVersion: document.version, includeShared: true }, 'Competing publish')
    const before = await services.api.findRevisions({ model: 'raceTargets', id: document.id })
    const outcomes = await Promise.allSettled([
      services.contentReleases.publish(candidate.id, candidate.version, owner.id),
      services.contentReleases.publish(candidate.id, candidate.version, owner.id),
    ])
    expect(outcomes.some(result => result.status === 'fulfilled')).toBe(true)
    expect(await services.contentReleases.get(candidate.id)).toMatchObject({ status: 'completed' })
    expect(await services.api.findById({ model: 'raceTargets', id: document.id, stage: 'published' })).toMatchObject({ name: 'Once only' })
    const after = await services.api.findRevisions({ model: 'raceTargets', id: document.id })
    expect(after.results.length - before.results.length).toBe(1)
  }), 60000)
