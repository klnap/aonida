import { cloneElement, createContext, isValidElement, lazy, Suspense, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactElement, ReactNode } from 'react'
import type { CompiledDashboardPlanEntry, DashboardPlanMetadata } from './plan.js'
import type { DashboardExtension, DashboardInjectionContext } from './dashboard-actions.js'

const Panel = import.meta.env?.DEV ? lazy(() => import('./inspector-panel.js')) : null

export type ActiveTarget = {
  key: string
  target: string
  entries: readonly CompiledDashboardPlanEntry[]
  host: boolean
  model?: string | undefined
  view?: string | undefined
  field?: string | undefined
  schemaField?: string | undefined
}

export type Selection = { target: string; key?: string } | null
const InspectorContext = createContext<{
  selected: Selection
  report: (value: ActiveTarget) => () => void
} | null>(null)

export function DashboardInspectorTarget({
  target, entries, context = {}, children,
}: {
  target: string
  entries: readonly CompiledDashboardPlanEntry[]
  context?: DashboardInjectionContext
  children: ReactNode
}) {
  const inspector = useContext(InspectorContext)
  const key = useId()
  const host = isValidElement(children) && typeof children.type === 'string'
  const { model, view, field, schemaField } = context
  const entryKey = entries.map((entry) => entry.identity).join('|')
  const report = inspector?.report
  useEffect(() => {
    return report?.({ key, target, entries, host, model, view, field, schemaField })
  }, [report, key, target, entryKey, host, model, view, field, schemaField])
  if (!host) return <>{children}</>
  const selected = inspector?.selected
  return cloneElement(children as ReactElement<Record<string, unknown>>, {
    'data-dashboard-inspector-target': target,
    ...(inspector && { 'data-inspector-key': key }),
    ...(selected?.target === target && (!selected.key || selected.key === key) && { style: {
      ...(children.props as { style?: object }).style, outline: '2px solid #f59e0b', outlineOffset: 3,
    } }),
  })
}

export type InspectorSources = {
  extensions?: readonly DashboardExtension[]
  enabled?: readonly DashboardExtension[]
  runtime?: ReactNode
}

export function DashboardInspector({ plan, children, ...sources }: InspectorSources & {
  plan: DashboardPlanMetadata
  children: ReactNode
}) {
  const { t } = useTranslation('dashboard')
  const launcher = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [selected, select] = useState<Selection>(null)
  const [active, setActive] = useState<readonly ActiveTarget[]>([])
  const report = useCallback((value: ActiveTarget) => {
    setActive((current) => [...current, value])
    return () => setActive((current) => current.filter((item) => item.key !== value.key))
  }, [plan])
  const state = useMemo(() => ({ selected, report }), [selected, report])
  const close = useCallback(() => {
    select(null)
    setOpen(false)
    launcher.current?.focus()
  }, [])
  return <InspectorContext.Provider value={open ? state : null}>
    {children}
    <button ref={launcher} type="button" aria-expanded={open} aria-label={t('extensionInspector.open')}
      onClick={() => open ? close() : setOpen(true)}
      className="fixed bottom-3 right-3 z-[10000] rounded-md border border-ui-border-base bg-ui-bg-base px-3 py-2 text-ui-fg-base shadow-lg">
      {t('extensionInspector.label')}
    </button>
    {open && Panel && <Suspense fallback={null}>
      <Panel {...sources} plan={plan} active={active} selected={selected} select={select} close={close} />
    </Suspense>}
  </InspectorContext.Provider>
}
