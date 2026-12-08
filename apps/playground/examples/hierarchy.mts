import { createClient } from '@aonida/sdk'
import type { ContentSchema } from '../.generated/cms.generated.js'

export function hierarchyExamples(url = 'http://127.0.0.1:4178') {
  const cms = createClient<ContentSchema>({ url })
  return {
    branch: () => cms.findOne({
      collection: 'categories',
      locale: 'en',
      where: { path: { equals: '/men/shoes' } },
      select: {
        id: true,
        name: true,
        path: true,
        parent: { name: true, path: true },
        children: { name: true, path: true },
        ancestors: { name: true, path: true },
        descendants: { name: true, path: true },
      },
    }),
    memberships: (scope: 'direct' | 'subtree' = 'subtree') => cms.findOne({
      collection: 'categories',
      locale: 'en',
      where: { path: { equals: '/men/shoes' } },
      select: {
        name: true,
        products: {
          scope,
          $sort: 'price',
          $limit: 12,
          title: true,
          price: true,
          categories: { name: true, path: true },
          images: { $limit: 2, image: { url: true, alt: true } },
        },
      },
    }),
    translatedBranch: () => cms.findOne({
      collection: 'categories',
      locale: 'pl',
      where: { path: { equals: '/mezczyzni/buty/sportowe' } },
      select: { id: true, name: true, path: true, children: { name: true, path: true } },
    }),
    productsInSubtree: () => cms.find({
      collection: 'products',
      locale: 'en',
      where: { categories: { subtree: { path: { equals: '/men/shoes' } } } },
      select: { id: true, title: true, price: true },
      pagination: { mode: 'page', page: 1, limit: 12 },
    }),
  }
}
