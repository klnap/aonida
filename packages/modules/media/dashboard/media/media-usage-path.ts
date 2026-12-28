import type { DashboardBootstrap } from 'aonida/contracts/dashboard'

/** Builds the editor's stable field identity from a persisted Media occurrence path. */
export function mediaOccurrenceFieldIdentity(
  model: DashboardBootstrap['models'][number],
  path: string,
  locale: string | null,
): readonly (string | null)[] | undefined {
  const identity: string[] = []
  let fields = model.fields
  let field: (typeof fields)[number] | undefined
  let localized = false
  for (const match of path.matchAll(/([^.[\]{}]+)|\[([^\]]+)\]|\{([^}]+)\}/g)) {
    if (match[2] !== undefined) {
      identity.push(`@${match[2]}`)
      fields =
        field?.type === 'blocks'
          ? (field.blocks?.flatMap((block) => block.fields) ?? [])
          : (field?.fields ?? [])
      field = undefined
    } else if (match[3] === undefined) {
      field = fields.find((candidate) => candidate.name === match[1])
      if (!field) return undefined
      localized ||= field.localized === true
      identity.push(field.name)
      fields = field.fields ?? []
    }
  }
  return identity.length ? [localized ? locale : null, ...identity] : undefined
}
