import { Model } from 'aonida'
import { text, richText } from 'aonida/fields'

export const page = Model({
  name: 'page',
  labels: { singular: 'Page', plural: 'Pages' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  schema: {
    title: text({ required: true, content: { public: true } }),
    body: richText({ required: false, content: { public: true } }),
  },
})
