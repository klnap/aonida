import { useEffect, useMemo, useState } from 'react'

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

function read(key: string | undefined): Preference {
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
  } catch { return empty }
}

export function useDashboardNavigationState(scope: string | undefined, sections: readonly Section[], current: string | undefined) {
  const key = scope ? `${scope}:navigation:v1` : undefined
  const restored = useMemo(() => read(key), [key])
  const [stored, setStored] = useState(() => ({ key, preferences: restored }))
  const preferences = stored.key === key ? stored.preferences : restored
  const preferred = sections.find(section => section.id === preferences.section)
  const contains = (section: Section) => current !== undefined && section.destinations.includes(current)
  const active = preferred && contains(preferred) ? preferred : sections.find(contains) ?? preferred ?? sections[0]

  function update(apply: (value: Preference) => Preference) {
    setStored(previous => {
      const current = previous.key === key ? previous.preferences : restored
      const next = apply(current)
      return next === current ? previous : { key, preferences: next }
    })
  }
  useEffect(() => {
    if (!key || stored.key !== key || stored.preferences === restored) return
    try { localStorage.setItem(key, JSON.stringify(stored.preferences)) } catch { /* Keep in-memory navigation state. */ }
  }, [key, restored, stored])

  const activeId = active?.id
  const inSection = Boolean(active && contains(active))
  useEffect(() => {
    if (!activeId || !inSection || !current) return
    setStored(previous => {
      const initial = previous.key === key ? previous.preferences : restored
      if (initial.section === activeId && initial.last[activeId] === current) return previous
      return { key, preferences: { ...initial, section: activeId, last: { ...initial.last, [activeId]: current } } }
    })
  }, [activeId, current, inSection, key, restored])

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
