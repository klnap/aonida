import { databaseWindow } from 'aonida/database/postgres/pagination'
import type { AccessControlDatabaseOperations, AccessInvitationRecord, AccessRoleMember, AccessRoleRecord, AccessTeamMember, AccessTeamRecord, AccessTeamReference, AccessUserRecord, AccessUserRoleAssignment } from 'aonida/database'
import { sql } from 'aonida/database/postgres/orm/sql'
import type { Database } from 'aonida/database/postgres'

/** RBAC records are application state; PostgreSQL is authoritative for credentials and sessions. */
export function postgresAccessControl(db: Database): AccessControlDatabaseOperations {
  const role = (row: Record<string, unknown>): AccessRoleRecord => ({
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    permissions: parsePermissionIds(row.permissions),
    version: Number(row.version),
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  })
  const user = (row: Record<string, unknown>, assignments: readonly AccessUserRoleAssignment[], teamMemberships: readonly AccessTeamReference[] = []): AccessUserRecord => ({
    userId: String(row.user_id), email: String(row.email), name: String(row.name),
    firstName: String(row.first_name ?? ''), lastName: String(row.last_name ?? ''),
    profile: parseProfile(row.profile), status: row.status === 'active' ? 'active' : 'inactive',
    superAdmin: row.superAdmin === true,
    roles: assignments.filter(assignment => assignment.direct).map(assignment => assignment.role),
    effectiveRoleAssignments: assignments,
    teamMemberships,
    version: Number(row.version),
    createdAt: asIso(row.created_at), updatedAt: asIso(row.updated_at),
  })
  const invitation = (row: Record<string, unknown>): AccessInvitationRecord => ({
    id: String(row.id), email: String(row.email),
    status: row.status === 'accepted' ? 'accepted' : row.status === 'revoked' ? 'revoked' : row.status === 'expired' || new Date(String(row.expires_at)).getTime() <= Date.now() ? 'expired' : 'pending',
    roleIds: parsePermissionIds(row.role_ids), teamIds: parsePermissionIds(row.team_ids), expiresAt: asIso(row.expires_at), createdAt: asIso(row.created_at),
    createdBy: row.created_by === null || row.created_by === undefined ? null : String(row.created_by),
    acceptedAt: row.accepted_at === null || row.accepted_at === undefined ? null : asIso(row.accepted_at),
  })
  const team = (row: Record<string, unknown>): AccessTeamRecord => ({
    id: String(row.id), name: String(row.name), description: String(row.description ?? ''),
    memberCount: Number(row.member_count ?? 0), version: Number(row.version),
    createdAt: asIso(row.created_at), updatedAt: asIso(row.updated_at),
  })
  const teamMember = (row: Record<string, unknown>): AccessTeamMember => ({
    userId: String(row.user_id), name: String(row.name), email: String(row.email), status: row.status === 'active' ? 'active' : 'inactive',
  })
  const teamWhere = (query: { readonly query?: string; readonly userId?: string }) => {
    const conditions = [sql`true`]
    const search = query.query?.trim()
    if (search) { const pattern = `%${search}%`; conditions.push(sql`(t.name ILIKE ${pattern} OR t.description ILIKE ${pattern})`) }
    if (query.userId) conditions.push(sql`EXISTS (SELECT 1 FROM public.cms_team_members tm WHERE tm.team_id = t.id AND tm.user_id = ${query.userId})`)
    return sql.join(conditions, sql` AND `)
  }
  const roleQuery = (userIds: readonly string[], lock = false) => sql`WITH direct_roles AS (
        SELECT ur.user_id, ur.role_id, true AS direct, NULL::text AS team_id, NULL::text AS team_name
        FROM public.cms_user_roles ur WHERE ur.user_id IN (${sql.join(userIds.map(id => sql`${id}`))})
        ${lock ? sql`ORDER BY ur.role_id FOR SHARE OF ur` : sql``}
      ), inherited_roles AS (
        SELECT tm.user_id, tr.role_id, false AS direct, t.id AS team_id, t.name AS team_name
        FROM public.cms_team_members tm JOIN public.cms_team_roles tr ON tr.team_id = tm.team_id
        JOIN public.cms_teams t ON t.id = tm.team_id
        WHERE tm.user_id IN (${sql.join(userIds.map(id => sql`${id}`))})
        ${lock ? sql`ORDER BY tm.team_id, tr.role_id FOR SHARE OF tm, tr` : sql``}
      ), assignments AS (
        SELECT * FROM direct_roles UNION ALL SELECT * FROM inherited_roles
      )
      SELECT a.user_id, a.direct, a.team_id, a.team_name,
        r.id, r.name, r.description, r.permissions, r.version, r.created_at, r.updated_at
      FROM assignments a JOIN public.cms_roles r ON r.id = a.role_id
      ORDER BY a.user_id, lower(r.name), r.id, lower(a.team_name), a.team_id ${lock ? sql`FOR SHARE OF r` : sql``}`
  const rolesFor = async (tx: Database, userIds: readonly string[], lock = false) => {
    if (!userIds.length) return new Map<string, AccessUserRoleAssignment[]>()
    return groupRoles(await tx.execute(roleQuery(userIds, lock)))
  }
  const groupRoles = (rows: readonly Record<string, unknown>[]) => {
    const grouped = new Map<string, Map<string, { role: AccessRoleRecord; direct: boolean; teams: { id: string; name: string }[] }>>()
    for (const row of rows) {
      const userId = String(row.user_id)
      const byRole = grouped.get(userId) ?? new Map()
      grouped.set(userId, byRole)
      const roleId = String(row.id)
      const value = byRole.get(roleId) ?? { role: role(row), direct: false, teams: [] }
      if (row.direct === true) value.direct = true
      if (row.team_id !== null && row.team_id !== undefined) value.teams.push({ id: String(row.team_id), name: String(row.team_name) })
      byRole.set(roleId, value)
    }
    return new Map([...grouped].map(([userId, byRole]) => [userId, [...byRole.values()].map(assignment => ({ ...assignment, teams: assignment.teams }))]))
  }
  const teamQuery = (userIds: readonly string[]) => sql`SELECT tm.user_id, t.id, t.name FROM public.cms_team_members tm
      JOIN public.cms_teams t ON t.id = tm.team_id WHERE tm.user_id IN (${sql.join(userIds.map(id => sql`${id}`))})
      ORDER BY tm.user_id, lower(t.name), t.id`
  const teamsFor = async (tx: Database, userIds: readonly string[]) => {
    const result = new Map<string, AccessTeamReference[]>()
    if (!userIds.length) return result
    const rows = await tx.execute(teamQuery(userIds))
    for (const row of rows) {
      const userId = String(row.user_id)
      const memberships = result.get(userId) ?? []
      memberships.push({ id: String(row.id), name: String(row.name) })
      result.set(userId, memberships)
    }
    return result
  }
  const canDelegateRoles = async (tx: Database, actorId: string, roleIds: readonly string[], registeredPermissionIds: readonly string[], protectedPermissionIds: readonly string[]) => {
    const [actor] = await tx.execute(sql`SELECT c.status,
      EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = c.user_id) AS "superAdmin"
      FROM public.cms_users c WHERE c.user_id = ${actorId}`)
    if (!actor || actor.status !== 'active') return false
    const requestedIds = [...new Set(roleIds)]
    const targetRows = requestedIds.length ? await tx.execute(sql`SELECT id, permissions FROM public.cms_roles
      WHERE id IN (${sql.join(requestedIds.map(id => sql`${id}`))}) ORDER BY id FOR SHARE`) : []
    if (targetRows.length !== requestedIds.length) return 'role-not-found' as const
    const protectedPermissions = new Set(protectedPermissionIds)
    const knownPermissions = new Set(registeredPermissionIds)
    const targetPermissions = new Set(targetRows.flatMap(row => parsePermissionIds(row.permissions)))
    if ([...targetPermissions].some(permission => protectedPermissions.has(permission) || !knownPermissions.has(permission))) return false
    if (actor.superAdmin === true) return true
    const assignments = await rolesFor(tx, [actorId])
    const actorPermissions = new Set((assignments.get(actorId) ?? []).flatMap(assignment => assignment.role.permissions)
      .filter(permission => knownPermissions.has(permission) && !protectedPermissions.has(permission)))
    if (!actorPermissions.has('teams:write')) return false
    for (const permission of targetPermissions) {
      if (!actorPermissions.has(permission)) return false
    }
    return true
  }

  const visibleUser = (viewer: string) => sql`(u.id = ${viewer} OR
    EXISTS (SELECT FROM public.cms_administrators WHERE user_id = ${viewer}) OR
    EXISTS (SELECT FROM public.cms_team_members mine JOIN public.cms_team_members peer USING (team_id)
      WHERE mine.user_id = ${viewer} AND peer.user_id = u.id))`
  return {
    async teamActivity(viewer) {
      const rows = await db.execute(sql`SELECT u.id, u.name, c.avatar ->> 'id' AS avatar,
        (SELECT max(s."updatedAt") FROM public.session s WHERE s."userId" = u.id
          AND s."updatedAt" BETWEEN s."createdAt" AND statement_timestamp()
          AND s."expiresAt" > statement_timestamp() AND s."updatedAt" > statement_timestamp() - interval '1 hour') AS activity
        FROM public.cms_users c JOIN public."user" u ON u.id = c.user_id
        WHERE c.status = 'active' AND ${visibleUser(viewer)}
        ORDER BY (u.id = ${viewer}) DESC, activity DESC NULLS LAST, u.id LIMIT 100`)
      return rows.map(row => ({ id: 'user:' + row.id, name: String(row.name),
        ...(row.avatar ? { avatar: String(row.avatar) } : {}), ...(row.activity ? { lastActive: asIso(row.activity) } : {}) }))
    },
    async avatar(viewer, id) {
      const [row] = await db.execute(sql`SELECT c.avatar FROM public.cms_users c JOIN public."user" u ON u.id = c.user_id
        WHERE c.status = 'active' AND c.avatar ->> 'id' = ${id} AND ${visibleUser(viewer)}`)
      return row?.avatar ?? null
    },
    async replaceAvatar(userId, expected, avatar) {
      const [row] = await db.execute(sql`WITH current AS (
        SELECT user_id, avatar FROM public.cms_users WHERE user_id = ${userId} AND status = 'active'
          AND (avatar ->> 'id') IS NOT DISTINCT FROM ${expected}::text FOR UPDATE
      ) UPDATE public.cms_users c SET avatar = ${avatar ? JSON.stringify(avatar) : null}::jsonb
        FROM current WHERE c.user_id = current.user_id RETURNING current.avatar`)
      return row ? { previous: row.avatar } : null
    },
    async isActiveUser(userId) {
      const rows = await db.execute(sql`SELECT 1 FROM public.cms_users WHERE user_id = ${userId} AND status = 'active' FOR SHARE`)
      return rows.length > 0
    },
    async listRoles() {
      const rows = await db.execute(sql`SELECT id, name, description, permissions, version, created_at, updated_at
        FROM public.cms_roles ORDER BY lower(name), id`)
      return rows.map(role)
    },
    async getRole(id) {
      const [row] = await db.execute(sql`SELECT id, name, description, permissions, version, created_at, updated_at
        FROM public.cms_roles WHERE id = ${id}`)
      return row ? role(row) : null
    },
    async createRole(input) {
      const [row] = await db.execute(sql`INSERT INTO public.cms_roles (id, name, description, permissions, created_by, updated_by)
        VALUES (${input.id}, ${input.name}, ${input.description}, ${JSON.stringify(input.permissions)}::jsonb, ${input.actorId}, ${input.actorId})
        RETURNING id, name, description, permissions, version, created_at, updated_at`)
      return role(row!)
    },
    async updateRole(input) {
      return db.transaction(async tx => {
        const [row] = await tx.execute(sql`UPDATE public.cms_roles
          SET name = ${input.name}, description = ${input.description}, permissions = ${JSON.stringify(input.permissions)}::jsonb,
              version = version + 1, updated_at = clock_timestamp(), updated_by = ${input.actorId}
          WHERE id = ${input.id} AND version = ${input.expectedVersion}
          RETURNING id, name, description, permissions, version, created_at, updated_at`)
        if (row) return role(row)
        const [existing] = await tx.execute(sql`SELECT 1 FROM public.cms_roles WHERE id = ${input.id}`)
        return existing ? 'conflict' : 'not-found'
      })
    },
    async deleteRole(id) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT id FROM public.cms_roles WHERE id = ${id} FOR UPDATE`)
        if (!existing) return 'not-found'
        const [assigned] = await tx.execute(sql`SELECT 1 WHERE
          EXISTS (SELECT 1 FROM public.cms_user_roles WHERE role_id = ${id}) OR
          EXISTS (SELECT 1 FROM public.cms_team_roles WHERE role_id = ${id}) OR
          EXISTS (SELECT 1 FROM public.cms_invitations WHERE status = 'pending' AND expires_at > clock_timestamp() AND role_ids ? ${id})`)
        if (assigned) return 'assigned'
        await tx.execute(sql`DELETE FROM public.cms_roles WHERE id = ${id}`)
        return 'deleted'
      })
    },
    async listRoleMembers(id): Promise<readonly AccessRoleMember[]> {
      const rows = await db.execute(sql`SELECT u.id, u.name, u.email FROM public.cms_user_roles ur
        JOIN public."user" u ON u.id = ur.user_id WHERE ur.role_id = ${id} ORDER BY lower(u.name), u.id LIMIT 1000`)
      return rows.map(row => ({ id: String(row.id), name: String(row.name), email: String(row.email) }))
    },
    async getUserAuthorization(userId, lock) {
      if (!lock) {
        // One statement snapshot. Aggregate the two independent sequences separately so
        // teams without roles survive and team count never multiplies role assignments.
        const [row] = await db.execute(sql`SELECT u.id, c.status,
          EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS administrator,
          ARRAY(SELECT to_jsonb(assignment) FROM (${roleQuery([userId])}) assignment) AS assignments,
          ARRAY(SELECT to_jsonb(team) FROM (${teamQuery([userId])}) team) AS memberships
          FROM public."user" u LEFT JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${userId}`)
        if (!row) return null
        const effectiveRoleAssignments = groupRoles(row.assignments).get(userId) ?? []
        const teamMemberships = row.memberships.map((team: AccessTeamReference) => ({ id: team.id, name: team.name }))
        return { userId: String(row.id), status: row.status === 'active' ? 'active' : 'inactive', superAdmin: row.administrator === true,
          roles: effectiveRoleAssignments.filter(assignment => assignment.direct).map(assignment => assignment.role),
          effectiveRoleAssignments, teamMemberships }
      }
      return db.transaction(async tx => {
        // Sensitive final checks lock. Read and protect the same grant paths,
        // including shared role definitions, until the surrounding transaction commits.
        const [row] = await tx.execute(sql`SELECT u.id, coalesce(c.status, 'inactive') AS status,
          EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id FOR SHARE) AS "superAdmin"
          FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${userId}
          FOR SHARE OF u, c`)
        if (!row) return null
        const assignments = await rolesFor(tx, [userId], true)
        const teamMemberships = await teamsFor(tx, [userId])
        const effectiveRoleAssignments = assignments.get(userId) ?? []
        return { userId: String(row.id), status: row.status === 'active' ? 'active' : 'inactive', superAdmin: row.superAdmin === true,
          roles: effectiveRoleAssignments.filter(assignment => assignment.direct).map(assignment => assignment.role), effectiveRoleAssignments,
          teamMemberships: teamMemberships.get(userId) ?? [] }
      })
    },
    async getUserProfile(userId) {
      return db.transaction(async tx => {
        const [row] = await tx.execute(sql`SELECT u.id AS user_id, u.email, u.name, c.first_name, c.last_name, c.profile, c.status,
          c.version, c.created_at, c.updated_at,
          EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"
          FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${userId}`)
        if (!row) return null
        const assigned = await rolesFor(tx, [userId])
        const memberships = await teamsFor(tx, [userId])
        return user(row, assigned.get(userId) ?? [], memberships.get(userId) ?? [])
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async listUsers(query) {
      return db.transaction(async tx => {
        const conditions = [sql`true`]
        if (query.status) conditions.push(sql`c.status = ${query.status}`)
        if (query.roleId) conditions.push(query.roleAssignment === 'direct'
          ? sql`EXISTS (SELECT 1 FROM public.cms_user_roles ur WHERE ur.user_id = u.id AND ur.role_id = ${query.roleId})`
          : sql`(EXISTS (SELECT 1 FROM public.cms_user_roles ur WHERE ur.user_id = u.id AND ur.role_id = ${query.roleId}) OR
            EXISTS (SELECT 1 FROM public.cms_team_members tm JOIN public.cms_team_roles tr ON tr.team_id = tm.team_id WHERE tm.user_id = u.id AND tr.role_id = ${query.roleId}))`)
        if (query.teamId) conditions.push(sql`EXISTS (SELECT 1 FROM public.cms_team_members tm WHERE tm.user_id = u.id AND tm.team_id = ${query.teamId})`)
        if (query.withoutTeams) conditions.push(sql`NOT EXISTS (SELECT 1 FROM public.cms_team_members tm WHERE tm.user_id = u.id)`)
        const search = query.query?.trim() || null
        if (search) {
          const pattern = `%${search}%`
          conditions.push(sql`(u.email ILIKE ${pattern} OR u.name ILIKE ${pattern} OR c.first_name ILIKE ${pattern} OR c.last_name ILIKE ${pattern})`)
        }
        const where = sql.join(conditions, sql` AND `)
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`u.id AS user_id, u.email, u.name, c.first_name, c.last_name, c.profile, c.status,
          c.version, c.created_at, c.updated_at,
          EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"`,
          from: sql`FROM public."user" u
          JOIN public.cms_users c ON c.user_id = u.id WHERE ${where}`,
          order: [
            { expression: sql`lower(c.last_name)`, direction: 'asc', nullable: false },
            { expression: sql`lower(c.first_name)`, direction: 'asc', nullable: false },
            { expression: sql`lower(u.email)`, direction: 'asc', nullable: false },
            { expression: sql`u.id`, direction: 'asc', nullable: false },
          ],
        })
        const userIds = rows.map(row => String(row.user_id))
        const assigned = await rolesFor(tx, userIds)
        const memberships = await teamsFor(tx, userIds)
        return { results: rows.map(row => user(row, assigned.get(String(row.user_id)) ?? [], memberships.get(String(row.user_id)) ?? [])), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async listEligibleUsers(query) {
      if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100 || query.query !== undefined && (typeof query.query !== 'string' || query.query.length > 120)) throw new TypeError('Invalid eligible-user lookup bounds.')
      const search = query.query?.trim()
      const rows = await db.execute(sql`SELECT u.id, u.name, u.email FROM public."user" u
        JOIN public.cms_users c ON c.user_id = u.id WHERE c.status = 'active'
        AND (${search ?? null}::text IS NULL OR u.email ILIKE ${search ? `%${search}%` : null} OR u.name ILIKE ${search ? `%${search}%` : null})
        ORDER BY lower(u.name), u.id LIMIT ${query.limit}`)
      return rows.map(row => ({ id: String(row.id), name: String(row.name), email: String(row.email) }))
    },
    async listInvitations(query) {
      const state = query.status === 'pending' ? sql`status = 'pending' AND expires_at > transaction_timestamp()`
        : query.status === 'expired' ? sql`status = 'expired' OR (status = 'pending' AND expires_at <= transaction_timestamp())`
        : query.status === undefined ? sql`true` : sql`status = ${query.status}`
      return db.transaction(async tx => {
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`id, email, role_ids, team_ids, status, expires_at, created_at, created_by, accepted_at`,
          from: sql`FROM public.cms_invitations WHERE ${state}`,
          order: [
            { expression: sql`created_at`, direction: 'desc', nullable: false },
            { expression: sql`id`, direction: 'asc', nullable: false },
          ],
        })
        return { results: rows.map(invitation), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async createInvitation(input) {
      return db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.email}, 7193841))`)
        const [existingUser] = await tx.execute(sql`SELECT 1 FROM public."user" WHERE lower(email) = ${input.email} LIMIT 1`)
        if (existingUser) return 'user-exists'
        const roleIds = [...new Set(input.roleIds)]
        const roles = roleIds.length ? await tx.execute(sql`SELECT id FROM public.cms_roles WHERE id IN (${sql.join(roleIds.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (roles.length !== roleIds.length) return 'role-not-found'
        const teamIds = [...new Set(input.teamIds)]
        const teams = teamIds.length ? await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id IN (${sql.join(teamIds.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (teams.length !== teamIds.length) return 'team-not-found'
        await tx.execute(sql`UPDATE public.cms_invitations SET status = 'expired'
          WHERE email = ${input.email} AND status = 'pending' AND expires_at <= clock_timestamp()`)
        await tx.execute(sql`UPDATE public.cms_invitations SET status = 'revoked', revoked_at = clock_timestamp()
          WHERE email = ${input.email} AND status = 'pending'`)
        const [row] = await tx.execute(sql`INSERT INTO public.cms_invitations (id, email, role_ids, team_ids, token_digest, expires_at, created_by)
          VALUES (${input.id}, ${input.email}, ${JSON.stringify(roleIds)}::jsonb, ${JSON.stringify(teamIds)}::jsonb, ${Buffer.from(input.tokenDigest)}, ${input.expiresAt}, ${input.actorId})
          RETURNING id, email, role_ids, team_ids, status, expires_at, created_at, created_by, accepted_at`)
        return invitation(row!)
      })
    },
    async inspectInvitation(tokenDigest) {
      const [row] = await db.execute(sql`SELECT id, email, role_ids, team_ids, status, expires_at, created_at, created_by, accepted_at
        FROM public.cms_invitations WHERE token_digest = ${Buffer.from(tokenDigest)}`)
      return row ? invitation(row) : null
    },
    async revokeInvitation(id) {
      return db.transaction(async tx => {
        const [row] = await tx.execute(sql`UPDATE public.cms_invitations SET status = 'revoked', revoked_at = clock_timestamp()
          WHERE id = ${id} AND status = 'pending' AND expires_at > clock_timestamp() RETURNING id`)
        if (row) return 'revoked'
        const [existing] = await tx.execute(sql`UPDATE public.cms_invitations SET status = 'expired'
          WHERE id = ${id} AND status = 'pending' AND expires_at <= clock_timestamp() RETURNING id`)
        if (existing) return 'not-pending'
        const [found] = await tx.execute(sql`SELECT 1 FROM public.cms_invitations WHERE id = ${id}`)
        return found ? 'not-pending' : 'not-found'
      })
    },
    async acceptInvitation(input) {
      return db.transaction(async tx => {
        const [row] = await tx.execute(sql`SELECT id, email, role_ids, team_ids, status, expires_at, created_at, created_by, accepted_at
          FROM public.cms_invitations WHERE token_digest = ${Buffer.from(input.tokenDigest)} FOR UPDATE`)
        if (!row) return 'invalid'
        if (row.status !== 'pending') return row.status === 'accepted' ? 'already-accepted' : 'invalid'
        if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
          await tx.execute(sql`UPDATE public.cms_invitations SET status = 'expired' WHERE id = ${String(row.id)} AND status = 'pending'`)
          return 'invalid'
        }
        const [identity] = await tx.execute(sql`SELECT email FROM public."user" WHERE id = ${input.userId} FOR KEY SHARE`)
        if (!identity || String(identity.email).toLowerCase() !== String(row.email)) return 'invalid'
        const [existing] = await tx.execute(sql`SELECT 1 FROM public.cms_users WHERE user_id = ${input.userId}`)
        if (existing) return 'invalid'
        const roleIds = parsePermissionIds(row.role_ids)
        const roles = roleIds.length ? await tx.execute(sql`SELECT id FROM public.cms_roles WHERE id IN (${sql.join(roleIds.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (roles.length !== roleIds.length) return 'role-not-found'
        const teamIds = parsePermissionIds(row.team_ids)
        const teams = teamIds.length ? await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id IN (${sql.join(teamIds.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (teams.length !== teamIds.length) return 'team-not-found'
        await tx.execute(sql`INSERT INTO public.cms_users (user_id, first_name, last_name)
          VALUES (${input.userId}, ${input.firstName.trim()}, ${input.lastName.trim()})`)
        if (roleIds.length) {
          const assignments = roleIds.map(roleId => sql`(${input.userId}, ${roleId}, ${row.created_by})`)
          await tx.execute(sql`INSERT INTO public.cms_user_roles (user_id, role_id, granted_by) VALUES ${sql.join(assignments, sql`, `)}`)
        }
        if (teamIds.length) {
          const memberships = teamIds.map(teamId => sql`(${teamId}, ${input.userId})`)
          await tx.execute(sql`INSERT INTO public.cms_team_members (team_id, user_id) VALUES ${sql.join(memberships, sql`, `)} ON CONFLICT DO NOTHING`)
        }
        if (teamIds.length) await tx.execute(sql`UPDATE public.cms_teams SET authorization_version = authorization_version + 1
          WHERE id IN (${sql.join(teamIds.map(id => sql`${id}`))})`)
        const [accepted] = await tx.execute(sql`UPDATE public.cms_invitations SET status = 'accepted', accepted_at = clock_timestamp(), accepted_user_id = ${input.userId}
          WHERE id = ${String(row.id)} AND status = 'pending' RETURNING id, email, role_ids, team_ids, status, expires_at, created_at, created_by, accepted_at`)
        return accepted ? invitation(accepted) : 'invalid'
      })
    },
    async updateUser(input) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT u.id, EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"
          FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${input.userId} FOR UPDATE OF u, c`)
        if (!existing) return 'not-found'
        if (existing.superAdmin === true) return 'protected-super-admin'
        const [row] = await tx.execute(sql`UPDATE public.cms_users SET first_name = ${input.firstName.trim()}, last_name = ${input.lastName.trim()},
          profile = ${JSON.stringify(input.profile)}::jsonb, version = version + 1, updated_at = clock_timestamp()
          WHERE user_id = ${input.userId} AND version = ${input.expectedVersion}
          RETURNING user_id, first_name, last_name, profile, status, version, created_at, updated_at`)
        if (!row) return 'conflict'
        const name = [input.firstName.trim(), input.lastName.trim()].filter(Boolean).join(' ')
        await tx.execute(sql`UPDATE public."user" SET name = ${name}, "updatedAt" = clock_timestamp() WHERE id = ${input.userId}`)
        const [identity] = await tx.execute(sql`SELECT email, name FROM public."user" WHERE id = ${input.userId}`)
        const assigned = await rolesFor(tx, [input.userId])
        const memberships = await teamsFor(tx, [input.userId])
        return user({ ...row, email: identity?.email, name: identity?.name, superAdmin: false }, assigned.get(input.userId) ?? [], memberships.get(input.userId) ?? [])
      })
    },
    async updateOwnUserProfile(input) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT u.id FROM public."user" u
          JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${input.userId} AND c.status = 'active' FOR UPDATE OF u, c`)
        if (!existing) return 'not-found'
        const [row] = await tx.execute(sql`UPDATE public.cms_users
          SET first_name = ${input.firstName.trim()}, last_name = ${input.lastName.trim()},
              profile = ${JSON.stringify(input.profile)}::jsonb, version = version + 1, updated_at = clock_timestamp()
          WHERE user_id = ${input.userId} AND version = ${input.expectedVersion}
          RETURNING user_id, first_name, last_name, profile, status, version, created_at, updated_at`)
        if (!row) return 'conflict'
        const name = [input.firstName.trim(), input.lastName.trim()].filter(Boolean).join(' ')
        await tx.execute(sql`UPDATE public."user" SET name = ${name}, "updatedAt" = clock_timestamp() WHERE id = ${input.userId}`)
        const [identity] = await tx.execute(sql`SELECT email, name FROM public."user" WHERE id = ${input.userId}`)
        const [grant] = await tx.execute(sql`SELECT 1 FROM public.cms_administrators WHERE user_id = ${input.userId}`)
        const assigned = await rolesFor(tx, [input.userId])
        const memberships = await teamsFor(tx, [input.userId])
        return user({ ...row, email: identity?.email, name: identity?.name, superAdmin: Boolean(grant) }, assigned.get(input.userId) ?? [], memberships.get(input.userId) ?? [])
      })
    },
    async setUserStatus(input) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT u.id, EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"
          FROM public."user" u JOIN public.cms_users c ON c.user_id = u.id WHERE u.id = ${input.userId} FOR UPDATE OF u, c`)
        if (!existing) return 'not-found'
        if (existing.superAdmin === true) return 'protected-super-admin'
        const [row] = await tx.execute(sql`UPDATE public.cms_users SET status = ${input.status}, version = version + 1, updated_at = clock_timestamp()
          WHERE user_id = ${input.userId} AND version = ${input.expectedVersion}
          RETURNING user_id, first_name, last_name, profile, status, version, created_at, updated_at`)
        if (!row) return 'conflict'
        // Revoke only after the guarded update succeeds, before activation becomes visible.
        // A failed deletion rolls activation back. Deactivation must stay committed on cleanup failure.
        if (input.status === 'active') await tx.execute(sql`DELETE FROM public.session WHERE "userId" = ${input.userId}`)
        const [identity] = await tx.execute(sql`SELECT email, name FROM public."user" WHERE id = ${input.userId}`)
        const assigned = await rolesFor(tx, [input.userId])
        const memberships = await teamsFor(tx, [input.userId])
        return user({ ...row, email: identity?.email, name: identity?.name, superAdmin: false }, assigned.get(input.userId) ?? [], memberships.get(input.userId) ?? [])
      })
    },
    async replaceUserRoles(input) {
      return db.transaction(async tx => {
        const [target] = await tx.execute(sql`SELECT u.id, EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = u.id) AS "superAdmin"
          FROM public."user" u WHERE u.id = ${input.userId} FOR UPDATE`)
        if (!target) return 'not-found'
        if (target.superAdmin === true) return 'protected-super-admin'
        const ids = [...new Set(input.roleIds)]
        const existing = ids.length ? await tx.execute(sql`SELECT id FROM public.cms_roles WHERE id IN (${sql.join(ids.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (existing.length !== ids.length) return 'role-not-found'
        await tx.execute(sql`DELETE FROM public.cms_user_roles WHERE user_id = ${input.userId}`)
        for (const id of ids) await tx.execute(sql`INSERT INTO public.cms_user_roles (user_id, role_id, granted_by)
          VALUES (${input.userId}, ${id}, ${input.actorId})`)
        return 'updated'
      })
    },
    async changeUserRoleAssignments(input) {
      return db.transaction(async tx => {
        const userIds = [...new Set(input.userIds)]
        const users = await tx.execute(sql`SELECT c.user_id,
          EXISTS (SELECT 1 FROM public.cms_administrators a WHERE a.user_id = c.user_id) AS "superAdmin"
          FROM public.cms_users c WHERE c.user_id IN (${sql.join(userIds.map(id => sql`${id}`))}) ORDER BY c.user_id FOR UPDATE OF c`)
        if (users.length !== userIds.length) return 'user-not-found'
        if (users.some(row => row.superAdmin === true)) return 'protected-super-admin'
        const roleIds = [...new Set([...input.addRoleIds, ...input.removeRoleIds])]
        const roles = roleIds.length ? await tx.execute(sql`SELECT id FROM public.cms_roles WHERE id IN (${sql.join(roleIds.map(id => sql`${id}`))}) ORDER BY id FOR KEY SHARE`) : []
        if (roles.length !== roleIds.length) return 'role-not-found'
        if (input.removeRoleIds.length) await tx.execute(sql`DELETE FROM public.cms_user_roles
          WHERE user_id IN (${sql.join(userIds.map(id => sql`${id}`))}) AND role_id IN (${sql.join(input.removeRoleIds.map(id => sql`${id}`))})`)
        const additions = userIds.flatMap(userId => input.addRoleIds.map(roleId => sql`(${userId}, ${roleId}, ${input.actorId})`))
        if (additions.length) await tx.execute(sql`INSERT INTO public.cms_user_roles (user_id, role_id, granted_by)
          VALUES ${sql.join(additions, sql`, `)} ON CONFLICT DO NOTHING`)
        return 'updated'
      }, { isolationLevel: 'repeatable read' })
    },
    async listTeams(query) {
      return db.transaction(async tx => {
        const where = teamWhere(query)
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`t.id, t.name, t.description, t.version, t.created_at, t.updated_at,
          (SELECT count(*)::int FROM public.cms_team_members tm WHERE tm.team_id = t.id) AS member_count`,
          from: sql`FROM public.cms_teams t WHERE ${where}`,
          order: [
            { expression: sql`lower(t.name)`, direction: 'asc', nullable: false },
            { expression: sql`t.id`, direction: 'asc', nullable: false },
          ],
        })
        return { results: rows.map(team), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async createTeam(input) {
      const [row] = await db.execute(sql`INSERT INTO public.cms_teams (id, name, description)
        VALUES (${input.id}, ${input.name}, ${input.description})
        RETURNING id, name, description, version, created_at, updated_at, 0::int AS member_count`)
      return team(row!)
    },
    async updateTeam(input) {
      return db.transaction(async tx => {
        const [row] = await tx.execute(sql`UPDATE public.cms_teams SET name = ${input.name}, description = ${input.description},
          version = version + 1, updated_at = clock_timestamp() WHERE id = ${input.id} AND version = ${input.expectedVersion}
          RETURNING id, name, description, version, created_at, updated_at`)
        if (row) {
          const [count] = await tx.execute(sql`SELECT count(*)::int AS member_count FROM public.cms_team_members WHERE team_id = ${input.id}`)
          return team({ ...row, member_count: count?.member_count ?? 0 })
        }
        const [existing] = await tx.execute(sql`SELECT 1 FROM public.cms_teams WHERE id = ${input.id}`)
        return existing ? 'conflict' : 'not-found'
      })
    },
    async deleteTeam(id) {
      return db.transaction(async tx => {
        const [teamRow] = await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id = ${id} FOR UPDATE`)
        if (!teamRow) return 'not-found'
        const [invitation] = await tx.execute(sql`SELECT 1 FROM public.cms_invitations
          WHERE status = 'pending' AND expires_at > clock_timestamp() AND team_ids ? ${id} LIMIT 1`)
        if (invitation) return 'pending-invitation'
        await tx.execute(sql`DELETE FROM public.cms_teams WHERE id = ${id}`)
        return 'deleted'
      })
    },
    async listTeamMembers(query) {
      return db.transaction(async tx => {
        const search = query.query?.trim()
        const pattern = search ? `%${search}%` : null
        const where = sql`tm.team_id = ${query.teamId} AND (${search ?? null}::text IS NULL OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern} OR c.first_name ILIKE ${pattern} OR c.last_name ILIKE ${pattern})`
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`u.id AS user_id, u.name, u.email, c.status`,
          from: sql`FROM public.cms_team_members tm
          JOIN public.cms_users c ON c.user_id = tm.user_id JOIN public."user" u ON u.id = tm.user_id WHERE ${where}`,
          order: [
            { expression: sql`lower(u.name)`, direction: 'asc', nullable: false },
            { expression: sql`u.id`, direction: 'asc', nullable: false },
          ],
        })
        return { results: rows.map(teamMember), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async listTeamCandidates(input) {
      if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new TypeError('Invalid team user lookup bounds.')
      const search = input.query?.trim() || null
      const pattern = search ? `%${search}%` : null
      const rows = await db.execute(sql`SELECT u.id AS user_id, u.name, u.email, c.status FROM public."user" u
        JOIN public.cms_users c ON c.user_id = u.id
        WHERE (${search ?? null}::text IS NULL OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern} OR c.first_name ILIKE ${pattern} OR c.last_name ILIKE ${pattern})
        ORDER BY lower(u.name), u.id LIMIT ${input.limit}`)
      return rows.map(teamMember)
    },
    async listTeamRoles(teamId) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT 1 FROM public.cms_teams WHERE id = ${teamId}`)
        if (!existing) return null
        const rows = await tx.execute(sql`SELECT r.id, r.name, r.description, r.permissions, r.version, r.created_at, r.updated_at
          FROM public.cms_team_roles tr JOIN public.cms_roles r ON r.id = tr.role_id
          WHERE tr.team_id = ${teamId} ORDER BY lower(r.name), r.id`)
        return rows.map(role)
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async listRoleTeams(query) {
      return db.transaction(async tx => {
        const [existing] = await tx.execute(sql`SELECT 1 FROM public.cms_roles WHERE id = ${query.roleId}`)
        if (!existing) return 'role-not-found'
        const conditions = [sql`tr.role_id = ${query.roleId}`]
        const search = query.query?.trim()
        if (search) { const pattern = `%${search}%`; conditions.push(sql`(t.name ILIKE ${pattern} OR t.description ILIKE ${pattern})`) }
        const where = sql.join(conditions, sql` AND `)
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`t.id, t.name, t.description, t.version, t.created_at, t.updated_at,
          (SELECT count(*)::int FROM public.cms_team_members tm WHERE tm.team_id = t.id) AS member_count`,
          from: sql`FROM public.cms_team_roles tr
          JOIN public.cms_teams t ON t.id = tr.team_id WHERE ${where}`,
          order: [
            { expression: sql`lower(t.name)`, direction: 'asc', nullable: false },
            { expression: sql`t.id`, direction: 'asc', nullable: false },
          ],
        })
        return { results: rows.map(team), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async changeTeamRoles(input) {
      return db.transaction(async tx => {
        const [teamRow] = await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id = ${input.teamId} FOR UPDATE`)
        if (!teamRow) return 'team-not-found'
        const grantable = await canDelegateRoles(tx, input.actorId, input.addRoleIds, input.registeredPermissionIds, input.protectedPermissionIds)
        if (grantable === 'role-not-found') return grantable
        if (!grantable) return 'forbidden'
        let changed = false
        if (input.removeRoleIds.length) changed = (await tx.execute(sql`DELETE FROM public.cms_team_roles
          WHERE team_id = ${input.teamId} AND role_id IN (${sql.join(input.removeRoleIds.map(id => sql`${id}`))}) RETURNING role_id`)).length > 0
        if (input.addRoleIds.length) {
          const assignments = input.addRoleIds.map(roleId => sql`(${input.teamId}, ${roleId}, ${input.actorId})`)
          changed = (await tx.execute(sql`INSERT INTO public.cms_team_roles (team_id, role_id, assigned_by)
            VALUES ${sql.join(assignments, sql`, `)} ON CONFLICT DO NOTHING RETURNING role_id`)).length > 0 || changed
        }
        if (changed) await tx.execute(sql`UPDATE public.cms_teams SET authorization_version = authorization_version + 1 WHERE id = ${input.teamId}`)
        return 'updated'
      }, { isolationLevel: 'repeatable read' })
    },
    async changeTeamMembers(input) {
      return db.transaction(async tx => {
        const [teamRow] = await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id = ${input.teamId} FOR UPDATE`)
        if (!teamRow) return 'team-not-found'
        const assigned = input.addUserIds.length ? await tx.execute(sql`SELECT role_id FROM public.cms_team_roles WHERE team_id = ${input.teamId}`) : []
        const grantable = await canDelegateRoles(tx, input.actorId, assigned.map(row => String(row.role_id)), input.registeredPermissionIds, input.protectedPermissionIds)
        if (grantable !== true) return grantable === 'role-not-found' ? 'team-not-found' : 'forbidden'
        const userIds = [...new Set([...input.addUserIds, ...input.removeUserIds])]
        const users = userIds.length ? await tx.execute(sql`SELECT user_id FROM public.cms_users WHERE user_id IN (${sql.join(userIds.map(id => sql`${id}`))}) FOR KEY SHARE`) : []
        if (users.length !== userIds.length) return 'user-not-found'
        let changed = false
        if (input.removeUserIds.length) changed = (await tx.execute(sql`DELETE FROM public.cms_team_members WHERE team_id = ${input.teamId} AND user_id IN (${sql.join(input.removeUserIds.map(id => sql`${id}`))}) RETURNING user_id`)).length > 0
        if (input.addUserIds.length) {
          const memberships = input.addUserIds.map(userId => sql`(${input.teamId}, ${userId})`)
          changed = (await tx.execute(sql`INSERT INTO public.cms_team_members (team_id, user_id) VALUES ${sql.join(memberships, sql`, `)} ON CONFLICT DO NOTHING RETURNING user_id`)).length > 0 || changed
        }
        if (changed) await tx.execute(sql`UPDATE public.cms_teams SET authorization_version = authorization_version + 1 WHERE id = ${input.teamId}`)
        return 'updated'
      }, { isolationLevel: 'repeatable read' })
    },
    async listUserTeams(query) {
      return db.transaction(async tx => {
        const [user] = await tx.execute(sql`SELECT 1 FROM public.cms_users WHERE user_id = ${query.userId}`)
        if (!user) return 'user-not-found'
        const where = teamWhere({ ...query, userId: query.userId })
        const { rows, pagination } = await databaseWindow(tx, {
          ...query.window, select: sql`t.id, t.name, t.description, t.version, t.created_at, t.updated_at,
          (SELECT count(*)::int FROM public.cms_team_members tm WHERE tm.team_id = t.id) AS member_count`,
          from: sql`FROM public.cms_teams t WHERE ${where}`,
          order: [
            { expression: sql`lower(t.name)`, direction: 'asc', nullable: false },
            { expression: sql`t.id`, direction: 'asc', nullable: false },
          ],
        })
        return { results: rows.map(team), pagination }
      }, { isolationLevel: 'repeatable read', readOnly: true })
    },
    async changeUserTeams(input) {
      return db.transaction(async tx => {
        const teamIds = [...new Set([...input.addTeamIds, ...input.removeTeamIds])]
        const teams = teamIds.length ? await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id IN (${sql.join(teamIds.map(id => sql`${id}`))}) ORDER BY id FOR UPDATE`) : []
        if (teams.length !== teamIds.length) return 'team-not-found'
        const [user] = await tx.execute(sql`SELECT user_id FROM public.cms_users WHERE user_id = ${input.userId} FOR UPDATE`)
        if (!user) return 'user-not-found'
        const assigned = input.addTeamIds.length ? await tx.execute(sql`SELECT DISTINCT role_id FROM public.cms_team_roles
          WHERE team_id IN (${sql.join(input.addTeamIds.map(id => sql`${id}`))})`) : []
        const grantable = await canDelegateRoles(tx, input.actorId, assigned.map(row => String(row.role_id)), input.registeredPermissionIds, input.protectedPermissionIds)
        if (grantable !== true) return grantable === 'role-not-found' ? 'team-not-found' : 'forbidden'
        const changedTeamIds = new Set<string>()
        if (input.removeTeamIds.length) {
          const removed = await tx.execute(sql`DELETE FROM public.cms_team_members WHERE user_id = ${input.userId} AND team_id IN (${sql.join(input.removeTeamIds.map(id => sql`${id}`))}) RETURNING team_id`)
          for (const row of removed) changedTeamIds.add(String(row.team_id))
        }
        if (input.addTeamIds.length) {
          const memberships = input.addTeamIds.map(teamId => sql`(${teamId}, ${input.userId})`)
          const inserted = await tx.execute(sql`INSERT INTO public.cms_team_members (team_id, user_id) VALUES ${sql.join(memberships, sql`, `)} ON CONFLICT DO NOTHING RETURNING team_id`)
          for (const row of inserted) changedTeamIds.add(String(row.team_id))
        }
        if (changedTeamIds.size) await tx.execute(sql`UPDATE public.cms_teams SET authorization_version = authorization_version + 1
          WHERE id IN (${sql.join([...changedTeamIds].map(id => sql`${id}`))})`)
        return 'updated'
      }, { isolationLevel: 'repeatable read' })
    },
    async changeUserMemberships(input) {
      return db.transaction(async tx => {
        const teamIds = [...new Set([...input.add, ...input.remove].map(item => item.teamId))]
        const teams = teamIds.length ? await tx.execute(sql`SELECT id FROM public.cms_teams WHERE id IN (${sql.join(teamIds.map(id => sql`${id}`))}) ORDER BY id FOR UPDATE`) : []
        if (teams.length !== teamIds.length) return 'team-not-found'
        const userIds = [...new Set([...input.add, ...input.remove].map(item => item.userId))]
        const users = userIds.length ? await tx.execute(sql`SELECT user_id FROM public.cms_users WHERE user_id IN (${sql.join(userIds.map(id => sql`${id}`))}) ORDER BY user_id FOR KEY SHARE`) : []
        if (users.length !== userIds.length) return 'user-not-found'
        const addTeamIds = [...new Set(input.add.map(item => item.teamId))]
        const assigned = addTeamIds.length ? await tx.execute(sql`SELECT DISTINCT role_id FROM public.cms_team_roles WHERE team_id IN (${sql.join(addTeamIds.map(id => sql`${id}`))})`) : []
        const grantable = await canDelegateRoles(tx, input.actorId, assigned.map(row => String(row.role_id)), input.registeredPermissionIds, input.protectedPermissionIds)
        if (grantable !== true) return grantable === 'role-not-found' ? 'team-not-found' : 'forbidden'
        const changedTeamIds = new Set<string>()
        if (input.remove.length) {
          const matches = sql.join(input.remove.map(item => sql`(team_id = ${item.teamId} AND user_id = ${item.userId})`), sql` OR `)
          const removed = await tx.execute(sql`DELETE FROM public.cms_team_members WHERE ${matches} RETURNING team_id`)
          for (const row of removed) changedTeamIds.add(String(row.team_id))
        }
        if (input.add.length) {
          const values = input.add.map(item => sql`(${item.teamId}, ${item.userId})`)
          const added = await tx.execute(sql`INSERT INTO public.cms_team_members (team_id, user_id)
            VALUES ${sql.join(values, sql`, `)} ON CONFLICT DO NOTHING RETURNING team_id`)
          for (const row of added) changedTeamIds.add(String(row.team_id))
        }
        if (changedTeamIds.size) await tx.execute(sql`UPDATE public.cms_teams SET authorization_version = authorization_version + 1
          WHERE id IN (${sql.join([...changedTeamIds].map(id => sql`${id}`))})`)
        return 'updated'
      }, { isolationLevel: 'repeatable read' })
    },
  }
}

function parsePermissionIds(value: unknown): readonly string[] {
  let parsed = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) } catch { return [] }
  }
  if (!Array.isArray(parsed)) return []
  return [...new Set(parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length <= 256))]
}

function parseProfile(value: unknown): Readonly<Record<string, import('aonida/database').JsonValue>> {
  let parsed = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) } catch { return {} }
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Readonly<Record<string, import('aonida/database').JsonValue>> : {}
}

function asIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

export function activeUser(id: string, lock: boolean) {
  return sql`SELECT user_id FROM public.cms_users WHERE user_id = ${id} AND status = 'active' ${lock ? sql`FOR SHARE` : sql``}`
}
