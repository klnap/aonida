import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authVerification',
  storage: 'external',
  tableName: 'verification',
  schema: {
    id: text(),
    identifier: text(),
    value: text({ sensitive: true }),
    expiresAt: datetime(),
    createdAt: datetime(),
    updatedAt: datetime(),
  },
})
