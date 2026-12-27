/** Vite's SPA fallback also serves unrelated URLs in middleware mode. */
export function developmentRoute(pathname: string, dashboard: string, proxies: readonly string[]): boolean {
  return pathname === '/' || [dashboard, ...proxies].some(base => pathname === base || pathname.startsWith(base + '/'))
}

export function dashboardRedirect(pathname: string, search: string, base = '/dashboard') {
  if (pathname === '/') return { location: `${base}${search}`, status: 302 } as const
  if (pathname.startsWith(base + '/') && pathname.endsWith('/') &&
      !pathname.startsWith(base + '/_assets/') && !pathname.startsWith(base + '/@')) {
    return { location: `${pathname.replace(/\/+$/, '')}${search}`, status: 308 } as const
  }
}
