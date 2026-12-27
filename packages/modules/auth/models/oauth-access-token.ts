import { Model, datetime, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthAccessToken',
  storage: 'external',
  tableName: 'oauthAccessToken',
  schema: {
    id: text(),
    token: text({ sensitive: true, unique: true }),
    clientId: text(),
    sessionId: text().nullish(),
    userId: text().nullish(),
    referenceId: text().nullish(),
    authorizationCodeId: text().nullish(),
    resources: json().nullish(),
    requestedUserInfoClaims: json().nullish(),
    refreshId: text().nullish(),
    expiresAt: datetime(),
    createdAt: datetime(),
    revoked: datetime().nullish(),
    confirmation: json().nullish(),
    scopes: json(),
  },
})
