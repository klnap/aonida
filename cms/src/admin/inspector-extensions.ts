import { createContext } from 'react'

/** Safe identity and editor-state metadata exposed to trusted inspector extensions. */
export interface InspectorContext {
  readonly modelId: string
  readonly documentId: string
  readonly collectionLabel: string
  readonly locale?: string
  readonly perspective: 'all-content' | 'published'
  readonly version?: number
}

/** An extension contributes display metadata only; arbitrary React nodes and content values are not accepted. */
export interface InspectorItem {
  readonly id: string
  /** Translation key relative to `modules.<extension id>`. */
  readonly labelKey: string
  readonly value: string | number | boolean
  /** Marks a technical identifier that may be copied by the editor. */
  readonly copyable?: boolean
}

/** Read-only inspector contribution implemented by trusted Dashboard module code. */
export interface DashboardInspectorExtension {
  readonly id: string
  inspect(context: InspectorContext): readonly InspectorItem[]
}

export interface InspectorExtensionsState {
  readonly uiPlayground: boolean
  readonly extensions: readonly DashboardInspectorExtension[]
}

export const InspectorExtensionsContext = createContext<InspectorExtensionsState>({
  uiPlayground: false,
  extensions: [],
})
