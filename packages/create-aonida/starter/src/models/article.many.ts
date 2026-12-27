import { Model } from 'aonida'
import { text, textarea } from 'aonida/fields'
import { z } from 'zod'

export const article = Model({
  name: 'article',
  labels: { singular: 'Article', plural: 'Articles' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  schema: {
    title: text({ required: true, validate: z.string().min(3), content: { public: true } }),
    summary: textarea({ required: false, content: { public: true } }),
  },
})
