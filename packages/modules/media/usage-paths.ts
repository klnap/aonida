import type { CompiledField } from 'aonida/models/schema'

/** Returns schema-path prefixes whose references are hidden from editorial readers. */
export function hiddenMediaUsagePaths(fields: readonly CompiledField[], parent = ''): string[] {
  const hidden: string[] = []
  for (const field of fields) {
    const path = parent ? `${parent}.${field.name}` : field.name
    if (field.trackChanges === false) {
      hidden.push(path)
      continue
    }
    const repeated = field.type === 'array' || field.type === 'blocks' ? `${path}[*]` : path
    if (field.fields?.length) hidden.push(...hiddenMediaUsagePaths(field.fields, repeated))
    for (const block of field.blocks ?? [])
      hidden.push(...hiddenMediaUsagePaths(block.fields, repeated))
  }
  return hidden
}
