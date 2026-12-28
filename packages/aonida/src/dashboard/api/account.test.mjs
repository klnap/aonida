import { expect, test } from 'vite-plus/test'
import { DashboardClient } from './client.js'

function transport() {
  const calls = []
  const client = new DashboardClient('/studio/api/admin/', async (url, init) => {
    calls.push({
      url,
      method: init.method,
      code: new Headers(init.headers).get('x-aonida-login-code'),
      body: JSON.parse(init.body),
    })
    return Response.json({ ok: true })
  })
  return { client, calls }
}
const email = 'member@example.test'
test('sign-in keeps the verification header local to one request and preserves a pending signed connection', async () => {
  const { client, calls } = transport()
  const query = 'client_id=demo&state=abc%2Bdef'
  await client.signIn(email, 'sample', query, '012345')
  await client.signIn(email, 'next')
  await client.signOut()
  expect(calls).toEqual([
    {
      url: '/studio/api/auth/sign-in/email',
      method: 'POST',
      code: '012345',
      body: { email, password: 'sample', oauth_query: query },
    },
    {
      url: '/studio/api/auth/sign-in/email',
      method: 'POST',
      code: null,
      body: { email, password: 'next' },
    },
    { url: '/studio/api/auth/sign-out', method: 'POST', code: null, body: {} },
  ])
})
test('combined verification and passwordless sign-in request different code purposes and preserve leading zeros', async () => {
  const { client, calls } = transport()
  await client.sendSignInCode(email, true)
  await client.sendSignInCode(email)
  await client.signInWithCode(email, '000321')
  expect(calls.map((c) => c.body)).toEqual([
    { email, type: 'email-verification' },
    { email, type: 'sign-in' },
    { email, otp: '000321' },
  ])
  expect(calls[2].url).toBe('/studio/api/auth/sign-in/email-otp')
})

test('interactive sign-in preserves the Dashboard API prefix and sends only supplied factor fields', async () => {
  const { client, calls } = transport()
  await client.signInInteractive('workforce')
  await client.signInInteractive('workforce', email, '001234')
  expect(calls.map(call => [call.url, call.body])).toEqual([
    ['/studio/api/auth/sign-in/interactive', { method: 'workforce' }],
    ['/studio/api/auth/sign-in/interactive', { method: 'workforce', email, otp: '001234' }],
  ])
})
test('password recovery and invitation acceptance stay on their respective endpoints and a password change revokes other sessions', async () => {
  const { client, calls } = transport()
  const invitation = {
    firstName: 'Desk',
    lastName: 'Member',
    token: 'invitation',
    password: 'sample',
  }
  await client.acceptInvitation(invitation)
  await client.requestPasswordReset(email)
  await client.resetPassword('recovery', 'new')
  await client.changePassword('new', 'replacement')
  expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
    ['POST', '/studio/api/invitations/accept', invitation],
    ['POST', '/studio/api/auth/request-password-reset', { email }],
    ['POST', '/studio/api/auth/reset-password', { token: 'recovery', newPassword: 'new' }],
    [
      'POST',
      '/studio/api/auth/change-password',
      { currentPassword: 'new', newPassword: 'replacement', revokeOtherSessions: true },
    ],
  ])
})
test('account recovery surfaces refusals and sanitizes transport failures without retrying a submission', async () => {
  for (const submit of [
    (c) => c.acceptInvitation({ token: 'expired' }),
    (c) => c.requestPasswordReset(email),
  ]) {
    let calls = 0
    const client = new DashboardClient('/api/admin', async () => {
      calls++
      if (calls === 1)
        return Response.json({ code: 'EXPIRED', message: 'Expired' }, { status: 400 })
      if (calls === 2) return new Response('private proxy text', { status: 502 })
      throw new Error('private connection details')
    })
    await expect(submit(client)).rejects.toMatchObject({
      status: 400,
      code: 'EXPIRED',
      message: 'Expired',
    })
    await expect(submit(client)).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_ERROR',
      message: 'HTTP 502',
    })
    await expect(submit(client)).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
      message: expect.not.stringContaining('private'),
    })
    expect(calls).toBe(3)
  }
})
