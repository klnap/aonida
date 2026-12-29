import { OperationError } from '../errors.js'
import type { DiagnosticCheck } from '../contracts/dashboard/diagnostics.js'

function resolveSecret(configured: string | undefined, required: boolean) {
  const value = configured ?? process.env.AONIDA_AUTH_SECRET
  if (value === undefined || value === '') return { code: required ? 'AUTH_SECRET_REQUIRED' : 'AUTH_SECRET_EPHEMERAL' } as const
  if (typeof value !== 'string' || value.length < 32 || !value.trim()) return { code: 'AUTH_SECRET_INVALID' } as const
  return { code: configured == null ? 'AUTH_SECRET_ENVIRONMENT' : 'AUTH_SECRET_EXPLICIT', value } as const
}

/** Preserve the configured bytes. Only an absent development secret permits an ephemeral session key. */
export function authenticationSecret(configured: string | undefined, required: boolean) {
  const result = resolveSecret(configured, required)
  if (result.code === 'AUTH_SECRET_REQUIRED')
    throw new OperationError('INVALID_CONFIG', 'Production authentication requires AONIDA_AUTH_SECRET (at least 32 random characters).')
  if (result.code === 'AUTH_SECRET_INVALID')
    throw new OperationError('INVALID_CONFIG', 'AONIDA_AUTH_SECRET must contain at least 32 characters.')
  return result.value
}

export function secretFailure(code: string): DiagnosticCheck | undefined {
  if (code !== 'AUTH_SECRET_REQUIRED' && code !== 'AUTH_SECRET_INVALID') return
  return {
    code, capability: 'authentication.secret', status: 'misconfigured', severity: 'error', phase: 'configuration',
    message: code === 'AUTH_SECRET_REQUIRED' ? 'The native authentication secret is missing.' : 'The native authentication secret is invalid.',
    remediation: 'Set authentication.secret or AONIDA_AUTH_SECRET. Follow the native authentication upgrade notes in docs/aonida/installation.md#upgrading-the-session-secret-setting.',
  }
}

export function authenticationSecretCheck(configured: string | undefined, required: boolean): DiagnosticCheck {
  const { code } = resolveSecret(configured, required)
  return secretFailure(code) ?? {
    code, capability: 'authentication.secret', status: 'healthy', severity: 'info', evidence: 'declared',
    message: code === 'AUTH_SECRET_EXPLICIT' ? 'Authentication uses explicit configuration.'
      : code === 'AUTH_SECRET_ENVIRONMENT' ? 'Authentication uses the environment fallback.'
      : 'Development uses an ephemeral authentication secret.',
  }
}
