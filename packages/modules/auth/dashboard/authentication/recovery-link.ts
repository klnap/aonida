export function recoveryToken(location: Pick<Location, 'pathname' | 'hash' | 'search'>) {
  if (!location.pathname.endsWith('/reset-password')) return null
  // Outstanding pre-upgrade links expire after one hour. Never emit a query link.
  return new URLSearchParams(location.hash.slice(1)).get('token') ?? new URLSearchParams(location.search).get('token')
}
