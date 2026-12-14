import type { CompiledModel } from "aonida/models/schema"
import type { AssetReference } from './usage.js'
import { inspectReferences } from '../content/references.js'

export interface MediaReference extends AssetReference {
  readonly path: string
  readonly kind?: 'image' | 'video' | 'visual'
}

const builtInFeatures = new Set(['table', 'taskList', 'media'])

/** Projects media usages, including links, from the shared reference traversal. */
export function extractMediaReferences(model: CompiledModel, data: unknown, uploads: ReadonlySet<string>): MediaReference[] {
  return inspectReferences(model, data, uploads, builtInFeatures).references.flatMap(ref => ref.kind === 'media'
    ? ref.weak ? [] : [{ model: ref.model, assetId: ref.id, path: ref.path, ...(ref.mediaKind ? { kind: ref.mediaKind } : {}) }] : [])
}
