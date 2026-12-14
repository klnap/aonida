export function dashboardRedirect(pathname: string, search: string) {
  if (pathname === '/') return { location: `/dashboard${search}`, status: 302 } as const
  if (pathname.startsWith('/dashboard/') && pathname.endsWith('/') &&
      !pathname.startsWith('/dashboard/_assets/') && !pathname.startsWith('/dashboard/@')) {
    return { location: `${pathname.replace(/\/+$/, '')}${search}`, status: 308 } as const
  }
}
