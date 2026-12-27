import { Model, datetime, integer, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authRole',
  storage: 'external',
  tableName: 'cms_roles',
  schema: {
    id: text(),
    name: text(),
    description: text(),
    permissions: json(),
    version: integer(),
    createdAt: datetime(),
    updatedAt: datetime(),
    createdBy: text().nullish(),
    updatedBy: text().nullish(),
  },
})
