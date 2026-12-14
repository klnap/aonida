import { defineModel, text, textarea } from 'aonida'
import { z } from 'zod'

export const article = defineModel({
  name: 'article',
  labels: { singular: 'Article', plural: 'Articles' },
  publishing: true,
  content: { public: true },
  fields: {
    title: text({ required: true, rules: z.string().min(3), content: { public: true } }),
    summary: textarea({ content: { public: true } }),
  },
})
