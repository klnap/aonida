import articles from './articles.json' with { type: 'json' }

export function pageFor(locale, offset, limit) {
  return articles[locale]?.slice(offset, offset + limit) ?? []
}

export function articleFor(locale, id) {
  return articles[locale]?.find(article => article.id === id)
}
