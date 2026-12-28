import { createHash } from 'node:crypto'

/** A trusted server adapter validates the code, issuer, audience and subject. It cannot grant roles. */
export interface SignInMethod {
  readonly id: string
  readonly owner: string
  readonly label: string
  readonly issuer: string
  readonly clientId: string
  readonly authorizationEndpoint: string
  readonly exchange: (input: { readonly code: string; readonly redirectURI: string; readonly codeVerifier: string }) =>
    Promise<{ readonly issuer: string; readonly subject: string } | undefined>
  /** Explicit mapping to a pre-existing native account. No email-based linking. */
  readonly linkedUserId: (subject: string) => Promise<string | undefined>
}

function endpoint(value: string) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search
}

export function signInMethods(input: readonly SignInMethod[] = []) {
  if (!Array.isArray(input)) throw new Error('Expected an array of interactive sign-in methods.')
  const methods = new Map<string, SignInMethod>()
  const owners = new Map([['password', 'auth'], ['email-otp', 'auth'], ['email', 'auth']])
  for (const method of input) {
    if (!method || typeof method.id !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(method.id) ||
        typeof method.owner !== 'string' || !/^[a-zA-Z][\w.-]{0,119}$/.test(method.owner))
      throw new Error('Invalid interactive sign-in method ID or owner.')
    const { id, owner, label, issuer, authorizationEndpoint, clientId } = method
    if (owners.has(id)) throw new Error(`Duplicate sign-in method "${id}" from ${owners.get(id)} and ${owner}.`)
    if (typeof label !== 'string' || !label.trim() || label.length > 80 || /[\p{Cc}<>]/u.test(label) ||
        typeof clientId !== 'string' || !clientId.trim() || !endpoint(issuer) || !endpoint(authorizationEndpoint) ||
        typeof method.exchange !== 'function' || typeof method.linkedUserId !== 'function')
      throw new Error(`Invalid sign-in method "${id}" from ${owner}. Configure the issuer, authorization endpoint, client, verification and account mapping.`)
    owners.set(id, owner)
    methods.set(id, Object.freeze({ id, owner, label, issuer, authorizationEndpoint, clientId,
      exchange: method.exchange.bind(method), linkedUserId: method.linkedUserId.bind(method) }))
  }
  return methods
}

export function authorizationURL(method: SignInMethod, redirectURI: string, state: string, verifier: string) {
  const url = new URL(method.authorizationEndpoint)
  url.search = new URLSearchParams({
    response_type: 'code', client_id: method.clientId, redirect_uri: redirectURI, state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()
  return url.href
}
