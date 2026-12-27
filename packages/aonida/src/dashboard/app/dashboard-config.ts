import type { ComponentType, ReactNode } from 'react'
import type {
  DashboardExtension,
  DashboardInjectionContext,
  DashboardPlanEntry,
  DashboardPlanTarget,
} from '../extensions/dashboard-actions.js'
import type { DashboardConfig } from './mount.js'

export type DashboardPlanShorthand = {
  readonly name: string
  readonly zone?: DashboardPlanTarget
  readonly configure?: DashboardPlanTarget
  readonly replace?: DashboardPlanTarget
  readonly wrap?: DashboardPlanTarget
  readonly remove?: DashboardPlanTarget
  readonly move?: DashboardPlanTarget
  readonly to?: DashboardPlanTarget
  readonly component?: ComponentType<{ readonly context: DashboardInjectionContext; readonly children?: ReactNode }>
  readonly models?: readonly string[]
  readonly views?: readonly string[]
  readonly fields?: readonly string[]
  readonly order?: number
  readonly before?: string
  readonly after?: string
}

export type DashboardDeclaration = Omit<DashboardExtension, 'id' | 'plan'> & {
  readonly id?: string
  readonly plan?: DashboardExtension['plan']
  readonly extensions?: readonly (DashboardExtension | DashboardPlanShorthand)[]
}

export function normalizeDashboardPlanDeclarations(
  declarations: readonly DashboardPlanShorthand[],
): DashboardPlanEntry[] {
  return declarations.map((item) => {
    const operations = (['zone', 'configure', 'replace', 'wrap', 'remove', 'move'] as const)
      .filter((operation) => item[operation] !== undefined)
    if (operations.length !== 1) throw new Error(`Dashboard extension ${item.name} must declare exactly one operation`)
    const operation = operations[0]!
    const target = item[operation]!
    if (operation === 'move' && !item.to) throw new Error(`Dashboard move ${item.name} requires "to"`)
    if (operation !== 'move' && item.to) throw new Error(`Dashboard extension ${item.name} only accepts "to" with move`)
    return {
      id: item.name,
      operation,
      target,
      ...(item.to ? { to: item.to } : {}),
      ...(item.component ? { component: item.component } : {}),
      ...(item.models ? { models: item.models } : {}),
      ...(item.views ? { views: item.views } : {}),
      ...(item.fields ? { fields: item.fields } : {}),
      ...(item.order !== undefined ? { order: item.order } : {}),
      ...(item.before ? { before: item.before } : {}),
      ...(item.after ? { after: item.after } : {}),
    }
  })
}

export function Dashboard<const T extends DashboardConfig | DashboardDeclaration>(config: T): T {
  return config
}
