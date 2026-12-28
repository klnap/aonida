import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { DashboardInjectionContext, DashboardPlanTarget } from './dashboard-actions.js'

export type TargetRenderer = (target: DashboardPlanTarget, context: DashboardInjectionContext) => ReactNode
export const ExtensionScopeContext = createContext<DashboardInjectionContext>({})
export const TargetRendererContext = createContext<TargetRenderer | undefined>(undefined)

/** Keep model and field selection local to the current view, including explicit Slots. */
export function ExtensionScope({ children, ...scope }: DashboardInjectionContext & { children: ReactNode }) {
  const parent = useContext(ExtensionScopeContext)
  const { model, documentId, field, schemaField, locale, view, stage, revision, canWrite, query, selection } = scope
  const context = useMemo(() => ({ ...parent, ...scope }),
    [parent, model, documentId, field, schemaField, locale, view, stage, revision, canWrite, query, selection])
  return <ExtensionScopeContext.Provider value={context}>{children}</ExtensionScopeContext.Provider>
}
