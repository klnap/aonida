import { collaboration } from './team-activity.js'
import { isNotFound } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ComponentProps } from 'react'
import { bindDashboardModules } from '../extensions/slots.js'
import type { DashboardSlots, SlotOverrides } from '../extensions/slots.js'
import type { DashboardExtension } from '../extensions/dashboard-actions.js'
import { DashboardApp } from './dashboard.js'

export type DashboardConfig = Omit<ComponentProps<typeof DashboardApp>, 'modelRules' | 'apiBaseUrl' | 'documentLanguage' | 'extensions' | 'overrides'> & {
  readonly extensions?: readonly DashboardExtension[] | SlotOverrides
  readonly slots?: DashboardSlots
  readonly modules?: readonly DashboardExtension[]
}

type OverlayWindow = Window & { __visulima_overlay__?: { sendError(error: Error): Promise<void> } }

export function mountDashboard(root: HTMLElement, config: DashboardConfig = {}, defaults: readonly DashboardExtension[] = [], registry: Readonly<Record<string, readonly string[]>> = {}, modelRules: import('./dashboard-config.js').BrowserRules = {}): void {
  const { extensions, slots, modules = [], ...props } = config
  const registered = [...defaults, collaboration, ...bindDashboardModules(modules, registry), ...(slots ? [{ id: 'app', slots }] : []), ...(Array.isArray(extensions) ? extensions : [])]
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
  }).render(<StrictMode><DashboardApp {...props} modelRules={modelRules} extensions={registered} overrides={overrides} documentLanguage /></StrictMode>)
}
