import { localizedStaticPaths } from '@aonida/sdk'
import { pageFor } from '../content.mjs'

export async function GET() {
  const paths = await localizedStaticPaths({
    model: 'articles',
    locales: ['en', 'pl'],
    async *read(locale) {
      for (let page = 0; ; page++) {
        const records = pageFor(locale, page * 2, 2)
        if (records.length === 0) return
        yield* records
      }
    },
    slug: record => record.slug,
  })
  const entries = paths.map(({ params }) =>
    `  <url><loc>https://example.test/${params.locale}/${params.slug}/</loc></url>`
  ).join('\n')
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`, {
    headers: { 'content-type': 'application/xml' },
  })
}
