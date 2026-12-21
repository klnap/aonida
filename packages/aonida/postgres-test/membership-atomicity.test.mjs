import { expect, test } from 'vite-plus/test'
import { scenario } from './testing/management.mjs'

function check(name, work) {
  test(
    name,
    () =>
      scenario(
        async ({ dashboard, sql, request, authentication, services, deliveries, password }) => {
          const client = await dashboard()
          const role = await client.createAccessRole({
            name: 'Readers',
            permissions: ['documents:read'],
          })
          async function person(firstName) {
            const email = firstName.toLowerCase() + '@example.test'
            await client.createAccessInvitation({ email, roleIds: [role.id], expiresInDays: 1 })
            const name = { firstName, lastName: 'Editor' }
            const userId = await authentication.establishInvitedAccount({
              ...name,
              email,
              password,
            })
            await services.accessManagement.acceptInvitation({
              ...name,
              token: deliveries.at(-1).token,
              userId,
            })
            return userId
          }
          const a = await person('Ada'),
            b = await person('Ben')
          const x = (await client.createAccessTeam({ name: 'Alpha' })).id
          const y = (await client.createAccessTeam({ name: 'Beta' })).id
          const pair = (userId, teamId) => ({ userId, teamId })
          const ax = pair(a, x),
            ay = pair(a, y),
            bx = pair(b, x),
            by = pair(b, y)
          const state = async () => ({
            members: Array.from(
              await sql`select user_id as "userId",team_id as "teamId" from public.cms_team_members order by user_id,team_id`,
            ),
            versions: Object.fromEntries(
              (await sql`select id,authorization_version from public.cms_teams`).map((r) => [
                r.id,
                Number(r.authorization_version),
              ]),
            ),
          })
          const change = (add, remove = [], status = 200) =>
            request('access/memberships/bulk', 'PUT', { add, remove }, status)
          await work({ ax, ay, bx, by, x, y, a, b, request, change, state, sql })
        },
      ),
    60000,
  )
}

check(
  'bulk membership retries do not invalidate team authorization twice',
  async ({ ax, ay, bx, by, x, y, state, change }) => {
    const before = await state()
    await change([ax, bx])
    const first = await state()
    expect(first.versions).toEqual({ [x]: before.versions[x] + 1, [y]: before.versions[y] })
    await change([ax, bx], [ay])
    expect(await state()).toEqual(first)
    await change([ay, by], [ax, bx])
    const moved = await state()
    expect(moved.members).toHaveLength(2)
    expect(moved.members).toEqual(expect.arrayContaining([ay, by]))
    expect(moved.versions).toEqual({ [x]: first.versions[x] + 1, [y]: first.versions[y] + 1 })
    await change([ay, by], [ax, bx])
    expect(await state()).toEqual(moved)
  },
)

check(
  'missing removal targets prevent valid removals and additions in the same request',
  async ({ ax, by, state, change }) => {
    await change([ax])
    const before = await state()
    for (const missing of [
      { ...ax, userId: 'missing' },
      { ...ax, teamId: 'missing' },
    ]) {
      const result = await change([by], [ax, missing], 404)
      expect(result.error.code).toBe('OPERATION_NOT_FOUND')
      expect(await state()).toEqual(before)
    }
  },
)

check(
  'empty and duplicate membership instructions are rejected before writes',
  async ({ ax, by, state, change }) => {
    await change([ax])
    const before = await state()
    for (const [add, remove] of [
      [[], []],
      [[by, by], [ax]],
      [[by], [ax, ax]],
    ]) {
      expect((await change(add, remove, 400)).error.code).toBe('INVALID_OPERATION')
      expect(await state()).toEqual(before)
    }
  },
)

check(
  'a database failure after removing the old team rolls back the entire transfer',
  async ({ ax, ay, sql, state, change }) => {
    await change([ax])
    const before = await state()
    await sql`create function auth.interrupt_membership() returns trigger language plpgsql as $$ begin raise exception 'interrupted membership'; end; $$`
    await sql`create trigger interrupt_membership before insert on public.cms_team_members for each row execute function auth.interrupt_membership()`
    try {
      await change([ay], [ax], 500)
      expect(await state()).toEqual(before)
    } finally {
      await sql`drop trigger interrupt_membership on public.cms_team_members`
    }
    await change([ay], [ax])
    expect((await state()).members).toEqual([ay])
  },
)

check(
  'team and member pages keep matching totals across search and page boundaries',
  async ({ ax, ay, bx, x, a, b, request, change }) => {
    await change([bx, ay, ax])
    const pagination = (page = 1) => '?pagination=' + encodeURIComponent(JSON.stringify({ mode: 'page', page, limit: 1, total: true }))
    const members = 'access/teams/' + x + '/members'
    for (const [page, userId] of [
      [1, a],
      [2, b],
      [3, undefined],
    ]) {
      const result = await request(members + pagination(page))
      expect(result.pagination.total.items).toBe(2)
      expect(result.results.map((m) => m.userId)).toEqual(userId ? [userId] : [])
    }
    expect(await request(members + pagination() + '&q=BEN')).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ userId: b }] })
    const teams = 'access/users/' + a + '/teams'
    expect(await request(teams + pagination(2))).toMatchObject({ pagination: { total: { items: 2 } }, results: [{ name: 'Beta' }] })
    expect(await request(teams + pagination() + '&q=ALP')).toMatchObject({ pagination: { total: { items: 1 } }, results: [{ name: 'Alpha' }] })
  },
)

check(
  'a late serialization failure restores both team versions and permits a clean retry',
  async ({ ax, ay, sql, state, change }) => {
    await change([ax])
    const before = await state()
    await sql`create function public.abort_version_change() returns trigger language plpgsql as $$ begin raise exception 'concurrent update' using errcode = '40001'; end; $$`
    await sql`create trigger abort_version_change after update of authorization_version on public.cms_teams for each row execute function public.abort_version_change()`
    try {
      const result = await change([ay], [ax], 409)
      expect(result.error.code).toBe('CONCURRENCY_CONFLICT')
      expect(await state()).toEqual(before)
    } finally {
      await sql`drop trigger abort_version_change on public.cms_teams`
    }
    await change([ay], [ax])
    expect((await state()).members).toEqual([ay])
  },
)
