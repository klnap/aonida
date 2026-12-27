import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authTeamMember',
  storage: 'external',
  tableName: 'cms_team_members',
  schema: {
    teamId: text(),
    userId: text(),
    createdAt: datetime(),
  },
})
