import { isDeepStrictEqual } from 'node:util'
import { createAdminAPI } from '../../../packages/aonida/src/api/admin-api.js'

export function readPolicy(serialized, expected) {
  const policy = JSON.parse(serialized)
  for (const key of ['installation', 'snapshot', 'sessions', 'integration']) {
    if (!expected[key] || !isDeepStrictEqual(policy?.[key], expected[key]))
      throw new Error(`Invalid recovery evidence for ${key}.`)
  }
  if (!isDeepStrictEqual(policy, expected)) throw new Error('Unexpected recovery evidence.')
  return policy
}

export async function inspectAccess(host, origin, credential, resource) {
  const api = createAdminAPI(host.services, {
    authentication: host.authentication,
    execute: host.app.api.execute,
    runRequest: host.runRequest,
    production: false,
    allowLocalMutations: false,
  })
  const url = new URL('/api/admin/management/v1/' + resource, origin)
  const response = await api.request(new Request(url, {
    headers: { host: url.host, 'x-api-key': credential.secret },
  }))
  if (!response.ok) return { status: response.status }
  const { results } = await response.json()
  return { status: response.status, results }
}

export async function replaceIntegration(auth, owner, decision, replacement) {
  const inventory = await auth.listCredentials()
  if (replacement) {
    const active = inventory.filter(item => item.status === 'active')
    const retired = inventory.find(item => item.id === decision.retiredId)
    if (inventory.length !== 2 || retired?.status !== 'revoked' || active.length !== 1 || active[0].id !== replacement.id)
      throw new Error('Integration policy was not preserved after reopening.')
    return replacement
  }
  if (inventory.length !== 1 || inventory[0].id !== decision.retiredId || inventory[0].status !== 'active')
    throw new Error('Unexpected integration inventory at the recovery point.')
  if (!await auth.revokeCredential(decision.retiredId)) throw new Error('Credential retirement failed.')
  return auth.createCredential(owner, decision.grant)
}
