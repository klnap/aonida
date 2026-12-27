import { ConfigurationError } from 'aonida/errors'
import type { AuthenticationEmailConfig } from './email.js'
import { legacyDeadline, validateExclusions } from './password-policy.js'

export interface AuthenticationOptions {
  readonly identityProviders?: Readonly<Record<string, import('./authentication.js').IdentityProvider>>
  readonly baseURL?: string
  readonly trustedOrigins?: readonly string[]
  readonly secret?: string
  /** Authentication-owned branding, translations, locale resolution, and template overrides. */
  readonly email?: AuthenticationEmailConfig
  /** Defaults to enabled when a delivering email adapter is configured. */
  readonly passwordRecovery?: boolean
  /** Offline common and breached password set, lowercase SHA-256 of exact UTF-8 input. */
  readonly blockedPasswordSha256?: readonly string[]
  /** Enable padded Pwned Passwords range checks on new passwords. */
  readonly checkBreachedPasswords?: boolean
  /** Fixed ISO UTC upgrade deadline for legacy credentials, at most 30 days ahead. */
  readonly legacyPasswordUntil?: string
  /** Optional email-code sign-in; disabled by default. */
  readonly emailOtp?: boolean
  /** Require a password and mailbox confirmation together. Disables email-only recovery. */
  readonly requireEmailCode?: boolean
  /** Consume a fresh enrollment-equivalent identity approval before operator recovery. Required in combined mode. */
  readonly authorizePasswordRecovery?: (account: { readonly userId: string; readonly email: string }) => Promise<boolean>
  readonly trustedProxyHeader?: string
}

const keys = {
  baseURL: true, trustedOrigins: true, secret: true, email: true,
  passwordRecovery: true, blockedPasswordSha256: true, checkBreachedPasswords: true, legacyPasswordUntil: true,
  identityProviders: true, emailOtp: true, requireEmailCode: true, authorizePasswordRecovery: true, trustedProxyHeader: true,
} satisfies Record<keyof AuthenticationOptions, true>

function validate(options?: AuthenticationOptions) {
  for (const key of ['passwordRecovery', 'checkBreachedPasswords', 'emailOtp', 'requireEmailCode'] as const) {
    if (options?.[key] !== undefined && typeof options[key] !== 'boolean')
      throw new ConfigurationError(`authentication.${key} must be a boolean.`)
  }
  try {
    validateExclusions(options?.blockedPasswordSha256)
    legacyDeadline(options?.legacyPasswordUntil)
  } catch (error) {
    if (error instanceof TypeError) throw new ConfigurationError(error.message)
    throw error
  }
  const header = options?.trustedProxyHeader
  if (header !== undefined && (typeof header !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header))) {
    throw new ConfigurationError('authentication.trustedProxyHeader must be an HTTP header name.')
  }
}

function validateLogin(options: AuthenticationOptions | undefined, delivers: boolean, remote: boolean) {
  if (options?.requireEmailCode && (!delivers || typeof options.authorizePasswordRecovery !== 'function' ||
    options.emailOtp || options.passwordRecovery || remote)) {
    throw new ConfigurationError('Combined login requires email delivery and operator proofing without alternative authentication paths.')
  }
}

function requireProductionLogin(options?: AuthenticationOptions) {
  if (options?.requireEmailCode !== true) {
    throw new ConfigurationError('Production login requires authentication.requireEmailCode: true, a delivering email provider and authentication.authorizePasswordRecovery.')
  }
}

export const policy = Object.freeze({ keys: Object.freeze(keys), validate, validateLogin, requireProductionLogin })
