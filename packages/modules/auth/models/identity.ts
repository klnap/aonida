import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authIdentity',
  storage: 'external',
  tableName: 'account',
  schema: {
    id: text(),
    accountId: text(),
    providerId: text(),
    userId: text(),
    accessToken: text({ sensitive: true }).nullish(),
    refreshToken: text({ sensitive: true }).nullish(),
    idToken: text({ sensitive: true }).nullish(),
    accessTokenExpiresAt: datetime().nullish(),
    refreshTokenExpiresAt: datetime().nullish(),
    scope: text().nullish(),
    password: text({ sensitive: true }).nullish(),
    createdAt: datetime(),
    updatedAt: datetime(),
  },
})
