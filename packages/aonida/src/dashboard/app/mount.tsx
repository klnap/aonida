import { collaboration } from './team-activity.js'
import { isNotFound } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ComponentProps } from 'react'
import { bindDashboardModules } from '../extensions/slots.js'
import type { DashboardSlots, SlotOverrides } from '../extensions/slots.js'
import type { DashboardExtension } from '../extensions/dashboard-actions.js'
import { normalizeDashboardPlanDeclarations } from './dashboard-config.js'
import type { DashboardPlanShorthand } from './dashboard-config.js'
import { DashboardApp } from './dashboard.js'

export type DashboardConfig = Omit<ComponentProps<typeof DashboardApp>, 'apiBaseUrl' | 'documentLanguage' | 'extensions' | 'overrides'> & {
  readonly extensions?: readonly (DashboardExtension | DashboardPlanShorthand)[] | SlotOverrides
  readonly slots?: DashboardSlots
  readonly modules?: readonly DashboardExtension[]
}

type OverlayWindow = Window & { __visulima_overlay__?: { sendError(error: Error): Promise<void> } }

export function mountDashboard(root: HTMLElement, config: DashboardConfig = {}, defaults: readonly DashboardExtension[] = [], registry: Readonly<Record<string, readonly string[]>> = {}): void {
  const { extensions, slots, modules = [], ...props } = config
  const declared = Array.isArray(extensions) ? extensions : []
  const legacy = declared.filter((item): item is DashboardExtension => 'id' in item && !('name' in item))
  const shorthand = declared.filter((item): item is DashboardPlanShorthand => 'name' in item)
  const shorthandPlan = normalizeDashboardPlanDeclarations(shorthand)
  const applicationExtension = slots || shorthandPlan.length ? [{ id: 'app', ...(slots ? { slots } : {}), ...(shorthandPlan.length ? { plan: shorthandPlan } : {}) }] : []
  const registered = [...defaults, collaboration, ...bindDashboardModules(modules, registry), ...applicationExtension, ...legacy]
  const overrides = extensions && !Array.isArray(extensions) ? extensions as SlotOverrides : {}
  createRoot(root, {
    onCaughtError(error) {
      // The framework installs the overlay only in development.
      const overlay = (window as OverlayWindow).__visulima_overlay__
      if (overlay && !isNotFound(error)) {
        const diagnostic = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown runtime error')
        void overlay.sendError(diagnostic)
      } else if (!isNotFound(error)) console.error(error)
    },
  }).render(<StrictMode><DashboardApp {...props} extensions={registered} overrides={overrides} documentLanguage /></StrictMode>)
}
