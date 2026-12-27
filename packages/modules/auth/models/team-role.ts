import { Model, datetime, text } from 'aonida/models/declarations'

export default Model({
  name: 'authTeamRole',
  storage: 'external',
  tableName: 'cms_team_roles',
  schema: {
    teamId: text(),
    roleId: text(),
    assignedBy: text().nullish(),
    assignedAt: datetime(),
  },
})
