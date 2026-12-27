import { Model } from 'aonida'
import { boolean, text } from 'aonida/fields'

export default Model({
  name: 'reviewers',
  schema: { name: text(), active: boolean(), privateNote: text({ sensitive: true }).optional() },
})
