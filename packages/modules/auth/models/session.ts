import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authSession',
  internal: true,
  storage: 'external',
  tableName: 'session',
  schema: {
    id: text(),
    expiresAt: datetime(),
    token: text({ sensitive: true, unique: true }),
    createdAt: datetime(),
    updatedAt: datetime(),
    ipAddress: text().nullish(),
    userAgent: text().nullish(),
    userId: text(),
  },
})
