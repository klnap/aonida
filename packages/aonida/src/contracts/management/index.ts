export * from './management-contracts.js'
export * from './management-operations.js'

import type { ModelLocalePolicy } from '../../database/types.js'
import type { AppConfiguration, ConfigurationPlan, ConfigurationApplyResult } from '../../../../modules/localization/configuration.js'
import type { TranslationSuggestion } from '../../../../modules/localization/translation.js'

export interface ManagementConfigurationApplyResponse {
  readonly contractVersion: 1
  readonly result: ConfigurationApplyResult
}

export interface ManagementConfigurationPlanResponse {
  readonly contractVersion: 1
  readonly plan: ConfigurationPlan
}

export interface ManagementConfigurationResponse {
  readonly contractVersion: 1
  readonly configuration: AppConfiguration
}

export interface ManagementModelLocalePolicyResponse {
  readonly contractVersion: 1
  readonly policy: ModelLocalePolicy
  readonly effectiveLocales: readonly string[]
}

export interface ManagementTranslationResponse {
  readonly contractVersion: 1
  readonly suggestion: TranslationSuggestion
}
