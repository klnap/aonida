import { Model, bigInteger, datetime, integer, text } from 'aonida/models/declarations'

export default Model({
  name: 'authTeam',
  storage: 'external',
  tableName: 'cms_teams',
  schema: {
    id: text(),
    name: text(),
    description: text(),
    version: integer(),
    createdAt: datetime(),
    updatedAt: datetime(),
    authorizationVersion: bigInteger(),
  },
})
