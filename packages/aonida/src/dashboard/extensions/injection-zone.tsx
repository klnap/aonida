import { ExtensionScopeContext, TargetRendererContext } from './scope.js'
import { slotRegistry } from './slots.js'
import { compileDashboardPlan, selectDashboardPlan } from './plan.js'
import type { DashboardPlanMetadata } from './plan.js'
import { Component, createContext, Suspense, useContext } from 'react'
import type { ReactNode } from 'react'
import { DashboardInspectorTarget } from './dashboard-inspector.js'

import { DashboardExtensionsContext } from './dashboard-actions.js'
import type {
  DashboardInjectionContext,
  DashboardInjectionContextFor,
  DashboardInjectionZoneName,
  DashboardWidget,
} from './dashboard-actions.js'

export type InjectionZoneProps<Zone extends DashboardInjectionZoneName> = {
  readonly name: Zone
} & (Zone extends keyof import('./dashboard-actions.js').DashboardInjectionZoneContexts
  ? { readonly context: DashboardInjectionContextFor<Zone> }
  : { readonly context?: DashboardInjectionContext })

export const DashboardPlanContext = createContext<DashboardPlanMetadata | null>(null)
const ActivePlanTargets = createContext<ReadonlySet<string>>(new Set())

export const SlotAccess = createContext<{
  readonly permissions?: readonly string[]
  readonly administrator?: boolean
}>({})

class ContributionBoundary extends Component<
  { readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError(error: unknown) {
    if (
      error instanceof Error &&
      (error.name === 'DashboardRequestError' ||
        error.name === 'DashboardAuthRequiredError' ||
        'status' in error)
    )
      throw error
    return { failed: true }
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}

function Contribution({
  widget,
  context,
}: {
  widget: DashboardWidget
  context: DashboardInjectionContext
}) {
  return widget.available?.(context) === false ? null : <widget.component context={context} />
}

const emptyContext = Object.freeze({})

export function InjectionZone<Zone extends DashboardInjectionZoneName>({
  name,
  context = emptyContext,
}: InjectionZoneProps<Zone>) {
  const extensions = useContext(DashboardExtensionsContext)
  const target = context as DashboardInjectionContext
  const matches = (values: readonly string[] | undefined, value: string | undefined) =>
    !values?.length || (value !== undefined && values.includes(value))
  const access = useContext(SlotAccess)
  const entries = slotRegistry(extensions)
    .get(name)
    ?.filter(
      (widget) =>
        matches(widget.models, target.model) &&
        matches(widget.views, target.view) &&
        matches(widget.fields, target.field) &&
        (!widget.permission ||
          access.administrator ||
          access.permissions?.includes(widget.permission)),
    )
  if (!entries?.length) return null
  return (
    <>
      {entries.map((widget) => {
        const key = JSON.stringify([widget.identity, target.model, target.documentId, target.field])
        const child = <Contribution widget={widget} context={target} />
        return (
          <Suspense key={key} fallback={null}>
            {widget.optional ? <ContributionBoundary>{child}</ContributionBoundary> : child}
          </Suspense>
        )
      })}
    </>
  )
}

export type ExtensionPointProps<Zone extends DashboardInjectionZoneName> =
  InjectionZoneProps<Zone> & {
    readonly children?: ReactNode
    readonly automatic?: boolean
    readonly renderTarget?: ((target: string, context: DashboardInjectionContext) => ReactNode) | undefined
  }

/** Renders a standard target with its compiled extension plan, or hosts an explicit Slot. */
export function ExtensionPoint<Zone extends DashboardInjectionZoneName>({
  name,
  context: explicitContext,
  children,
  automatic = true,
  renderTarget: explicitRenderer,
}: ExtensionPointProps<Zone>) {
  const extensions = useContext(DashboardExtensionsContext)
  const inherited = useContext(ExtensionScopeContext)
  const inheritedRenderer = useContext(TargetRendererContext)
  const context = (explicitContext ?? inherited) as DashboardInjectionContextFor<Zone>
  const renderTarget = explicitRenderer ?? inheritedRenderer
  const compiled = useContext(DashboardPlanContext) ?? compileDashboardPlan(extensions)
  const active = useContext(ActivePlanTargets)
  if (active.has(name)) return <>{children}</>
  if (!automatic) return <>{children}</>
  const selected = selectDashboardPlan(compiled, name, context)
  const sources = selected.filter((entry) => entry.operation !== 'move' || entry.target === name)
  if (sources.some(entry => entry.operation === 'remove' || entry.operation === 'move')) return null
  function contribute(entry: typeof selected[number], child?: ReactNode, target: string = name) {
    const Component = entry.component
    const node = Component ? <Component context={context}>{child}</Component> : child
    return <ActivePlanTargets.Provider key={entry.identity} value={new Set(active).add(name).add(target)}>
      <Suspense fallback={null}>
      {compiled.byTarget.has(entry.identity)
        ? <ExtensionPoint name={entry.identity} context={context} renderTarget={renderTarget}>{node}</ExtensionPoint>
        : node}
      </Suspense>
    </ActivePlanTargets.Provider>
  }
  const replacement = sources.find(entry => entry.operation === 'replace')
  function wrap(target: string, entries: typeof selected, child: ReactNode) {
    for (const entry of [...entries].reverse()) {
      if (entry.operation === 'configure' || entry.operation === 'wrap')
        child = contribute(entry, child, target)
    }
    return child
  }
  const content = wrap(name, sources, replacement ? contribute(replacement) : children)
  return (
    <>
      {import.meta.env?.DEV
        ? <DashboardInspectorTarget target={name} entries={selected} context={context}>{content}</DashboardInspectorTarget>
        : content}
      <ActivePlanTargets.Provider value={new Set(active).add(name)}>
        <InjectionZone name={name as DashboardInjectionZoneName} context={context as DashboardInjectionContext} />
      </ActivePlanTargets.Provider>
      {selected.map(entry => {
        if (entry.operation === 'zone') return contribute(entry)
        if (entry.operation !== 'move' || entry.to !== name) return null
        if (!entry.component && !renderTarget)
          throw new Error(`Dashboard move ${entry.identity} requires a renderer for ${entry.target}`)
        if (entry.component) return contribute(entry)
        const action = renderTarget?.(entry.target, context)
        if (action == null || action === false) return null
        const plan = selectDashboardPlan(compiled, entry.target, context)
        return contribute(entry, wrap(entry.target, plan, action), entry.target)
      })}
    </>
  )
}

/** Explicit plan slot for custom layout composition. */
export function Slot<Zone extends DashboardInjectionZoneName>(props: ExtensionPointProps<Zone>) {
  return <ExtensionPoint {...props} />
}
