import { defineModel, text, richText } from 'aonida'

export const page = defineModel({
  name: 'page',
  labels: { singular: 'Page', plural: 'Pages' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  fields: {
    title: text({ required: true, content: { public: true } }),
    body: richText({ content: { public: true } }),
  },
})
