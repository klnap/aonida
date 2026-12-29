import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { models, list } from './public-cache-peer.js'
import type { Policy } from './public-cache-peer.js'
import { expect, test, vi } from 'vite-plus/test'
import {
  compileAppSchema,
  createAppServices,
} from '../../packages/aonida/src/application/app-services.js'
import {
  compilePostgresSchema,
  diffSchema,
  migrate,
  postgres,
} from '../../packages/aonida/src/database/postgres/index.js'
import { provisionCache } from '../../packages/aonida/src/database/postgres/content-cache.js'
import type { CacheProvider } from '../../packages/aonida/src/providers/cache/coordinator.js'
import { memoryCache } from '../../packages/aonida/src/providers/cache/memory.js'
import { redisCache } from '../../packages/aonida/src/providers/cache/redis.js'
import { bindContentCredential } from '../../packages/modules/content/public/credential-access.js'
import { playgroundMigrations, withDatabase } from '../../tooling/testing/postgres/support.js'

const endpoint = process.env.AONIDA_CACHE_REDIS_URL ?? process.env.AONIDA_JOBS_REDIS_URL
const control = { model: 'controls', select: { label: true } } as const

async function outcome(read: () => Promise<unknown>) {
  try {
    return { status: 200, value: await read() }
  } catch (error) {
    if (!(error instanceof Error) || !('status' in error) || !('code' in error)) throw error
    return { status: error.status, code: error.code }
  }
}

