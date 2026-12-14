import { MikroORM } from '@mikro-orm/postgresql'
import { describe, expect, test } from 'vite-plus/test'
import { createAppServices } from '../src/application/app-services.js'
import { compileAppSchema } from '../src/application/app-services.js'
import { buildEntitySchemas } from '../src/database/postgres/entities.js'
import { postgres } from '../src/database/postgres/index.js'
import { migrate } from '../src/database/postgres/migrations.js'
import { compilePostgresSchema } from '../src/database/postgres/schema.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'

describe('PostgreSQL taxonomy invariants', () => {
  test('hierarchy reparenting updates materialized paths, rejects cycles and detects concurrent stale saves', async () => {
    await withDatabase(async url => {
      await migrate({ url, folder: playgroundMigrations })
      let mayMove = true
      const models = [
        { id: 'hierarchy_nodes', hierarchy: true as const, localization: 'none' as const,
          access: {
            read: ({ user }: import('../src/application/app-services.js').RecordAccessContext) =>
              user?.id === 'organizer' ? { title: { in: ['Root', 'Child', 'Leaf'] } } : true,
            update: () => mayMove,
          },
          fields: [{ name: 'title', type: 'text' as const }] },
        { id: 'hierarchy_assignments', localization: 'none' as const, fields: [
          { name: 'title', type: 'text' as const },
          { name: 'categories', type: 'relationship' as const, relationTo: 'hierarchy_nodes', hasMany: true, assignment: 'non-overlapping' as const, localized: false },
        ] },
      ]
      const schema = compilePostgresSchema(compileAppSchema({ models }))
      const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
      try { await orm.schema.create() } finally { await orm.close() }
      const runtime = await createAppServices({ models, database: postgres({ url, maxConnections: 8 }) })
      try {
        const root = await runtime.hierarchy.createChild({ model: 'hierarchy_nodes', parentId: null, data: { title: 'Root' } })
        const child = await runtime.hierarchy.createChild({ model: 'hierarchy_nodes', parentId: root.id, data: { title: 'Child' } })
        const leaf = await runtime.hierarchy.createChild({ model: 'hierarchy_nodes', parentId: child.id, data: { title: 'Leaf' } })
        const branch = await runtime.hierarchy.createChild({ model: 'hierarchy_nodes', parentId: null, data: { title: 'Other branch' } })
        const initial = await runtime.hierarchy.snapshot({ model: 'hierarchy_nodes' })
        expect(initial.nodes.find(node => node.id === leaf.id)?.mpath).toBe(`${root.id}.${child.id}.${leaf.id}`)

        await expect(runtime.api.create({ model: 'hierarchy_assignments', data: { title: 'Overlapping', categories: [root.id, child.id] } }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        const assignment = await runtime.api.create({ model: 'hierarchy_assignments', data: { title: 'Separate branches', categories: [root.id, branch.id] } })

        const cyclic = initial.nodes.map(node => ({ ...node, parentId: node.id === root.id ? leaf.id : node.parentId }))
        await expect(runtime.hierarchy.save({ model: 'hierarchy_nodes', expectedVersion: initial.version, placements: cyclic }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })
        expect((await runtime.hierarchy.snapshot({ model: 'hierarchy_nodes' })).nodes.find(node => node.id === root.id)?.parentId).toBeNull()

        const overlappingMove = initial.nodes.map(node => node.id === branch.id ? { ...node, parentId: root.id, rank: 1 } : node)
        await expect(runtime.hierarchy.save({ model: 'hierarchy_nodes', expectedVersion: initial.version, placements: overlappingMove }))
          .rejects.toMatchObject({ code: 'RELATIONSHIP_CONFLICT' })

        const context = { actor: { type: 'user' as const, id: 'organizer' },
          authorization: { permissions: [], roles: [], superAdmin: false } }
        const scoped = await runtime.hierarchy.snapshot({ model: 'hierarchy_nodes', locale: 'en', context })
        expect(scoped.nodes.map(node => node.id).sort()).toEqual([root.id, child.id, leaf.id].sort())
        const move = (parentId: string | null) => runtime.hierarchy.save({
          model: 'hierarchy_nodes', locale: 'en', context, expectedVersion: scoped.version,
          placements: scoped.nodes.map(node => node.id === child.id ? { ...node, parentId, rank: parentId ? 0 : 1 } : node),
        })
        await expect(move(branch.id)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        mayMove = false
        await expect(move(null)).rejects.toMatchObject({ code: 'RECORD_ACCESS_DENIED' })
        expect(await runtime.hierarchy.snapshot({ model: 'hierarchy_nodes' })).toEqual(initial)
        mayMove = true
        const reparented = await move(null)
        expect(reparented.nodes.some(node => node.id === branch.id)).toBe(false)
        expect(reparented.nodes.find(node => node.id === child.id)?.rank).toBe(1)
        expect(reparented.nodes.find(node => node.id === leaf.id)?.mpath).toBe(`${child.id}.${leaf.id}`)
        expect(assignment.id).toBeTruthy()

        const next = await runtime.hierarchy.snapshot({ model: 'hierarchy_nodes' })
        const competingA = next.nodes.map(node => node.id === child.id ? { ...node, rank: 3 } : node)
        const competingB = next.nodes.map(node => node.id === child.id ? { ...node, rank: 4 } : node)
        const outcomes = await Promise.allSettled([
          runtime.hierarchy.save({ model: 'hierarchy_nodes', expectedVersion: next.version, placements: competingA }),
          runtime.hierarchy.save({ model: 'hierarchy_nodes', expectedVersion: next.version, placements: competingB }),
        ])
        expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
        const rejected = outcomes.find(result => result.status === 'rejected')
        expect(rejected?.status === 'rejected' && rejected.reason.code).toBe('CONCURRENCY_CONFLICT')
      } finally { await runtime.close() }
    })
  }, 60_000)
})
