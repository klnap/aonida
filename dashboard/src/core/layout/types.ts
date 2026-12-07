/** A named region of a customizable surface. */
export interface LayoutZone {
  readonly id: string
}

/** One movable piece of a surface. Identifiers are persisted, so they must stay stable across releases. */
export interface LayoutEntry {
  readonly id: string
  /** Where the entry appears when nothing is customized. */
  readonly zone: string
  /** Zones the entry may be moved to. Defaults to its own zone only. */
  readonly allowedZones?: readonly string[]
  /** Required entries are always visible and cannot be hidden. */
  readonly required?: boolean
  /** Entries that are neither required nor hideable stay visible but may still be moved. */
  readonly hideable?: boolean
}

export interface LayoutDefinition {
  /** Stable scope identity, for example `content.articles.document`. */
  readonly id: string
  readonly zones: readonly LayoutZone[]
  /** Developer default: zone membership, and order within a zone follows array order. */
  readonly entries: readonly LayoutEntry[]
}

export const layoutPreferenceVersion = 1

/** A stored customization. It records placement only, never rendered content. */
export interface LayoutPreference {
  readonly version: typeof layoutPreferenceVersion
  /** Ordered entry identifiers per zone. */
  readonly zones: Readonly<Record<string, readonly string[]>>
  readonly hidden: readonly string[]
}

export type LayoutSource = 'personal' | 'project' | 'developer'

export interface ResolvedLayout {
  readonly source: LayoutSource
  /** Visible entries per zone, in render order. Every definition zone is present. */
  readonly zones: Readonly<Record<string, readonly LayoutEntry[]>>
  readonly hidden: readonly LayoutEntry[]
}

export class LayoutDefinitionError extends Error {}
