import { expect, test } from 'vite-plus/test'
import { createOrm, databaseOf } from '../src/database/postgres/orm/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { sql } from '../src/database/postgres/orm/sql.js'
import { bindEditorialStore, editorialStore } from '../../modules/editorial/postgres/definitions.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { reviewsModule } from '../src/index.js'
import { migrateRegisteredOwners } from '../src/database/postgres/registered-owners.js'
import type { EditorialReviewRun } from '../../modules/editorial/review-run.js'
import type { EditorialDefinitionDraft } from '../../modules/editorial/definitions.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

test('editorial review run and audit events commit atomically with optimistic concurrency', async () => {
  await withDatabase(async url => {
    await migrate({ url, folder:playgroundMigrations })
    await migrateRegisteredOwners(compileAppSchema({ models:[], modules:[reviewsModule] }), { url, folder:playgroundMigrations })
    const orm = await createOrm({ url, maxConnections:3 })
    try {
      const database = databaseOf(orm.em)
      bindEditorialStore(database, database)
      const store = editorialStore(database)!
      const definition: EditorialDefinitionDraft = { id:'review-run-test', name:'Review', expectedVersion:1, modelIds:[], steps:[{
        id:'verify', name:'Verify', reviewers:[], approvalThreshold:1, editPolicy:'no-edit', authorMayApprove:false,
        returnTo:'draft', rejectionReason:'required', tasks:{ enabled:false, notifications:false },
      }] }
      const record = await store.write({ action:'create', draft:definition }, 'admin')
      if (!record) throw new Error('Expected review definition to persist.')
      const run: EditorialReviewRun = { id:'review-run-1', version:1, definitionId:definition.id, definitionVersion:1,
        definition, candidate:{ model:'articles', documentId:'article-1', version:1, locale:'en', source:{ kind:'draft' } },
        authors:['author'], status:'in-review', round:1, stepIndex:0, votes:[],
        events:[{ requestId:crypto.randomUUID(), version:1, round:1, action:'submit', actorId:'author', at:'2026-12-31T12:00:00.000Z', stepId:'verify' }] }
      expect(await store.createRun(run)).toBe(true)
      expect(await store.readRun(run.id)).toEqual(run)
      const next: EditorialReviewRun = { ...run, version:2, status:'ready', stepIndex:1,
        votes:[{ round:1, stepId:'verify', userId:'reviewer' }],
        events:[...run.events, { requestId:crypto.randomUUID(), version:2, round:1, action:'approve', actorId:'reviewer', at:'2026-12-31T12:01:00.000Z', stepId:'verify' }] }
      const replay = { ...next.events[1]!, requestId: run.events[0]!.requestId }
      await expect(store.updateRun(1, { ...next, events: [...run.events, replay] })).rejects.toThrow()
      expect(await store.readRun(run.id)).toEqual(run)
      const updated = await Promise.all([store.updateRun(1, next), store.updateRun(1, next)])
      expect(updated.filter(Boolean)).toHaveLength(1)
      expect(await store.readRun(run.id)).toEqual(next)
      expect(await database.execute(sql`SELECT downstream_intent FROM public.editorial_review_event
        WHERE run_id=${run.id} AND delivered_at IS NULL ORDER BY version`)).toEqual([
        { downstream_intent: { runId:run.id, version:1, round:1, action:'submit', status:'in-review' } },
        { downstream_intent: { runId:run.id, version:2, round:1, action:'approve', status:'ready' } },
      ])
      expect(await database.execute(sql`SELECT version FROM public.editorial_review_event WHERE run_id=${run.id} ORDER BY version`))
        .toEqual([{ version:1 }, { version:2 }])
    } finally { await orm.close() }
  })
},60_000)
