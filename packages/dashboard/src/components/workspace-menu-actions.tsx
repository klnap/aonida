import { Icon } from './ui/icon.js'
import { DropdownMenu } from "./ui/dropdown-menu.js"
import { Shortcut } from './shortcut.js'
import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { CommandEntry } from '../core/extensions/dashboard-actions.js'
import { isActionAvailable } from '../core/extensions/dashboard-actions.js'
import type { DashboardActionContext, RegisteredPageAction } from '../core/extensions/dashboard-actions.js'

export interface PageAction extends Omit<RegisteredPageAction, 'run' | 'shortcut'> {
  readonly enabled: boolean
  run(): void | Promise<void>
}

export const WorkspaceMenuActions = createContext<{
  readonly actions: readonly CommandEntry[]
  readonly scope: string
  readonly paletteOpen: boolean
  readonly context: DashboardActionContext
  register(scope: string, actions: readonly RegisteredPageAction[]): () => void
} | undefined>(undefined)

/** Registers the active page's existing workflows and binds those same actions to its menu. */
export function usePageActions(actions: readonly PageAction[], exposeInPalette = true): readonly CommandEntry[] {
  const workspace = useContext(WorkspaceMenuActions)
  const { t } = useTranslation('dashboard')
  const latest = useRef(actions)
  const scope = workspace?.scope
  const context = workspace?.context
  const register = workspace?.register
  useLayoutEffect(() => { latest.current = actions }, [actions])
  const active = exposeInPalette ? actions.filter(action => action.enabled && (!context || isActionAvailable(action, context))) : []
  // Register metadata only when the exposed set changes. Execution reads the latest committed handlers.
  const signature = JSON.stringify(active.map(action => [action.id, action.label, action.destructive]))
  useLayoutEffect(() => {
    if (!register || !scope || !active.length) return
    return register(scope, active.map(action => ({
      ...action,
      available: current => {
        const candidate = latest.current.find(item => item.id === action.id)
        return Boolean(candidate?.enabled && isActionAvailable(candidate, current))
      },
      run: current => {
        const candidate = latest.current.find(item => item.id === action.id)
        if (candidate?.enabled && isActionAvailable(candidate, current)) return candidate.run()
      },
    })))
  }, [register, scope, signature])
  return actions.map(action => ({
    id: action.id, icon: action.icon, label: t(action.label),
    disabled: !action.enabled || Boolean(context && !isActionAvailable(action, context)),
    commandBarShortcut: action.commandBarShortcut, destructive: action.destructive,
    run: () => {
      const current = latest.current.find(item => item.id === action.id)
      if (current?.enabled && (!context || isActionAvailable(current, context))) void current.run()
    },
  }))
}

/** Adds registered actions to an existing native overflow menu. */
export function WorkspaceMenuItems({ actions, disabled }: { actions: readonly CommandEntry[]; disabled?: boolean }) {
  return actions.map(action => <DropdownMenu.Item key={action.id} variant={action.destructive ? "destructive" : "default"} disabled={disabled || action.disabled || false} onSelect={action.run}>
    {action.icon && <Icon icon={action.icon} />}
    <span className="min-w-0 flex-1 truncate">{action.label}</span>
    {action.shortcut && <Shortcut shortcut={action.shortcut} />}
  </DropdownMenu.Item>)
}
