import { Model } from 'aonida'
import { text, richText } from 'aonida/fields'

export const page = Model.collection({
  name: 'page',
  labels: { singular: 'Page', plural: 'Pages' },
  lifecycle: { drafts: true, revisions: true },
  content: { public: true },
  fields: {
    title: text({ required: true, content: { public: true } }),
    body: richText({ content: { public: true } }),
  },
})
