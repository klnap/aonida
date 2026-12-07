import '@klnap/dashboard/styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ComponentProps } from 'react'
import { Dashboard } from './dashboard.js'

export type DashboardConfig = Omit<ComponentProps<typeof Dashboard>, 'apiBaseUrl' | 'documentLanguage'>

export function mountDashboard(root: HTMLElement, config: DashboardConfig = {}): void {
  createRoot(root).render(<StrictMode><Dashboard {...config} documentLanguage /></StrictMode>)
}
