import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react'
import { createElement, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { Wordmark } from './aonida-wordmark.js'

export type DashboardThemeMode = 'light' | 'dark' | 'system'

export type DashboardTheme = {
  /** Initial color mode and fallback when no saved preference exists. */
  mode?: DashboardThemeMode | undefined
  /** Opaque six-digit hex color used for interactive accents. Contrast is adjusted for the active surface. */
  accent?: string | undefined
  /** Stable application-specific key for saved mode preference. Defaults to the API URL or current origin. */
  storageKey?: string | undefined
}

export type DashboardBranding = {
  /** Application identity shown in the Dashboard. Defaults to aonida. */
  name?: string | undefined
  /** Application-provided logo. Defaults to the aonida. wordmark. */
  logo?: ReactNode | ComponentType | undefined
  /** Application-scoped theme and interactive color. */
  theme?: DashboardTheme | undefined
}

type ResolvedBranding = {
  name: string
  logo: ReactNode
  mode: DashboardThemeMode
  setMode(mode: DashboardThemeMode): void
  accent?: string | undefined
  portalContainer: HTMLElement | null
}
const defaultBranding = {
  name: 'aonida.',
  logo: <Wordmark data-slot="dashboard-wordmark" className="h-6 w-auto max-w-36" />,
}
const BrandingContext = createContext<ResolvedBranding>({
  ...defaultBranding,
  mode: 'system',
  setMode: () => undefined,
  portalContainer: null,
})

export function DashboardBrandingProvider({ branding, storageKey, migrateLegacyTheme = true, children }: {
  branding?: DashboardBranding | undefined
  storageKey?: string | undefined
  migrateLegacyTheme?: boolean | undefined
  children: ReactNode
}) {
  const name = branding?.name?.trim()
  const preferenceKey = `aonida-dashboard-theme:${storageKey ?? 'default'}`
  const [mode, setMode] = useState<DashboardThemeMode>(() => readTheme(preferenceKey, branding?.theme?.mode ?? 'system', migrateLegacyTheme))
  const [systemDark, setSystemDark] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches)
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)
  const useClientLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect
  useClientLayoutEffect(() => {
    const root = portalContainer?.parentElement
    if (!root?.dataset.themeInitialMode) return
    delete root.dataset.mode
    delete root.dataset.themeInitialMode
  }, [portalContainer])
  useEffect(() => {
    const preference = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemDark(preference.matches)
    preference.addEventListener('change', update)
    return () => preference.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    try { window.localStorage.setItem(preferenceKey, mode) } catch { /* Storage is optional. */ }
  }, [mode, preferenceKey])
  const colorScheme = mode === 'system' ? systemDark ? 'dark' : 'light' : mode
  const inputAccent = branding?.theme?.accent ? validAccent(branding.theme.accent) : undefined
  const accent = inputAccent ? adjustAccentForSurface(inputAccent, colorScheme) : undefined
  const value: ResolvedBranding = {
    name: name || defaultBranding.name,
    logo: typeof branding?.logo === 'function' ? createElement(branding.logo) : branding?.logo ?? (name ? <span className="truncate text-base">{name}</span> : defaultBranding.logo),
    mode,
    setMode(next) {
      setMode(next)
      try { window.localStorage.setItem(preferenceKey, next) } catch { /* The active Dashboard still uses the selected mode. */ }
    },
    ...(accent ? { accent } : {}),
    portalContainer,
  }
  const foreground = value.accent ? accentForeground(value.accent) : undefined
  const style = {
    ...(value.accent ? {
      '--bg-interactive': value.accent,
      '--border-interactive': value.accent,
      '--fg-interactive': value.accent,
      '--fg-interactive-hover': `color-mix(in srgb, ${value.accent} 84%, ${colorScheme === 'dark' ? 'white' : 'black'})`,
      '--fg-on-color': foreground,
      '--borders-focus': `0 0 0 1px var(--bg-base), 0 0 0 3px ${value.accent}`,
      '--borders-interactive-with-focus': `0 0 0 1px ${value.accent}, 0 0 0 4px color-mix(in srgb, ${value.accent} 38%, transparent)`,
      '--borders-interactive-with-shadow': `0 0 0 1px ${value.accent}`,
      '--borders-interactive-with-active': `0 0 0 1px ${value.accent}, 0 0 0 4px color-mix(in srgb, ${value.accent} 22%, transparent)`,
    } as CSSProperties : {}),
  }
  return <div ref={setPortalContainer} className="dashboard-theme-root min-h-screen bg-ui-bg-base text-ui-fg-base" data-mode={colorScheme} data-theme-preference={mode} style={style}>
    <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>
  </div>
}

function readTheme(key: string, fallback: DashboardThemeMode, migrateLegacyTheme: boolean): DashboardThemeMode {
  try {
    const value = window.localStorage.getItem(key)
    if (value === 'light' || value === 'dark' || value === 'system') return value
    if (migrateLegacyTheme) {
      const previous = window.localStorage.getItem('tbd-studio-theme')
      if (previous === 'light' || previous === 'dark' || previous === 'system') return previous
    }
  } catch { /* Storage is optional. */ }
  return fallback
}

function validAccent(value: string): string | undefined {
  const normalized = value.trim()
  return /^#[\da-f]{6}$/i.test(normalized) ? normalized : undefined
}

function accentForeground(value: string): string {
  const hex = value.slice(1)
  const channels = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
  const luminance = relativeLuminance(channels)
  return luminance > 0.179 ? '#18181b' : '#ffffff'
}

function adjustAccentForSurface(value: string, mode: 'light' | 'dark'): string {
  const channels = [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16))
  const surface = mode === 'dark' ? 0.0145 : 0.8879231179
  const foreground = relativeLuminance(channels.map(channel => channel / 255))
  if ((Math.max(foreground, surface) + 0.05) / (Math.min(foreground, surface) + 0.05) >= 5) return value

  const target = mode === 'dark' ? 255 : 0
  let low = 0
  let high = 1
  for (let attempt = 0; attempt < 20; attempt++) {
    const amount = (low + high) / 2
    const mixed = channels.map(channel => channel + (target - channel) * amount)
    const luminance = relativeLuminance(mixed.map(channel => channel / 255))
    const contrast = (Math.max(luminance, surface) + 0.05) / (Math.min(luminance, surface) + 0.05)
    if (contrast >= 5) high = amount
    else low = amount
  }
  return '#' + channels.map(channel => Math.round(channel + (target - channel) * high).toString(16).padStart(2, '0')).join('')
}

function relativeLuminance(channels: number[]): number {
  return channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0)
}

export function useDashboardBranding() {
  return useContext(BrandingContext)
}

export function useDashboardTheme() {
  const { mode, setMode, accent } = useContext(BrandingContext)
  return { mode, setMode, accent } as const
}

export function useDashboardPortalContainer() {
  return useContext(BrandingContext).portalContainer
}
