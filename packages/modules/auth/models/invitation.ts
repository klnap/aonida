import { Model, datetime, json, text } from 'aonida/models/declarations'

// The invitation store persists the digest as PostgreSQL bytea.
function binaryDigest(): { type: 'bytea'; sensitive: true; required: true } {
  return { type: 'bytea', sensitive: true, required: true }
}

export default Model({
  name: 'authInvitation',
  storage: 'external',
  tableName: 'cms_invitations',
  schema: {
    id: text(),
    email: text(),
    roleIds: json(),
    tokenDigest: binaryDigest(),
    status: text(),
    expiresAt: datetime(),
    createdAt: datetime(),
    createdBy: text().nullish(),
    acceptedAt: datetime().nullish(),
    acceptedUserId: text().nullish(),
    revokedAt: datetime().nullish(),
    teamIds: json(),
  },
})
