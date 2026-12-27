import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authUserRole',
  storage: 'external',
  tableName: 'cms_user_roles',
  schema: {
    userId: text(),
    roleId: text(),
    grantedBy: text().nullish(),
    grantedAt: datetime(),
  },
})
