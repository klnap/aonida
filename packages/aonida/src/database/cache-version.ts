// Components follow the database's canonical model order, including global state.
// Compare decimal strings without losing precision in a JavaScript number.
export function cacheEpoch(version: string, components: number) {
  const match = /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):([1-9]\d*(?:,[1-9]\d*)*)$/.exec(version)
  return match && match[2]!.split(',').length === components ? match[1] : undefined
}

export function compareCacheVersions(candidate: string, existing: string) {
  const values = candidate.slice(37).split(',')
  if (!cacheEpoch(candidate, values.length) || cacheEpoch(existing, values.length) !== candidate.slice(0, 36))
    return 'incomparable'
  let higher = false
  let lower = false
  for (const [i, other] of existing.slice(37).split(',').entries()) {
    const value = values[i]!
    if (value === other) continue
    if (value.length === other.length ? value > other : value.length > other.length) higher = true
    else lower = true
  }
  if (higher && lower) return 'incomparable'
  return higher ? 'newer' : lower ? 'older' : 'equal'
}
