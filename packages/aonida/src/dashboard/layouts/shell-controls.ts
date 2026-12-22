import { createContext, useContext } from 'react'
import type { CommandEntry } from '../extensions/dashboard-actions.js'
import type { DashboardI18nResources } from '../i18n/types.js'

export type ThemePreference = 'light' | 'dark' | 'system'

export interface ShellControls {
  readonly developerUI: boolean
  readonly openQueries?: (() => void) | undefined
  readonly openLayout?: ((opener: HTMLButtonElement | null) => void) | undefined
  readonly shortcuts: CommandEntry
  readonly launch?: ((open: () => void) => void) | undefined
  readonly theme: ThemePreference
  onThemeChange(theme: ThemePreference): void
}

export const ShellControlsContext = createContext<ShellControls | null>(null)
export const InterfaceLanguages = createContext<DashboardI18nResources['languages']>({ en: {} })

export function useShellControls() {
  const value = useContext(ShellControlsContext)
  const languages = useContext(InterfaceLanguages)
  if (!value) throw new Error('useShellControls requires an active Dashboard shell.')
  return { ...value, languages }
}
