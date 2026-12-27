import { Model, datetime, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthConsent',
  storage: 'external',
  tableName: 'oauthConsent',
  schema: {
    id: text(),
    clientId: text(),
    userId: text().nullish(),
    referenceId: text().nullish(),
    resources: json().nullish(),
    requestedUserInfoClaims: json().nullish(),
    scopes: json(),
    createdAt: datetime(),
    updatedAt: datetime(),
  },
})
