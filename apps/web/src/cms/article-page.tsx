import { cms } from './client'

/** Server Component example using the generated Content schema. */
export async function ArticlePage({ page = 1 }: { page?: number }) {
  const aonida = cms()
  const { results, pagination } = await aonida.find({
    model: 'articles',
    select: { id: true, title: true },
    pagination: { page, limit: 20, total: true },
  })
  return <section>
    <p>{pagination.range.from}–{pagination.range.to} / {pagination.total.items}</p>
    <ul>{results.map(article => <li key={article.id}>{article.title}</li>)}</ul>
  </section>
}
