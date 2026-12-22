import { Client } from 'pg'
import { expect, test, vi } from 'vite-plus/test'
import { fakeStorage } from '../src/testing/fakes.js'
import { scenario } from './testing/management.mjs'

test('private avatars use versioned replacement, re-encoding and authenticated access', async () => {
  const storage = fakeStorage('private')
  await scenario(async ({ dashboard, request, anonymous, login, deliveries, password }) => {
    const client = await dashboard()
    const before = await client.getBootstrap()
    expect(before.avatars).toBe(true)
    expect(before.teamActivity[0]).toMatchObject({ id: before.workspaceIdentity, lastActive: expect.any(String) })
    const image = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' })
    await expect(client.changeAvatar(undefined, new Blob(['invalid']))).rejects.toMatchObject({ status: 400 })
    const id = await client.changeAvatar(undefined, image)
    const path = '/api/admin/account/avatar/' + id
    expect((await client.getBootstrap()).teamActivity[0].avatar).toBe(id)
    expect((await anonymous(path, 'GET', undefined, 'raw')).status).toBe(401)
    const response = await request(path, 'GET', undefined, 'raw')
    expect(response.status).toBe(200)
    const email = 'colleague@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Colleague', permissions: ['documents:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' }, 201)
    const colleague = await login(email)
    expect((await colleague(path, 'GET', undefined, 'raw')).status).toBe(404)
    const peer = await (await login(email, true)).getBootstrap()
    expect(peer.teamActivity.map(item => item.id)).toEqual([peer.workspaceIdentity])
    expect((await client.getBootstrap()).teamActivity.map(item => item.id)).toContain(peer.workspaceIdentity)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(Buffer.from(await response.arrayBuffer()).readUInt32BE(16)).toBe(64)
    await expect(client.changeAvatar(undefined, image)).rejects.toMatchObject({ status: 409 })
    const second = await client.changeAvatar(id, image)
    expect((await request(path, 'GET', undefined, 'raw')).status).toBe(404)
    expect(await client.changeAvatar(second)).toBeNull()
    expect((await client.getBootstrap()).teamActivity[0].avatar).toBeUndefined()
    expect(storage.calls.all.filter(call => call.method === 'delete')).toHaveLength(3)
  }, [], undefined, undefined, { storage: { private: { ...storage.adapter, durable: true } } })
}, 30000)

test('on-demand activity respects the viewer and live sessions across devices', () =>
  scenario(async ({ dashboard, request, anonymous, login, deliveries, password, sql }) => {
    const path = '/api/admin/account/team-activity'
    const viewer = (await (await dashboard()).getBootstrap()).workspaceIdentity
    const email = 'colleague@example.test'
    const { role } = await request('access/roles', 'POST', { name: 'Reporter', permissions: ['documents:read'] }, 201)
    await request('access/invitations', 'POST', { email, roleIds: [role.id], expiresInDays: 1 }, 201)
    await anonymous('/api/invitations/accept', 'POST', { token: deliveries[0].token, password, firstName: 'Editorial', lastName: 'Staff' }, 201)
    const colleague = await login(email, true)
    const peer = (await colleague.getBootstrap()).workspaceIdentity
    const user = peer.slice(5)
    expect((await anonymous(path, 'GET', undefined, 'raw')).status).toBe(401)
    const read = async () => {
      const result = await request(path, 'GET', undefined, 'raw')
      expect(result.headers.get('cache-control')).toContain('no-store')
      const data = await result.json()
      expect(data.viewer).toBe(viewer)
      return data.people.find(person => person.id === peer)
    }
    expect((await colleague.getTeamActivity(peer)).people.map(person => person.id)).toEqual([peer])
    expect(Object.keys(await read()).sort()).toEqual(['id', 'lastActive', 'name'])
    await login(email)
    await sql`UPDATE public.session SET "expiresAt"=clock_timestamp()-interval '1 minute'
      WHERE id=(SELECT id FROM public.session WHERE "userId"=${user} ORDER BY "updatedAt" DESC LIMIT 1)`
    expect((await read()).lastActive).toBeTruthy()
    await sql`UPDATE public.session SET "expiresAt"=clock_timestamp()-interval '1 minute' WHERE "userId"=${user}`
    expect((await read()).lastActive).toBeUndefined()
    await sql`DELETE FROM public.session WHERE "userId"=${user}`
    expect((await read()).lastActive).toBeUndefined()
  }), 30000)

test('activity projection is one bounded team statement with no renewal on passive reads', () =>
  scenario(async ({ dashboard }) => {
    const client = await dashboard()
    const { workspaceIdentity } = await client.getBootstrap()
    const spy = vi.spyOn(Client.prototype, 'query')
    try {
      await client.getTeamActivity(workspaceIdentity)
      const statements = spy.mock.calls.map(([arg]) => typeof arg === 'string' ? arg : arg.text)
      expect(statements.filter(text => text.includes('AS activity'))).toHaveLength(1)
      expect(statements.some(text => /UPDATE public.session/i.test(text))).toBe(false)
      expect(statements.length).toBeLessThan(20)
    } finally { spy.mockRestore() }
  }), 30000)
