import { Model } from 'aonida'
import { text, textarea } from 'aonida/fields'

export const article = Model({
  name: 'article',
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  schema: {
    title: text({ content: { public: true } }).min(3),
    summary: textarea({ content: { public: true } }).optional(),
  },
})
