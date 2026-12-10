import { diffContent, equalContent } from '@aonida/runtime/browser'
import type { ContentChange, JsonValue, LocalizationWorkspace } from '@aonida/runtime/browser'
import type { DashboardField, DashboardModel } from '@aonida/runtime/dashboard-contract'

type Data = Readonly<Record<string, unknown>>

export interface RevisionScope {
  readonly key: string
  readonly locale?: string
  readonly shared?: boolean
}

export function revisionScopes(workspace?: LocalizationWorkspace, locale?: string, all = true): RevisionScope[] {
  return workspace ? [
    { key: 'shared', shared: true },
    ...workspace.locales.flatMap((item, index) => all || item.locale === locale ? [{ key: `translations.l${index}`, locale: item.locale }] : []),
  ] : [{ key: '' }]
}

export function workspaceValues(layout: LocalizationWorkspace, source?: LocalizationWorkspace): Data {
  return {
    shared: source?.shared ?? {},
    translations: Object.fromEntries(layout.locales.map((item, index) =>
      [`l${index}`, source?.locales.find(variant => variant.locale === item.locale)?.values ?? {}])),
  }
}

export function revisionValue(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((current, segment) => {
    if (Array.isArray(current)) {
      if (!segment.startsWith('@')) return undefined
      return current.find(item => item && typeof item === 'object' && item.id === segment.slice(1))
    }
    return current && typeof current === 'object' && Object.hasOwn(current, segment) ? (current as Data)[segment] : undefined
  }, value)
}

export interface RevisionChange {
  readonly field: DashboardField
  readonly path: readonly string[]
  readonly scope: RevisionScope
  readonly name: string
  readonly key: string
  readonly before: unknown
  readonly after: unknown
  readonly details: readonly ContentChange[]
  readonly redacted?: boolean
}

export function revisionChanges(model: DashboardModel, before: Data, after: Data, scopes: readonly RevisionScope[], includeUntracked = false, includeUnchanged = false): RevisionChange[] {
  return scopes.flatMap(scope => {
    const prefix = scope.key ? scope.key.split('.') : []
    const left = (revisionValue(before, prefix) ?? {}) as Record<string, JsonValue>
    const right = (revisionValue(after, prefix) ?? {}) as Record<string, JsonValue>
    const details = diffContent(model, left, right, { stage: 'draft', ...(scope.shared ? { shared: true } : {}), ...(scope.locale ? { locale: scope.locale } : {}) }).changes
    const visit = (fields: readonly DashboardField[], parent: readonly string[], tracked = true): RevisionChange[] => fields.flatMap(field => {
      const path = [...parent, field.name]
      const visible = tracked && field.trackChanges !== false
      if (field.type === 'group') return visit(field.fields ?? [], path, visible)
      if (!visible && !includeUntracked || scope.shared && field.localized || scope.locale && !field.localized) return []
      const old = revisionValue(left, path)
      const next = revisionValue(right, path)
      const matches = details.filter(change => path.every((name, i) => {
        const segment = change.path[i]
        return segment?.type === 'field' && segment.name === name
      }))
      const unchanged = equalContent(old, next)
      if (!matches.length && (!includeUntracked || unchanged) && (!includeUnchanged || unchanged && old === undefined)) return []
      if (unchanged && !includeUnchanged && !includeUntracked) return []
      return [{
        field, path, scope, name: [...prefix, ...path].join('.'),
        key: JSON.stringify([scope.locale ?? null, ...path]), before: old, after: next, details: matches, ...(!visible ? { redacted: true } : {}),
      }]
    })
    return visit(model.fields, [])
  })
}

export function changedWords(before: string, after: string) {
  const tokenize = (value: string) => value.match(/\s+|[^\s]+/g) ?? []
  const left = tokenize(before), right = tokenize(after)
  const width = right.length + 1
  if ((left.length + 1) * width > 250_000) return undefined
  const suffix = new Uint32Array((left.length + 1) * width)
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      suffix[i * width + j] = left[i] === right[j] ? 1 + suffix[(i + 1) * width + j + 1]!
        : Math.max(suffix[(i + 1) * width + j]!, suffix[i * width + j + 1]!)
    }
  }
  const tokens: { value: string; kind: 'same' | 'added' | 'removed' }[] = []
  let i = 0, j = 0
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) { tokens.push({ value: left[i++]!, kind: 'same' }); j++ }
    else if (i < left.length && (j >= right.length || suffix[(i + 1) * width + j]! >= suffix[i * width + j + 1]!)) tokens.push({ value: left[i++]!, kind: 'removed' })
    else tokens.push({ value: right[j++]!, kind: 'added' })
  }
  return tokens.reduce<typeof tokens>((result, token) => {
    const previous = result.at(-1)
    if (previous?.kind === token.kind) previous.value += token.value
    else result.push(token)
    return result
  }, [])
}
