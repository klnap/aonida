import { Model, bigInteger, integer, text } from 'aonida/models/declarations'

export default Model({
  name: 'authRateLimit',
  storage: 'external',
  tableName: 'rate_limit',
  schema: {
    id: text(),
    key: text({ unique: true }),
    count: integer(),
    lastRequest: bigInteger(),
  },
})
