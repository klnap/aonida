import { Model, datetime, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthRefreshToken',
  storage: 'external',
  tableName: 'oauthRefreshToken',
  schema: {
    id: text(),
    token: text({ sensitive: true, unique: true }),
    clientId: text(),
    sessionId: text().nullish(),
    userId: text(),
    referenceId: text().nullish(),
    authorizationCodeId: text().nullish(),
    resources: json().nullish(),
    requestedUserInfoClaims: json().nullish(),
    expiresAt: datetime(),
    createdAt: datetime(),
    revoked: datetime().nullish(),
    rotatedAt: datetime().nullish(),
    rotationReplayResponse: text().nullish(),
    rotationReplayExpiresAt: datetime().nullish(),
    authTime: datetime().nullish(),
    confirmation: json().nullish(),
    scopes: json(),
  },
})
