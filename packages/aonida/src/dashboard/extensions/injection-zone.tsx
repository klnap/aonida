import { Component, useContext } from 'react'
import type { ReactNode } from 'react'
import { DashboardExtensionsContext } from './dashboard-actions.js'
import type { DashboardInjectionContext, DashboardInjectionContextFor, DashboardInjectionZoneName, DashboardWidget } from './dashboard-actions.js'

export type InjectionZoneProps<Zone extends DashboardInjectionZoneName> = { readonly name: Zone } &
  (Zone extends keyof import('./dashboard-actions.js').DashboardInjectionZoneContexts
    ? { readonly context: DashboardInjectionContextFor<Zone> }
    : { readonly context?: DashboardInjectionContext })

class ContributionBoundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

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
  const entries = extensions.flatMap(extension => (extension.widgets ?? [])
    .filter(widget => widget.zone === name && matches(widget.models, target.model) &&
      matches(widget.views, target.view) && matches(widget.fields, target.field))
    .map(widget => ({ owner: extension.id, widget })))
    .sort((left, right) => (left.widget.order ?? 0) - (right.widget.order ?? 0) ||
      left.owner.localeCompare(right.owner) || left.widget.id.localeCompare(right.widget.id))

  if (!entries.length) return null
  return <>{entries.map(({ owner, widget }) =>
    <ContributionBoundary key={JSON.stringify([owner, widget.id, target.model, target.documentId, target.field])}>
      <Contribution widget={widget} context={target} />
    </ContributionBoundary>)}</>
}
