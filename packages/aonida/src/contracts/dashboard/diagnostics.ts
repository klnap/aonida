export type DiagnosticStatus = 'healthy' | 'disabled' | 'misconfigured' | 'unavailable' | 'degraded' | 'unknown'

/** Safe structured check shared by the runtime, protected Management API, Dashboard, CLI and MCP. */
export interface DiagnosticCheck {
  readonly code: string
  readonly severity: 'info' | 'warning' | 'error'
  readonly capability: string
  readonly status: DiagnosticStatus
  readonly message: string
  readonly remediation?: string
  readonly location?: { readonly file: string; readonly line: number; readonly column: number }
  /** Local declaration diagnostics only. */
  readonly subject?: string
  readonly suggestion?: string
  readonly causeCode?: string
  readonly frames?: readonly { readonly file: string; readonly line: number; readonly column: number }[]
  readonly correlationId?: string
  readonly phase?: 'configuration' | 'startup' | 'dashboard' | 'ready'
  readonly owner?: string
  readonly declarationPath?: string
  readonly dependencyChain?: readonly string[]
  readonly evidence?: 'declared' | 'probed' | 'not-probed'
}

export interface StorageProviderDiagnostic {
  readonly purpose: string
  readonly provider: string
  readonly source: 'explicit' | 'inferred' | 'framework-default'
  readonly probe: 'not-run' | 'healthy' | 'failed'
}

export interface DevelopmentDiagnosticStatus {
  readonly status: 'failed' | 'starting' | 'resolved' | 'current' | 'stale' | 'unavailable'
  readonly phase?: 'configuration' | 'startup' | 'dashboard' | 'ready'
  readonly diagnostic?: DiagnosticCheck
}
