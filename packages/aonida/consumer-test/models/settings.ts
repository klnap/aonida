import { Model } from 'aonida'
import { boolean, text, textarea } from 'aonida/fields'

export default Model({
  name: 'siteSettings', singleton: true, localization: true,
  lifecycle: { drafts: true, revisions: true },
  schema: {
    title: text(), description: textarea().optional(),
    maintenance: boolean({ default: false, localized: false }),
  },
})
