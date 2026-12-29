import type { createAppHost } from '../../packages/aonida/src/application/instance.js'

export async function fixtureOwner(host: Awaited<ReturnType<typeof createAppHost>>) {
  const credentials = { email: 'owner@example.test', password: crypto.randomUUID() }
  await host.authentication.provisionSuperAdmin({ name: 'Owner', ...credentials })
  const origin = 'http://127.0.0.1:4178'
  const response = await host.authentication.handle(new Request(origin + '/api/auth/sign-in/email', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(credentials),
  }), '127.0.0.1')
  if (!response.ok) throw new Error('Fixture sign-in failed.')
  const cookie = response.headers.getSetCookie().map(item => item.split(';', 1)[0]).join('; ')
  const request = new Request(origin, { headers: { cookie } })
  const auth = await host.app.auth.authenticate(request)
  if (auth.status !== 'ok') throw new Error('Fixture authentication failed.')
  return { actor: auth.actor, request }
}
