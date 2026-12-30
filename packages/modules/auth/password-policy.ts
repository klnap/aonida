import { passwordBaseline } from './password-baseline.js'

// Configuration is also loaded by offline tooling. Never echo digests or secret values.
export function validateExclusions(digests: readonly string[] | undefined, replacement?: readonly string[]) {
  if (replacement !== undefined) {
    if (!Array.isArray(replacement)) throw new TypeError('Expected an array in authentication.passwordBlocklistSha256.')
    const supplied = new Set(replacement)
    if (replacement.some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) ||
      passwordBaseline.some(value => !supplied.has(value)))
      throw new TypeError('authentication.passwordBlocklistSha256 must contain the complete baseline and only lowercase SHA-256 digests.')
  }
  if (digests === undefined) return
  if (!Array.isArray(digests)) throw new TypeError('authentication.blockedPasswordSha256 must be an array of lowercase SHA-256 digests.')
  for (const digest of digests) {
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new TypeError('Expected lowercase SHA-256 entries in authentication.blockedPasswordSha256.')
  }
}

export function legacyDeadline(until?: string) {
  if (until === undefined) return 0
  const cutoff = typeof until === 'string' ? Date.parse(until) : NaN
  // Date.parse can roll an invalid calendar day into the following month.
  if (!Number.isFinite(cutoff) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(until) ||
      new Date(cutoff).toISOString() !== (until.length === 20 ? until.slice(0, -1) + '.000Z' : until) || cutoff > Date.now() + 30 * 86_400_000) {
    throw new TypeError('Use a fixed UTC authentication.legacyPasswordUntil deadline within 30 days.')
  }
  return cutoff
}
