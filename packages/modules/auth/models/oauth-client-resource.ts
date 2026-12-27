import { Model, datetime, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthClientResource',
  storage: 'external',
  tableName: 'oauthClientResource',
  schema: {
    id: text(),
    clientId: text(),
    resourceId: text(),
    metadata: json().nullish(),
    createdAt: datetime().nullish(),
  },
})
