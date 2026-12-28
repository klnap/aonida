import type { DashboardModel } from 'aonida/contracts/dashboard'

/** One explicit action per eligible destination. Legacy collections use implicit storage. */
export function clipboardDestinations(upload: DashboardModel['upload'], file: Pick<File, 'type' | 'size'>): readonly (string | undefined)[] {
  if (!upload || file.size > upload.maxSizeBytes || !file.type.startsWith('image/')) return []
  if (!upload.mimeTypes.some(pattern => pattern === file.type || pattern === 'image/*' || pattern === '*/*')) return []
  const { destinations, defaultDestination } = upload
  if (!destinations) return [undefined]
  if (!defaultDestination || !destinations.includes(defaultDestination)) return destinations
  return [defaultDestination, ...destinations.filter(name => name !== defaultDestination)]
}
