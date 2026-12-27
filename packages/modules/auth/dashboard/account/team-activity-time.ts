export function activityAge(lastActive: string | undefined, now: number) {
  const ms = lastActive ? now - Date.parse(lastActive) : NaN
  if (!Number.isFinite(ms) || ms < -60_000 || ms >= 3_600_000) return undefined
  return Math.max(0, Math.floor(ms / 60_000))
}
