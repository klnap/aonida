import { createContext, useContext } from 'react'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { Wordmark } from './aonida-wordmark.js'

export type DashboardBranding = {
  /** Application identity shown in the Dashboard. Defaults to aonida. */
  name?: string | undefined
  /** Application-provided logo. Defaults to the aonida. wordmark. */
  logo?: ReactNode | ComponentType | undefined
}

type ResolvedBranding = { name: string; logo: ReactNode }
const defaultBranding: ResolvedBranding = {
  name: 'aonida.',
  logo: <Wordmark data-slot="dashboard-wordmark" className="h-6 w-auto max-w-36" />,
}
const BrandingContext = createContext<ResolvedBranding>(defaultBranding)

export function DashboardBrandingProvider({ branding, children }: { branding?: DashboardBranding | undefined; children: ReactNode }) {
  const name = branding?.name?.trim()
  const value: ResolvedBranding = {
    name: name || defaultBranding.name,
    logo: typeof branding?.logo === 'function' ? createElement(branding.logo) : branding?.logo ?? (name ? <span className="truncate text-base">{name}</span> : defaultBranding.logo),
  }
  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>
}

export function useDashboardBranding() {
  return useContext(BrandingContext)
}
