import { slotRegistry } from './slots.js'
import { Component, createContext, Suspense, useContext } from 'react'
import type { ReactNode } from 'react'
import { DashboardExtensionsContext } from './dashboard-actions.js'
import type { DashboardInjectionContext, DashboardInjectionContextFor, DashboardInjectionZoneName, DashboardWidget } from './dashboard-actions.js'

export type InjectionZoneProps<Zone extends DashboardInjectionZoneName> = { readonly name: Zone } &
  (Zone extends keyof import('./dashboard-actions.js').DashboardInjectionZoneContexts
    ? { readonly context: DashboardInjectionContextFor<Zone> }
    : { readonly context?: DashboardInjectionContext })

export const SlotAccess = createContext<{ readonly permissions?: readonly string[]; readonly administrator?: boolean }>({})

class ContributionBoundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError(error: unknown) {
    if (error instanceof Error && (error.name === 'DashboardRequestError' || error.name === 'DashboardAuthRequiredError' || 'status' in error)) throw error
    return { failed: true }
  }

  override render() { return this.state.failed ? null : this.props.children }
}

function Contribution({ widget, context }: { widget: DashboardWidget; context: DashboardInjectionContext }) {
  return widget.available?.(context) === false ? null : <widget.component context={context} />
}

const emptyContext = Object.freeze({})

export function InjectionZone<Zone extends DashboardInjectionZoneName>({ name, context = emptyContext }: InjectionZoneProps<Zone>) {
  const extensions = useContext(DashboardExtensionsContext)
  const target = context as DashboardInjectionContext
  const matches = (values: readonly string[] | undefined, value: string | undefined) =>
    !values?.length || (value !== undefined && values.includes(value))
  const access = useContext(SlotAccess)
  const entries = slotRegistry(extensions).get(name)?.filter(widget =>
    matches(widget.models, target.model) && matches(widget.views, target.view) && matches(widget.fields, target.field) &&
    (!widget.permission || access.administrator || access.permissions?.includes(widget.permission)))
  if (!entries?.length) return null
  return <>{entries.map(widget => {
    const key = JSON.stringify([widget.identity, target.model, target.documentId, target.field])
    const child = <Contribution widget={widget} context={target} />
    return <Suspense key={key} fallback={null}>
      {widget.optional ? <ContributionBoundary>{child}</ContributionBoundary> : child}
    </Suspense>
  })}</>
}
