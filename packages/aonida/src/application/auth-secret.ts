import { OperationError } from '../errors.js'

/** Preserve the configured bytes. Only an absent development secret permits an ephemeral session key. */
export function authenticationSecret(configured: string | undefined, required: boolean) {
  const value = configured ?? process.env.AONIDA_AUTH_SECRET
  if (value === undefined || value === '') {
    if (!required) return undefined
    throw new OperationError('INVALID_CONFIG', 'Production authentication requires AONIDA_AUTH_SECRET (at least 32 random characters).')
  }
  if (typeof value !== 'string' || value.length < 32 || !value.trim()) {
    throw new OperationError('INVALID_CONFIG', 'AONIDA_AUTH_SECRET must contain at least 32 characters.')
  }
  return value
}
