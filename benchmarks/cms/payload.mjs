import { buildConfig, getPayload, handleEndpoints } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
const field = (name, options = {}) => ({ name, type: 'text', required: true, ...options })
const ref = (name, relationTo, hasMany = false) => ({
  name,
  type: 'relationship',
  relationTo,
  hasMany,
})
const collection = (slug, fields, extra = {}) => ({
  slug,
  fields,
  access: {
    read: ({ req }) =>
      req.user || slug !== 'article' ? true : { _status: { equals: 'published' } },
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
  },
  ...extra,
})
const title = field('title')
export async function open(url, seed, password) {
  const config = await buildConfig({
    secret: process.env.BETTER_AUTH_SECRET,
    db: postgresAdapter({ pool: { connectionString: url, max: 5 }, push: seed }),
    localization: { locales: ['en', 'pl'], defaultLocale: 'en', fallback: false },
    collections: [
      collection('product', [
        field('slug', { unique: true }),
        title,
        field('segment'),
        field('description', { type: 'textarea', required: false }),
      ]),
      collection('variant', [title, ref('product', 'product')]),
      collection('asset', [title, field('mime')]),
      collection('author', [title, ref('portrait', 'asset')]),
      collection('category', [title]),
      collection(
        'article',
        [
          field('title', { localized: true }),
          ...['story', 'layout'].map((name) => ({ name, type: 'json', localized: true })),
          ref('author', 'author'),
          ref('categories', 'category', true),
        ],
        { versions: { drafts: true } },
      ),
    ],
    typescript: { autoGenerate: false },
  })
  const api = await getPayload({ config })
  const email = 'owner@example.test'
  if (seed)
    await api.create({ overrideAccess: true, collection: 'users', data: { email, password } })
  const { user } = await api.login({ collection: 'users', data: { email, password } })
  const call = (method, collection, args) =>
    api[method]({ collection, user, overrideAccess: false, depth: 0, ...args })
  return {
    call,
    handle: (request) => handleEndpoints({ config, request }),
    close: () => api.destroy(),
  }
}
