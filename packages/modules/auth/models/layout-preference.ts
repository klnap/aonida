import { Model, datetime, integer, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authLayoutPreference',
  storage: 'external',
  tableName: 'layout_preference',
  schema: {
    scope: text(),
    userId: text().nullish(),
    payload: json(),
    revision: integer(),
    updatedAt: datetime(),
    updatedBy: text(),
  },
})
