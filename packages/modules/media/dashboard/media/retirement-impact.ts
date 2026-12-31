import type { MediaUsagePage } from '@aonida/modules/browser'

export type MediaRetirementAssessment = {
  readonly status: 'blocked' | 'incomplete'
  readonly reason: 'active-use' | 'active-release' | 'index-unavailable' | 'historical-use' | 'no-visible-use'
  readonly message: 'media.retirementActiveUse' | 'media.retirementIndexUnavailable' |
    'media.retirementActiveRelease' | 'media.retirementHistoricalUse' | 'media.retirementNoVisibleUse'
}

/** Use actor-filtered counts to identify visible blockers without treating an empty page as proof of safety. */
export function assessMediaRetirement(usage: Pick<MediaUsagePage, 'ready' | 'working' | 'published' | 'historical' | 'pinned'>): MediaRetirementAssessment {
  if (!usage.ready) return { status: 'incomplete', reason: 'index-unavailable', message: 'media.retirementIndexUnavailable' }
  if (usage.working > 0 || usage.published > 0)
    return { status: 'blocked', reason: 'active-use', message: 'media.retirementActiveUse' }
  if ((usage.pinned ?? 0) > 0)
    return { status: 'blocked', reason: 'active-release', message: 'media.retirementActiveRelease' }
  if (usage.historical > 0)
    return { status: 'incomplete', reason: 'historical-use', message: 'media.retirementHistoricalUse' }
  return { status: 'incomplete', reason: 'no-visible-use', message: 'media.retirementNoVisibleUse' }
}
