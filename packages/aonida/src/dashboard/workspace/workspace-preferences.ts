import { renameFieldKeys } from './collection-field-renames.js'
import { useState } from 'react'
import type { EditorialFeedMode } from '@aonida/modules/browser'

export interface WorkspaceReference {
  readonly model: string
  readonly id?: string | undefined
  readonly locale?: string | undefined
}

interface Preferences {
  readonly favorites: readonly WorkspaceReference[]
  readonly recents: readonly WorkspaceReference[]
  readonly editorialTab?: EditorialTab | undefined
  readonly outlineOpen?: boolean | undefined
  readonly collectionColumns?: Readonly<Record<string, { readonly visibility: Readonly<Record<string, boolean>>; readonly order: readonly string[] }>>
}

export type EditorialTab = EditorialFeedMode | 'viewed'
export const editorialTabs = ['drafts', 'edited', 'viewed', 'published'] as const satisfies readonly EditorialTab[]

const empty: Preferences = { favorites: [], recents: [] }
export const workspacePreferenceLimit = 20

export function referenceKey(reference: WorkspaceReference): string {
  return JSON.stringify([reference.model, reference.id])
}

function decodeList(value: unknown): readonly WorkspaceReference[] {
  if (!Array.isArray(value)) return []
  const entries = new Map<string, WorkspaceReference>()
  for (const item of value.slice(0, workspacePreferenceLimit)) {
    if (!item || typeof item.model !== 'string' || item.model.length > 128 ||
      item.id !== undefined && (typeof item.id !== 'string' || item.id.length > 128) ||
      item.locale !== undefined && (typeof item.locale !== 'string' || item.locale.length > 128)) continue
    const reference = { model: item.model, id: item.id, locale: item.locale }
    entries.set(referenceKey(reference), reference)
  }
  return [...entries.values()]
}

function read(scope: string | undefined, fallback = empty): Preferences {
  if (!scope) return empty
  try {
    const value = JSON.parse(localStorage.getItem(scope) ?? 'null')
    if (!value) return empty
    const collectionColumns = decodeCollectionColumns(value.collectionColumns)
    return { favorites: decodeList(value.favorites), recents: decodeList(value.recents),
      editorialTab: editorialTabs.find(tab => tab === value.editorialTab),
      outlineOpen: typeof value.outlineOpen === 'boolean' ? value.outlineOpen : undefined,
      ...(collectionColumns === undefined ? {} : { collectionColumns }) }
  } catch {
    return fallback
  }
}

const validColumnId = (id: string) => id === 'native:tags' || /^[A-Za-z0-9_$-]{1,128}$/.test(id)

function decodeCollectionColumns(value: unknown): Preferences['collectionColumns'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const result: Record<string, { visibility: Record<string, boolean>; order: string[] }> = Object.create(null)
  for (const [model, preference] of Object.entries(value).slice(0, 100)) {
    if (!/^[a-z][a-z0-9_-]{0,127}$/.test(model) || !preference || typeof preference !== 'object' || Array.isArray(preference)) continue
    const raw = preference as { visibility?: unknown; order?: unknown }
    const visibility: Record<string, boolean> = Object.create(null)
    if (raw.visibility && typeof raw.visibility === 'object' && !Array.isArray(raw.visibility)) {
      for (const [id, visible] of Object.entries(raw.visibility).slice(0, 64)) {
        if (validColumnId(id) && typeof visible === 'boolean') visibility[id] = visible
      }
    }
    const order = Array.isArray(raw.order) ? [...new Set(raw.order.filter((id): id is string => typeof id === 'string' && validColumnId(id)))].slice(0, 64) : []
    result[model] = { visibility, order }
  }
  return result
}

export function workspacePreferenceScope(endpoint: string, identity: string | undefined): string | undefined {
  return identity ? `dashboard:workspace:${JSON.stringify([endpoint, identity])}` : undefined
}

export function visibleLanguages(available: readonly string[], selected?: readonly string[]) {
  const preferred = new Set(selected)
  const visible = available.filter(code => preferred.has(code))
  return visible.length ? visible : available
}

export interface TranslationGridPreference {
  readonly visible?: readonly string[] | undefined
  readonly order: readonly string[]
  readonly widths: Readonly<Record<string, number>>
  readonly heights: Readonly<Record<string, number>>
}

const emptyTranslationGrid: TranslationGridPreference = { order: [], widths: {}, heights: {} }
const localeColumn = /^[A-Za-z0-9-]{1,128}$/

