import { Model } from 'aonida'
import { text, textarea } from 'aonida/fields'
import { z } from 'zod'

export const article = Model.collection({
  name: 'article',
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  fields: {
    title: text({ required: true, validate: z.string().min(3), content: { public: true } }),
    summary: textarea({ content: { public: true } }),
  },
})
