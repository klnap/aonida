import type { MediaRecipe } from './recipe.js'

export interface ServerMediaProcessControl {
  readonly signal?: AbortSignal
  readonly onProgress?: (progress: number) => void
}

/** Capability contract for server-side media processing. */
export interface ServerMediaProcessor {
  /** Stable output-affecting implementation identity; version it when engines or encoding behavior changes. */
  readonly identity?: string
  process(source: Blob, recipe: MediaRecipe, control?: ServerMediaProcessControl): Promise<Blob>
  captureVideoPoster(source: Blob, time: number, control?: ServerMediaProcessControl): Promise<Blob>
  /** Release provider-owned resources when the application closes. */
  close?(): void | Promise<void>
}
