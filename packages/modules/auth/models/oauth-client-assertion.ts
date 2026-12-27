import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthClientAssertion',
  storage: 'external',
  tableName: 'oauthClientAssertion',
  schema: {
    id: text(),
    expiresAt: datetime(),
  },
})
