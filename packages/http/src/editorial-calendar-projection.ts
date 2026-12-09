export interface CalendarProjectionRequest {
  readonly model: string
  readonly id: string
  readonly locale?: string
}

export interface CalendarProjectionBatch {
  readonly model: string
  readonly locale?: string
  readonly batches: readonly (readonly string[])[]
}

/** Deduplicate document reads and bound each query while preserving model and locale scopes. */
export function groupCalendarProjectionRequests(requests: Iterable<CalendarProjectionRequest>, batchSize = 100): readonly CalendarProjectionBatch[] {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError('Calendar projection batch size must be between 1 and 100.')
  const groups = new Map<string, { model: string; locale?: string; ids: Set<string> }>()
  for (const request of requests) {
    const key = `${request.model}\0${request.locale ?? ''}`
    const group = groups.get(key) ?? { model: request.model, ...(request.locale ? { locale: request.locale } : {}), ids: new Set<string>() }
    group.ids.add(request.id)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    const ids = [...group.ids]
    const batches = Array.from({ length: Math.ceil(ids.length / batchSize) }, (_, index) => ids.slice(index * batchSize, (index + 1) * batchSize))
    return { model: group.model, ...(group.locale ? { locale: group.locale } : {}), batches }
  })
}
