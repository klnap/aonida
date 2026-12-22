import { api } from 'aonida'

/** Call inside an authenticated request. Document and field grants still apply. */
export function articleTitles() {
  return api.find({ model: 'article', select: { title: true }, pagination: { limit: 20 } })
}
