import { Model } from 'aonida'
import { email, text } from 'aonida/fields'

export default Model({
  name: 'customers', localization: false,
  lifecycle: { drafts: false, revisions: true, actions: { publish: false, unpublish: false } },
  schema: { fullName: text(), email: email().optional(), phone: text({ index: true }) },
})
