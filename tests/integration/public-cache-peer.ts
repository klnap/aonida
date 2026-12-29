import { readFileSync } from 'node:fs'
import { createAppServices } from '../../packages/aonida/src/application/app-services.js'
import { postgres } from '../../packages/aonida/src/database/postgres/index.js'
import { redisCache } from '../../packages/aonida/src/providers/cache/redis.js'

export type Policy = 'public' | 'root' | 'field' | 'related'
export const models = (policy: Policy) => [
  {
    id: 'authors',
    localization: 'none' as const,
    content: { public: policy !== 'related' },
    fields: [{ name: 'name', type: 'text' as const, content: { public: true } }],
  },
  {
    id: 'stories',
    localization: 'none' as const,
    content: { public: policy !== 'root' },
    fields: [
      { name: 'title', type: 'text' as const, content: { public: policy !== 'field' } },
      {
        name: 'author',
        type: 'relationship' as const,
        relationTo: 'authors',
        content: { public: true },
      },
    ],
  },
  {
    id: 'controls',
    localization: 'none' as const,
    content: { public: true },
    fields: [{ name: 'label', type: 'text' as const, content: { public: true } }],
  },
]

export const list = {
  model: 'stories',
  select: { id: true, title: true, author: { name: true } },
} as const

// Only the parent test supplies disposable connection details, over a private pipe.
if (import.meta.main) {
  const { url, shared } = JSON.parse(readFileSync(0, 'utf8'))
  const peer = await createAppServices({
    models: models('public'),
    database: postgres({ url }),
    providers: { cache: redisCache(shared) },
  })
  try {
    const result = await peer.content.query(list)
    const stats = (await peer.diagnostics()).cache
    if (stats?.hits !== 1 || !JSON.stringify(result).includes('Original')) process.exitCode = 1
  } finally {
    await peer.close()
  }
}
