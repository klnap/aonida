type Location = { pathname: string; search: Record<string, unknown>; hash?: string }

export function queryPlaygroundOnly(current: Location, next: Location): boolean {
  if (current.pathname !== next.pathname || current.hash !== next.hash || current.search.queryPlayground === next.search.queryPlayground) return false
  const filter = (location: Location) => Object.entries(location.search)
    .filter(([name, value]) => name !== 'queryPlayground' && !(name === 'stage' && value === 'draft')).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify(filter(current)) === JSON.stringify(filter(next))
}
