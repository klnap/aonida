import { Model, boolean, datetime, integer, json, text } from 'aonida/models/declarations'

export default Model({
  name: 'authOAuthResource',
  storage: 'external',
  tableName: 'oauthResource',
  schema: {
    id: text(),
    identifier: text({ unique: true }),
    name: text(),
    accessTokenTtl: integer().nullish(),
    refreshTokenTtl: integer().nullish(),
    signingAlgorithm: text().nullish(),
    signingKeyId: text().nullish(),
    allowedScopes: json().nullish(),
    customClaims: json().nullish(),
    dpopBoundAccessTokensRequired: boolean().nullish(),
    disabled: boolean().nullish(),
    createdAt: datetime().nullish(),
    updatedAt: datetime().nullish(),
    policyVersion: integer().nullish(),
    metadata: json().nullish(),
  },
})
