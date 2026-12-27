import { Model, boolean, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authUser',
  storage: 'external',
  tableName: 'user',
  schema: {
    id: text(),
    name: text(),
    email: text({ unique: true }),
    emailVerified: boolean(),
    image: text().nullish(),
    createdAt: datetime(),
    updatedAt: datetime(),
  },
})
