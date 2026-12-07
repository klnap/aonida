import '@klnap/dashboard/styles.css'
import { isNotFound } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ComponentProps } from 'react'
import { Dashboard } from './dashboard.js'

export type DashboardConfig = Omit<ComponentProps<typeof Dashboard>, 'apiBaseUrl' | 'documentLanguage'>

type OverlayWindow = Window & { __visulima_overlay__?: { sendError(error: Error): Promise<void> } }

export function mountDashboard(root: HTMLElement, config: DashboardConfig = {}): void {
  createRoot(root, {
    onCaughtError(error) {
      // The framework installs the overlay only in development.
      const overlay = (window as OverlayWindow).__visulima_overlay__
      if (overlay && !isNotFound(error)) {
        const diagnostic = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown runtime error')
        void overlay.sendError(diagnostic)
      } else if (!isNotFound(error)) console.error(error)
    },
  }).render(<StrictMode><Dashboard {...config} documentLanguage /></StrictMode>)
}