function readTranslationGrid(key: string | undefined): TranslationGridPreference {
  if (!key) return emptyTranslationGrid
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { visible?: unknown; order?: unknown; widths?: unknown; heights?: unknown } | null
    const order = Array.isArray(saved?.order)
      ? [...new Set(saved.order.filter((id): id is string => typeof id === 'string' && localeColumn.test(id)))] : []
    const widths = saved?.widths && typeof saved.widths === 'object' && !Array.isArray(saved.widths)
      ? Object.fromEntries(Object.entries(saved.widths).filter(([id, width]) => localeColumn.test(id) && typeof width === 'number' && Number.isFinite(width) && width > 0))
      : {}
    const heights = saved?.heights && typeof saved.heights === 'object' && !Array.isArray(saved.heights)
      ? Object.fromEntries(Object.entries(saved.heights).filter(([id, height]) => id.length > 0 && id.length <= 512 && Number.isSafeInteger(height) && height > 0))
      : {}
    const visible = Array.isArray(saved?.visible)
      ? [...new Set(saved.visible.filter((id): id is string => typeof id === 'string' && localeColumn.test(id)))] : []
    return { order, widths, heights, ...(visible.length ? { visible } : {}) }
  } catch {
    return emptyTranslationGrid
  }
}

export function useTranslationGridPreference(scope: string | undefined, model: string) {
  const key = scope ? `${scope}:translation-grid:${encodeURIComponent(model)}` : undefined
  const [state, setState] = useState(() => ({ key, layout: readTranslationGrid(key) }))
  const layout = state.key === key ? state.layout : readTranslationGrid(key)

  const save = (next: TranslationGridPreference) => {
    setState({ key, layout: next })
    if (key) {
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* The active grid keeps its layout. */ }
    }
  }
  return [layout, save] as const
}

export function useWorkspacePreferences(scope: string | undefined) {
  const [state, setState] = useState(() => ({ scope, preferences: read(scope), unsaved: false }))
  const preferences = state.scope === scope ? state.preferences : read(scope)

  // The shell and editor mount independently and share one storage key.
  function latest() {
    return !scope || state.scope === scope && state.unsaved ? preferences : read(scope, preferences)
  }

  function persist(next: Preferences) {
    let unsaved = false
    if (scope) {
      try { localStorage.setItem(scope, JSON.stringify(next)) } catch { unsaved = true }
    }
    setState({ scope, preferences: next, unsaved })
  }

  function update(key: 'favorites' | 'recents', reference: WorkspaceReference, toggle: boolean) {
    if (!scope) return
    const previous = latest()
    const current = previous[key]
    const id = referenceKey(reference)
    if (!toggle && current[0] && referenceKey(current[0]) === id && current[0].locale === reference.locale) return
    const rest = current.filter(item => referenceKey(item) !== id)
    const list = toggle && current.length !== rest.length ? rest : [reference, ...rest].slice(0, workspacePreferenceLimit)
    persist({ ...previous, [key]: list })
  }

  return {
    ...preferences,
    collectionColumnPreference: (model: string, ids: readonly string[], defaults: Readonly<Record<string, boolean>>, renames: ReadonlyMap<string, string>) => {
      const saved = preferences.collectionColumns?.[model]
      const allowed = new Set(ids)
      const visibility = { ...defaults }
      for (const [id, visible] of Object.entries(renameFieldKeys(saved?.visibility ?? {}, renames))) if (allowed.has(id)) visibility[id] = visible
      const order = [...new Set([...(saved?.order ?? []).map(id => renames.get(id) ?? id).filter(id => allowed.has(id)), ...ids])]
      return { visibility, order }
    },
    setCollectionColumnPreference: (model: string, preference: { readonly visibility: Readonly<Record<string, boolean>>; readonly order: readonly string[] }) => {
      if (!scope) return
      const previous = latest()
      const collectionColumns = { ...(previous.collectionColumns ?? {}), [model]: preference }
      persist({ ...previous, collectionColumns })
    },
    setEditorialTab: (editorialTab: EditorialTab) => {
      const previous = latest()
      if (previous.editorialTab !== editorialTab) persist({ ...previous, editorialTab })
    },
    setOutlineOpen: (outlineOpen: boolean) => {
      const previous = latest()
      if (previous.outlineOpen !== outlineOpen) persist({ ...previous, outlineOpen })
    },
    toggleFavorite: (reference: WorkspaceReference) => update('favorites', reference, true),
    recordView: (reference: WorkspaceReference) => update('recents', reference, false),
  }
}
