import type { ComponentType } from 'react'
import type { JsonValue } from '@klnap/cms-backend/browser'
import type { DashboardField } from '@klnap/cms-backend/dashboard-contract'

export interface CustomFieldEditorProps {
  readonly field: DashboardField
  readonly model: string
  readonly locale?: string | undefined
  readonly disabled: boolean
  readonly value: JsonValue | undefined
  readonly inputProps: {
    readonly id: string
    readonly 'aria-invalid': boolean | undefined
    readonly 'aria-required': boolean | undefined
    readonly 'aria-describedby': string | undefined
  }
  readonly inputRef: (element: HTMLElement | null) => void
  readonly onChange: (value: JsonValue) => void
  readonly onBlur: () => void
}

export interface CustomFieldEditor {
  readonly type: string
  readonly component: ComponentType<CustomFieldEditorProps>
}
