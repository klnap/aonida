import { Model, datetime, integer, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authProfile',
  storage: 'external',
  tableName: 'cms_users',
  schema: {
    userId: text(),
    firstName: text(),
    lastName: text(),
    status: text(),
    profile: json(),
    version: integer(),
    createdAt: datetime(),
    updatedAt: datetime(),
    avatar: json().nullish(),
  },
})
