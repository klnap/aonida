import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

type Section = { id: string; destinations: readonly string[]; landing?: string | undefined }
type Preference = {
  section?: string | undefined
  occurrence?: string | undefined
  sidebarOpen?: boolean | undefined
  expanded: Readonly<Record<string, boolean>>
  last: Readonly<Record<string, string>>
}
const empty: Preference = { expanded: {}, last: {} }
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const boundedId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 640

function read(key: string | undefined, fallback = empty): Preference {
  if (!key) return empty
  try {
    const source = localStorage.getItem(key)
    if (!source || source.length > 160_000) return empty
    const saved: unknown = JSON.parse(source)
    if (!record(saved)) return empty
    return {
      section: boundedId(saved.section) ? saved.section : undefined,
      occurrence: boundedId(saved.occurrence) ? saved.occurrence : undefined,
      sidebarOpen: typeof saved.sidebarOpen === 'boolean' ? saved.sidebarOpen : undefined,
      expanded: Object.fromEntries((record(saved.expanded) ? Object.entries(saved.expanded) : []).slice(0, 256)
        .filter((entry): entry is [string, boolean] => boundedId(entry[0]) && typeof entry[1] === 'boolean')),
      last: Object.fromEntries((record(saved.last) ? Object.entries(saved.last) : []).slice(0, 24)
        .filter((entry): entry is [string, string] => boundedId(entry[0]) && boundedId(entry[1]))),
    }
  } catch { return fallback }
}

export function useDashboardNavigationState(scope: string | undefined, sections: readonly Section[], current: string | undefined) {
  const key = scope ? `${scope}:navigation:v1` : undefined
  const session = useMemo(() => ({ key, initial: read(key) }), [key])
  const [stored, setStored] = useState(() => ({ session, preferences: session.initial }))
  const latest = useRef({ ...stored, unsaved: false })
  const preferences = stored.session === session ? stored.preferences : session.initial
  const preferred = sections.find(section => section.id === preferences.section)
  const contains = (section: Section) => current !== undefined && section.destinations.includes(current)
  const active = preferred && contains(preferred) ? preferred : sections.find(contains) ?? preferred ?? sections[0]

  const update = useCallback((apply: (value: Preference) => Preference) => {
    // Merge independent navigation changes from other tabs before writing this action.
    const previous = latest.current.session === session ? latest.current : undefined
    const current = previous?.unsaved ? previous.preferences : read(session.key, previous?.preferences ?? session.initial)
    const next = apply(current)
    const state = { session, preferences: next }
    let unsaved = previous?.unsaved ?? false
    if (next !== current) unsaved = true
    if (session.key && unsaved) {
      try {
        localStorage.setItem(session.key, JSON.stringify(next))
        unsaved = false
      } catch { /* Continue from the unsaved state until storage recovers. */ }
    }
    latest.current = { ...state, unsaved }
    setStored(state)
  }, [session])

  const activeId = active?.id
  const inSection = Boolean(active && contains(active))
  useEffect(() => {
    if (!activeId || !inSection || !current) return
    update(initial => {
      if (initial.section === activeId && initial.last[activeId] === current) return initial
      return { ...initial, section: activeId, last: { ...initial.last, [activeId]: current } }
    })
  }, [activeId, current, inSection, update])

  return {
    activeId,
    expanded: preferences.expanded,
    occurrence: preferences.occurrence,
    sidebarOpen: preferences.sidebarOpen ?? true,
    setSidebarOpen(value: boolean) {
      update(previous => previous.sidebarOpen === value ? previous : { ...previous, sidebarOpen: value })
    },
    reveal(ids: readonly string[]) {
      update(previous => {
        const collapsed = ids.filter(id => previous.expanded[id] === false)
        if (!collapsed.length) return previous
        return { ...previous, expanded: { ...previous.expanded, ...Object.fromEntries(collapsed.map(id => [id, true])) } }
      })
    },
    setExpanded(id: string, value: boolean) {
      update(previous => ({
        ...previous,
        expanded: Object.fromEntries([[id, value], ...Object.entries(previous.expanded).filter(([key]) => key !== id)].slice(0, 256)),
      }))
    },
    select(section: string | undefined, occurrence?: string) {
      update(previous => ({ ...previous, section, occurrence }))
    },
    sectionDestination(section: Section) {
      const last = preferences.last[section.id]
      if (last && section.destinations.includes(last)) return last
      return section.landing ?? section.destinations[0]
    },
  }
}
