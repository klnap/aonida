import { Model, boolean, datetime, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authGrant',
  storage: 'external',
  tableName: 'mcp_grant',
  schema: {
    userId: text(),
    clientId: text(),
    permissions: json(),
    models: json(),
    locales: json(),
    offlineAccess: boolean(),
    createdAt: datetime(),
    updatedAt: datetime(),
  },
})
