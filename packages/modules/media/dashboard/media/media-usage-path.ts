import type { DashboardBootstrap } from 'aonida/contracts/dashboard'

/** Resolve the stable editor destination, including a gallery poster’s containing item. */
export function mediaOccurrenceDestination(
  model: DashboardBootstrap['models'][number],
  path: string,
  locale: string | null,
) {
  const identity: string[] = []
  let fields = model.fields
  let field: (typeof fields)[number] | undefined
  let localized = false
  let galleryDepth: number | undefined
  for (const match of path.matchAll(/([^.[\]{}]+)|\[([^\]]+)\]|\{([^}]+)\}/g)) {
    if (match[2] !== undefined) {
      const gallery = field?.type === 'array' && field.fields?.length === 1 &&
        field.fields[0]?.name === 'asset' && field.fields[0]?.type === 'assetUsage'
      identity.push(`@${match[2]}`)
      galleryDepth = gallery ? identity.length : undefined
      fields = field?.type === 'blocks'
        ? (field.blocks?.flatMap(block => block.fields) ?? [])
        : (field?.fields ?? [])
      field = undefined
    } else if (match[3] === undefined) {
      field = fields.find(candidate => candidate.name === match[1])
      if (!field) return undefined
      localized ||= field.localized === true
      identity.push(field.name)
      if (field.type === 'richText') {
        const suffix = path.slice(match.index + match[0].length)
        const node = /^\{([^{}]+)\}(?:\.poster)?$/.exec(suffix)?.[1]
        return { field: [localized ? locale : null, ...identity, '#media:' + (node ?? '')], gallery: false, richText: true }
      }
      fields = field.fields ?? []
      if (galleryDepth !== undefined && identity.length === galleryDepth + 1 &&
          field.name === 'asset' && field.type === 'assetUsage') {
        return { field: [localized ? locale : null, ...identity], gallery: true }
      }
    }
  }
  return identity.length ? { field: [localized ? locale : null, ...identity], gallery: false } : undefined
}
