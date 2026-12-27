import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authSigningKey',
  storage: 'external',
  tableName: 'jwks',
  schema: {
    id: text(),
    publicKey: text(),
    privateKey: text({ sensitive: true }),
    createdAt: datetime(),
    expiresAt: datetime().nullish(),
    alg: text().nullish(),
    crv: text().nullish(),
  },
})
