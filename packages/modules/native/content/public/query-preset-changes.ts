import type { PresetLibrary } from './query-presets.js'

export class PresetError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 422, readonly code: string) { super(code) }
}
const invalid = (): never => { throw new PresetError(400, 'INVALID_PRESET') }
const conflict = (): never => { throw new PresetError(409, 'PRESET_CONFLICT') }
const bytes = (value: string) => new TextEncoder().encode(value).length
const validText = (value: unknown, limit: number): string =>
  typeof value === 'string' && !value.includes('\0') && bytes(value) <= limit ? value : invalid()
function name(value: unknown): string {
  const text = validText(value, 400).trim()
  return text && text.length <= 100 ? text : invalid()
}

export function changePresetLibrary(library: PresetLibrary, input: unknown): PresetLibrary {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return invalid()
  const data = input as Record<string, unknown>
  const { action, id, version } = data
  const next = structuredClone(library)
  const now = new Date().toISOString()
  const checkVersion = (record: { version: number } | undefined) => {
    if (!record) throw new PresetError(404, 'PRESET_MISSING')
    if (!Number.isSafeInteger(version) || record.version !== version) conflict()
  }
  const group = () => data.groupId === null ? null : next.groups.find(item => item.id === data.groupId)?.id ?? invalid()
  if (action === 'createGroup') {
    if (next.groups.length >= 30) throw new PresetError(422, 'PRESET_LIMIT')
    next.groups.push({ id: crypto.randomUUID(), name: name(data.name), version: 1 })
  } else if (action === 'renameGroup' || action === 'deleteGroup') {
    const item = next.groups.find(value => value.id === id)
    checkVersion(item)
    if (action === 'renameGroup') { item!.name = name(data.name); item!.version++ }
    else {
      next.groups = next.groups.filter(value => value.id !== id)
      for (const preset of next.presets) if (preset.groupId === id) { preset.groupId = null; preset.updatedAt = now; preset.version++ }
    }
  } else if (action === 'createPreset' || action === 'duplicatePreset') {
    if (next.presets.length >= 100) throw new PresetError(422, 'PRESET_LIMIT')
    const original = action === 'duplicatePreset' ? next.presets.find(item => item.id === id) : undefined
    if (action === 'duplicatePreset') checkVersion(original)
    next.presets.push({ id: crypto.randomUUID(), name: name(data.name), source: original?.source ?? validText(data.source, 65536),
      variables: original?.variables ?? validText(data.variables, 16384), groupId: original ? original.groupId : group(), isFavorite: false, version: 1,
      createdAt: now, updatedAt: now })
  } else {
    const item = next.presets.find(value => value.id === id)
    checkVersion(item)
    switch (action) {
      case 'updatePreset': item!.source = validText(data.source, 65536); item!.variables = validText(data.variables, 16384); break
      case 'renamePreset': item!.name = name(data.name); break
      case 'movePreset': item!.groupId = group(); break
      case 'favoritePreset': if (typeof data.isFavorite !== 'boolean') return invalid(); item!.isFavorite = data.isFavorite; break
      case 'deletePreset': next.presets = next.presets.filter(value => value.id !== id); return next
      default: return invalid()
    }
    item!.version++
    item!.updatedAt = now
  }
  // Leave room for PostgreSQL's JSONB whitespace when enforcing its backstop.
  if (bytes(JSON.stringify(next)) > 1_500_000) throw new PresetError(422, 'PRESET_LIMIT')
  return next
}