for (const provider of ['memory', 'redis'] as const) {
  test.skipIf(provider === 'redis' && !endpoint)(
    provider + ' honors public policy changes across warm readers',
    async () => {
      await withDatabase(async (url, sql) => {
        await migrate({ url, folder: playgroundMigrations })
        const schema = compileAppSchema({ models: models('public') })
        const plan = await diffSchema({ url, schema: compilePostgresSchema(schema) })
        await sql.begin(async (tx) => {
          for (const statement of plan) await tx.unsafe(statement)
        })
        await provisionCache(url, schema)
        const shared = {
          namespace: crypto.randomUUID(),
          secret: crypto.randomUUID(),
          timeoutMs: 500,
        }
        let offline = false
        let delayWrite = false
        let lateWrite: (() => Promise<boolean>) | undefined
        const cache = (): CacheProvider => {
          const base =
            provider === 'memory'
              ? memoryCache({ timeoutMs: 500 })
              : redisCache({ ...shared, url: endpoint! })
          return {
            ...base,
            open() {
              const store = base.open()
              return {
                ...store,
                async replace(key, expected, value, ttl) {
                  const write = () => store.replace!(key, expected, value, ttl)
                  if (!delayWrite) return write()
                  lateWrite = write
                  return false
                },
                async get(key, size) {
                  if (offline) throw Error('provider unavailable')
                  return store.get(key, size)
                },
              }
            },
          }
        }
        const open = (policy: Policy, cached: boolean) =>
          createAppServices({
            models: models(policy),
            database: postgres({ url }),
            ...(cached && { providers: { cache: cache() } }),
          })
        const oracle = await open('public', false)
        try {
          const author = await oracle.api.create({ model: 'authors', data: { name: 'Original' } })
          const story = await oracle.api.create({
            model: 'stories',
            data: { title: 'Before', author: author.id },
          })
          await oracle.api.create({ model: 'controls', data: { label: 'Stable' } })
          const detail = { ...list, operation: 'findById', id: story.id } as const
          const queries = [list, detail]
          const warm = await open('public', true)
          try {
            for (const query of [...queries, control]) {
              const expected = await oracle.content.query(query)
              expect(await warm.content.query(query)).toEqual(expected)
              expect(await warm.content.query(query)).toEqual(expected)
            }
            expect((await warm.diagnostics()).cache).toMatchObject({ misses: 3, fills: 3, hits: 3 })
            if (provider === 'redis') {
              const peer = spawnSync('bun', [join(import.meta.dirname, 'public-cache-peer.ts')], {
                input: JSON.stringify({ url, shared: { ...shared, url: endpoint } }),
                timeout: 15000,
                stdio: ['pipe', 'ignore', 'ignore'],
              })
              expect(peer.status).toBe(0)
            }
            const grant = (read: boolean) =>
              bindContentCredential(
                warm.content,
                schema,
                {
                  type: 'machine',
                  id: 'test-key',
                  name: 'reader',
                  kind: 'publishable',
                  access: {
                    permissions: ['content:read'],
                    models: ['controls'],
                    locales: '*',
                    content: [
                      {
                        model: 'controls',
                        operations: ['find'],
                        locales: '*',
                        fields: [
                          { path: 'label', read, sort: false, filter: false, search: false },
                        ],
                      },
                    ],
                  },
                },
                false,
                false,
              ).query(control)
            await grant(true)
            await grant(true)
            expect((await warm.diagnostics()).cache!.hits).toBe(4)
            await expect(grant(false)).rejects.toMatchObject({
              status: 400,
              code: 'INVALID_SELECTION',
            })
            delayWrite = true
            const delayed = { model: 'stories', select: { title: true } } as const
            expect(await warm.content.query(delayed)).toEqual(await oracle.content.query(delayed))
            delayWrite = false
            expect(lateWrite).toBeDefined()
            await provisionCache(url, compileAppSchema({ models: models('field') }))
            expect(await lateWrite!()).toBe(true)
            const restricted = await open('field', true)
            try {
              await expect(restricted.content.query(delayed)).rejects.toMatchObject({
                status: 400,
                code: 'INVALID_SELECTION',
              })
              expect((await restricted.diagnostics()).cache!.hits).toBe(0)
            } finally {
              await restricted.close()
            }
          } finally {
            await warm.close()
          }

          for (const policy of ['root', 'field', 'related'] as const) {
            await provisionCache(url, compileAppSchema({ models: models(policy) }))
            const direct = await open(policy, false)
            const reader = await open(policy, true)
            try {
              for (const query of queries) {
                const expected = await outcome(() => direct.content.query(query))
                expect(expected).toEqual(
                  policy === 'root'
                    ? { status: 404, code: 'UNKNOWN_MODEL' }
                    : { status: 400, code: 'INVALID_SELECTION' },
                )
                expect(await outcome(() => reader.content.query(query))).toEqual(expected)
              }
              expect((await reader.diagnostics()).cache!.hits).toBe(0)
              const expected = await direct.content.query(control)
              expect(await reader.content.query(control)).toEqual(expected)
              expect(await reader.content.query(control)).toEqual(expected)
              expect((await reader.diagnostics()).cache!.hits).toBe(1)
            } finally {
              await reader.close()
              await direct.close()
            }
          }

          await oracle.api.update({
            model: 'stories',
            id: story.id,
            expectedVersion: story.version!,
            data: { title: 'After' },
          })
          await provisionCache(url, schema)
          const reopened = await open('public', true)
          try {
            offline = true
            for (const query of queries)
              expect(await reopened.content.query(query)).toEqual(await oracle.content.query(query))
            expect((await reopened.diagnostics()).cache!.providerErrors).toBeGreaterThan(0)
            offline = false
            await vi.waitFor(
              async () => {
                expect(await reopened.content.query(list)).toEqual(await oracle.content.query(list))
                expect((await reopened.diagnostics()).cache!.fills).toBe(1)
              },
              { timeout: 5000, interval: 150 },
            )
            expect(await reopened.content.query(list)).toEqual(await oracle.content.query(list))
            expect((await reopened.diagnostics()).cache!.hits).toBeGreaterThan(0)
          } finally {
            await reopened.close()
          }
        } finally {
          await oracle.close()
        }
      })
    },
    60000,
  )
}
