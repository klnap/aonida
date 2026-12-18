export type ContentErrorCode = 'INVALID_REQUEST' | 'UNKNOWN_MODEL' | 'UNKNOWN_SCOPE' | 'NOT_PUBLIC' | 'INVALID_SELECTION' |
  'INVALID_FILTER' | 'INVALID_SORT' | 'INVALID_ORDER' | 'INVALID_LOCALE' | 'MODEL_LOCALE_UNAVAILABLE' | 'MODEL_LOCALE_REQUIRED' | 'INVALID_PAGINATION' | 'INVALID_CURSOR' |
  'DRAFT_UNAUTHORIZED' | 'CONTENT_KEY_FORBIDDEN' | 'FIND_ONE_MULTIPLE' | 'QUERY_LIMIT' | 'REQUEST_TOO_LARGE' | 'SEARCH_UNAVAILABLE' | 'SEARCH_INCOMPLETE' |
  'DATABASE_TIMEOUT' | 'INTERNAL_ERROR'

export const CONTENT_QUERY_PATH = '/api/content/v1/query'
export const CONTENT_REDIRECT_PATH = '/api/content/v1/redirects'
export const CONTENT_LOCALIZATION_PATH = '/api/content/v1/localization'

export interface ContentRedirectResult {
  readonly destinationPath: string
  readonly statusCode: 301 | 302
}

export interface ContentRedirectRequest {
  readonly scope: string
  readonly path: string
}

export interface PublicQueryField {
  name: string
  type: string
  dataType: string
  resultType?: string
  /** Field locale ownership is part of the public response contract. */
  localized: boolean
  /** Required according to the consumer schema; optional fields may serialize as null. */
  required: boolean
  /** Conservative wire nullability; required is editorial validation, not a serialization guarantee. */
  nullable: boolean
  /** Field may be named in where; for groups/lists this enables nested predicates rather than scalar operators. */
  filterable: boolean
  filter: readonly string[]
  sort: boolean
  /** Indicates the Rich Text field selection extension `{ toc: true }`. */
  toc?: true
  /** Public select field values, when the field is an enum-like select. */
  options?: readonly string[]
  relationTo?: string
  hasMany?: boolean
  /** Operation-backed virtual field used by a hierarchy-enabled collection. */
  hierarchyOperation?: 'path' | 'parent' | 'children' | 'ancestors' | 'descendants'
  /** Optional relation result scope for hierarchical inverse relations. */
  hierarchyScope?: 'direct' | 'subtree'
  fields?: readonly PublicQueryField[]
  blocks?: readonly { id: string; fields: readonly PublicQueryField[] }[]
  media?: readonly string[]
  /** Fixed table column contracts; dynamic schemas travel with the table value. */
  columns?: readonly PublicTableColumn[]
  allowedColumnTypes?: readonly PublicTableColumnType[]
  maxColumns?: number
  maxRows?: number
}
export type PublicTableColumnType = 'text' | 'textarea' | 'number' | 'checkbox' | 'select' | 'date' | 'datetime' | 'link'
export interface PublicTableColumn {
  readonly name: string
  readonly label: string
  readonly type: PublicTableColumnType
  readonly dataType: string
  readonly required: boolean
  readonly min?: number
  readonly max?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly options?: readonly string[]
}
export interface DynamicTableColumn {
  readonly id: `col_${string}`
  readonly label: string
  readonly type: PublicTableColumnType
  readonly required?: boolean
  readonly min?: number
  readonly max?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly options?: readonly { readonly value: string; readonly label: string }[]
}
export interface DynamicTableValue {
  readonly columns: readonly DynamicTableColumn[]
  readonly rows: readonly { readonly id: `row_${string}`; readonly cells: Readonly<Record<string, JsonValue>> }[]
}
export interface PublicQuerySchema {
  locales: readonly string[]
  defaultLocale?: string
  cursor: boolean
  models: readonly { id: string; single: boolean; publishing: boolean; lifecycle: { readonly drafts: false | { readonly autosave: false | { readonly interval: number } }; readonly revisions: false | { readonly max: number } }; localization: string; search: boolean; searchFields: readonly string[]; orderable?: true; hierarchy?: true; path?: { readonly mode: 'slug' | 'path' }; fields: readonly PublicQueryField[] }[]
}

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue }

export type ContentMediaField = 'id' | 'url' | 'filename' | 'mimeType' | 'width' | 'height' | 'size' | 'duration' |
  'alt' | 'caption' | 'poster' | 'framing' | 'crop' | 'focalPoint'

export interface MediaCrop { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface MediaFocalPoint { readonly x: number; readonly y: number }
export interface MediaFraming { readonly crop?: MediaCrop; readonly focalPoint?: MediaFocalPoint; readonly aspectRatio?: number | null }

/** Public heading identity, separate from the editor's internal node ID. */
export interface TableOfContentsItem {
  readonly id: string
  readonly level: number
  readonly text: string
}
