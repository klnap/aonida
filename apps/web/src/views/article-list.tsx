import Link from 'next/link'
import { websiteConfig } from '@/cms/config'
import { listArticles } from '@/cms/data'

/** Published articles of one locale. An empty result is real content; a CMS outage throws instead. */
export async function ArticleList({ locale }: { locale: string }) {
  const { results } = await listArticles(websiteConfig().namespace, locale, 1)
  if (!results.length) return <p>No published articles in this language yet.</p>
  return (
    <ul>
      {results.map(article => (
        <li key={article.id}>
          {article.slug ? <Link href={`/${locale}/articles/${encodeURIComponent(article.slug)}`}>{article.title}</Link> : article.title}
          {article.excerpt ? <p>{article.excerpt}</p> : null}
        </li>
      ))}
    </ul>
  )
}
