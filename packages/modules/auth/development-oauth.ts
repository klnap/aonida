import { createRequire } from 'node:module'

// Keep synchronous App creation and resolve the optional peers only after
// validating the development-only configuration.
export function developmentOAuth(): Pick<typeof import('better-auth'), 'betterAuth'>
  & Pick<typeof import('better-auth/api'), 'APIError' | 'createAuthMiddleware'>
  & Pick<typeof import('better-auth/plugins'), 'jwt'>
  & Pick<typeof import('better-auth/crypto'), 'makeSignature'>
  & Pick<typeof import('@better-auth/mcp'), 'mcp' | 'requireMcpAuth'>
  & Pick<typeof import('@better-auth/oauth-provider'), 'verifyOAuthQueryParams'> {
  const load = createRequire(import.meta.url)
  try {
    const { betterAuth } = load('better-auth') as typeof import('better-auth')
    const { APIError, createAuthMiddleware } = load('better-auth/api') as typeof import('better-auth/api')
    const { jwt } = load('better-auth/plugins') as typeof import('better-auth/plugins')
    const { makeSignature } = load('better-auth/crypto') as typeof import('better-auth/crypto')
    const { mcp, requireMcpAuth } = load('@better-auth/mcp') as typeof import('@better-auth/mcp')
    const { verifyOAuthQueryParams } = load('@better-auth/oauth-provider') as typeof import('@better-auth/oauth-provider')
    return { betterAuth, APIError, createAuthMiddleware, jwt, makeSignature, mcp, requireMcpAuth, verifyOAuthQueryParams }
  } catch (cause) {
    throw new Error('Development Remote MCP requires better-auth, @better-auth/mcp and @better-auth/oauth-provider at 1.7.29.', { cause })
  }
}
