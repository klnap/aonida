import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authAdministrator',
  storage: 'external',
  tableName: 'cms_administrators',
  schema: {
    userId: text(),
    origin: text(),
    grantedAt: datetime(),
  },
})
