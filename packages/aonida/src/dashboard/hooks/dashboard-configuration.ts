import { createContext } from 'react'
import type { ComponentType } from 'react'
import type { DashboardNavigation, DashboardPage } from '../navigation/dashboard-navigation.js'
import type { RuleContext } from '../../contracts/dashboard/field-rules.js'
import type { Compute } from '../../contracts/dashboard/field-rules.js'

export interface BrowserRule {
  readonly compute?: Compute
  readonly hidden?: (context: RuleContext) => boolean
  readonly readOnly?: (context: RuleContext) => boolean
  readonly validate?: (schema: import('zod').ZodType, context: RuleContext) => import('zod').ZodType
}

export type BrowserRules = Readonly<Record<string, Readonly<Record<string, BrowserRule>>>>
export const DashboardConfigurationContext = createContext<{
  shell?: ComponentType | undefined
  home?: ComponentType | undefined
  navigation?: DashboardNavigation | undefined
  pages: readonly DashboardPage[]
  modelRules?: BrowserRules | undefined
}>({ pages: [] })
