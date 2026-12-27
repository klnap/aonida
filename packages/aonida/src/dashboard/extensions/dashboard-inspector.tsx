import { cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactElement, ReactNode } from 'react'
import type { CompiledDashboardPlanEntry, DashboardPlanMetadata } from './plan.js'
import { dashboardPlanTargets, targetKind } from './plan-targets.js'

type ActiveTarget = {
  readonly key: string
  readonly target: string
  readonly entries: readonly CompiledDashboardPlanEntry[]
}

type InspectorState = {
  readonly selected: string | null
  report(value: ActiveTarget): () => void
}

const InspectorContext = createContext<InspectorState | null>(null)

export function DashboardInspectorTarget({
  target,
  entries,
  children,
}: {
  readonly target: string
  readonly entries: readonly CompiledDashboardPlanEntry[]
  readonly children: ReactNode
}) {
  const inspector = useContext(InspectorContext)
  const key = useId()
  const entryKey = entries.map((entry) => entry.identity).join('|')
  const report = inspector?.report
  useEffect(() => {
    if (!report) return
    return report({ key, target, entries })
  }, [report, key, target, entryKey])
  if (!isValidElement(children) || typeof children.type !== 'string')
    return <>{children}</>
  return cloneElement(children as ReactElement<Record<string, unknown>>, {
    'data-dashboard-inspector-target': target,
    ...(inspector?.selected === target && { style: {
      ...(children.props as { style?: object }).style, outline: '2px solid #f59e0b', outlineOffset: 3,
    } }),
  })
}

function conflicts(entries: readonly CompiledDashboardPlanEntry[]) {
  const result: { left: string; right: string; target: string }[] = []
  for (let left = 0; left < entries.length; left++) {
    for (let right = left + 1; right < entries.length; right++) {
      const a = entries[left]!
      const b = entries[right]!
      const singleton = (entry: CompiledDashboardPlanEntry) =>
        entry.operation === 'configure' || ['replace', 'remove', 'move'].includes(entry.operation)
      const sameGroup = (a.operation === 'configure') === (b.operation === 'configure')
      const scopes = (['models', 'views', 'fields'] as const).every((key) =>
        !a[key]?.length || !b[key]?.length || a[key]!.some((value) => b[key]!.includes(value)))
      if (a.target === b.target && singleton(a) && singleton(b) && sameGroup && scopes)
        result.push({ left: a.identity, right: b.identity, target: a.target })
    }
  }
  return result
}

export function DashboardInspector({
  plan,
  children,
}: {
  readonly plan: DashboardPlanMetadata
  readonly children: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [selected, select] = useState<string | null>(null)
  const [active, setActive] = useState<readonly ActiveTarget[]>([])
  const [copied, setCopied] = useState<string | null>(null)
  const report = useCallback((value: ActiveTarget) => {
    setActive((current) => [...current.filter((item) => item.key !== value.key), value])
    return () => setActive((current) => current.filter((item) => item.key !== value.key))
  }, [])
  const state = useMemo(() => ({ selected: open ? selected : null, report }), [open, selected, report])
  const targets = useMemo(() => [...new Set([...dashboardPlanTargets, ...plan.zones])].sort(), [plan])
  const operations = ['configure', 'wrap', 'replace', 'move', 'remove']
  if (!selected || targetKind(selected) === 'zone') operations.unshift('zone')
  const diagnostics = useMemo(() => conflicts(plan.entries), [plan])
  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [open])

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(value)
      window.setTimeout(() => setCopied((current) => current === value ? null : current), 1200)
    } catch { setCopied(null) }
  }

  return <InspectorContext.Provider value={state}>
    {children}
    <button type="button" aria-label={t('extensionInspector.open')} onClick={() => setOpen((value) => !value)}
      className="fixed bottom-3 right-3 z-[10000] rounded-md border border-ui-border-base bg-ui-bg-base px-3 py-2 text-ui-fg-base shadow-lg">
      {t('extensionInspector.label')}
    </button>
    {open && <aside role="dialog" aria-label={t('extensionInspector.title')} className="fixed inset-y-3 right-3 z-[10001] flex w-[min(28rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border border-ui-border-base bg-ui-bg-base text-ui-fg-base shadow-2xl">
      <header className="flex items-center justify-between border-b border-ui-border-base px-4 py-3">
        <h2 className="font-semibold">{t('extensionInspector.title')}</h2>
        <button type="button" onClick={() => setOpen(false)} aria-label={t('extensionInspector.close')}>{t('common.actions.close')}</button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        <section aria-labelledby={id + "-targets"}>
          <h3 id={id + "-targets"} className="mb-2 text-sm font-semibold">{t('extensionInspector.targets')}</h3>
          <ul className="space-y-1">
            {targets.map((target) => {
              const owners = [...new Set(plan.byTarget.get(target)?.map((entry) => entry.owner) ?? [])]
              const kind = targetKind(target)
              return <li key={target} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-ui-bg-subtle">
                <button type="button" className="min-w-0 flex-1 truncate text-left font-mono" onClick={() => select(selected === target ? null : target)}>
                  {target} <span className="font-sans text-ui-fg-subtle">({kind}{owners.length ? ` · ${owners.join(', ')}` : ' · Dashboard'})</span>
                </button>
                <button type="button" aria-label={t('extensionInspector.copyTarget', { target })} onClick={() => void copy(target)} className="shrink-0 text-xs">{copied === target ? t('extensionInspector.copied') : t('extensionInspector.copy')}</button>
              </li>
            })}
          </ul>
        </section>
        <section aria-labelledby={id + "-active"}>
          <h3 id={id + "-active"} className="mb-2 text-sm font-semibold">{t('extensionInspector.active')}</h3>
          {active.some(point => point.entries.length) ? <ul className="space-y-1 text-sm">
            {active.flatMap((point) => point.entries.map((entry) => <li key={`${point.key}:${entry.identity}`} className="font-mono">
              {entry.identity} <span className="font-sans text-ui-fg-subtle">{t('extensionInspector.at', { operation: entry.operation, target: point.target })}</span>
            </li>))}
          </ul> : <p className="text-sm text-ui-fg-subtle">{t('extensionInspector.noActive')}</p>}
        </section>
        <section aria-labelledby={id + "-operations"}>
          <h3 id={id + "-operations"} className="mb-2 text-sm font-semibold">{t('extensionInspector.operations')}</h3>
          <p className="mb-2 text-sm text-ui-fg-subtle">{operations.join(', ')}</p>
          {plan.entries.length ? <ul className="space-y-1 text-sm">
            {plan.entries.map((entry) => <li key={entry.identity} className="font-mono">{entry.identity} <span className="font-sans text-ui-fg-subtle">{entry.operation}: {entry.target}{entry.to ? ` → ${entry.to}` : ''}</span></li>)}
          </ul> : <p className="text-sm text-ui-fg-subtle">{t('extensionInspector.noOperations')}</p>}
        </section>
        <section aria-labelledby={id + "-conflicts"}>
          <h3 id={id + "-conflicts"} className="mb-2 text-sm font-semibold">{t('extensionInspector.conflicts')}</h3>
          {diagnostics.length ? <ul className="space-y-1 text-sm text-ui-fg-error">{diagnostics.map((item) => <li key={JSON.stringify(item)}>{t('extensionInspector.conflict', item)}</li>)}</ul> : <p className="text-sm text-ui-fg-subtle">{t('extensionInspector.noConflicts')}</p>}
        </section>
      </div>
    </aside>}
  </InspectorContext.Provider>
}
