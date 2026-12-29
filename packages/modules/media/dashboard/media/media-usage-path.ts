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
  let offset = 0
  for (const match of path.matchAll(/([^.[\]{}]+)|\[([^\]]+)\]|\{([^}]+)\}/g)) {
    const separator = offset === 0 || match[2] !== undefined ? '' : '.'
    if (path.slice(offset, match.index) !== separator) return undefined
    offset = match.index + match[0].length
    if (match[2] !== undefined) {
      if (field?.type !== 'array' && field?.type !== 'blocks') return undefined
      identity.push(`@${match[2]}`)
      fields = field.type === 'blocks'
        ? (field.blocks?.flatMap(block => block.fields) ?? [])
        : (field.fields ?? [])
      field = undefined
    } else if (match[3] === undefined) {
      field = fields.find(candidate => candidate.name === match[1])
      if (!field) return undefined
      localized ||= field.localized === true
      identity.push(field.name)
      const suffix = path.slice(offset)
      if (field.type === 'richText') {
        const node = /^\{([^{}]+)\}(?:\.poster)?$/.exec(suffix)?.[1]
        if (suffix && suffix !== '.poster' && !node) return undefined
        return { field: [localized ? locale : null, ...identity, '#media:' + (node ?? '')], verifyMedia: true }
      }
      if (field.type === 'assetUsage') {
        if (suffix && suffix !== '.poster') return undefined
        return { field: [localized ? locale : null, ...identity], verifyMedia: true }
      }
      fields = field.type === 'group' ? field.fields ?? [] : []
    } else return undefined
  }
  return offset === path.length && field ? { field: [localized ? locale : null, ...identity], verifyMedia: false } : undefined
}
