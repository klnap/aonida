import type { MediaFileDetails, MediaIdentity } from './catalog.js'
import type { MediaRecipe } from './recipe.js'
import type { OperationContext } from '../operations/types.js'

/** Public metadata for an immutable, derived binary owned by a logical asset. */
export interface MediaRendition extends MediaIdentity {
  readonly renditionId: string
  readonly kind: 'image' | 'video' | 'audio'
  readonly recipe: MediaRecipe
  readonly file: MediaFileDetails
  readonly createdAt: string
}

export interface MediaRenditionInput extends MediaIdentity {
  readonly recipe: MediaRecipe
  readonly filename?: string
  readonly body: ReadableStream<Uint8Array>
  readonly context?: OperationContext
}
