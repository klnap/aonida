import type { EditorialDefinitionDraft } from './definitions.js'

export interface EditorialChange {
  readonly draft: EditorialDefinitionDraft
  readonly action: 'create' | 'clone' | 'save' | 'activate' | 'archive'
  readonly actor: string
  readonly changedAt: string
}

export interface EditorialRecord {
  readonly current: EditorialChange
  readonly active: EditorialChange | null
  readonly archived: boolean
}

export type EditorialWrite =
  | { readonly action: 'create' | 'save'; readonly draft: EditorialDefinitionDraft }
  | { readonly action: 'clone'; readonly id: string; readonly expectedVersion: number; readonly newId: string; readonly name: string }
  | { readonly action: 'activate' | 'archive'; readonly id: string; readonly expectedVersion: number }

export function cloneDraft(source: EditorialDefinitionDraft, command: Extract<EditorialWrite, { action: 'clone' }>): EditorialDefinitionDraft {
  return { ...source, id: command.newId, name: command.name, modelIds: [], expectedVersion: 1 }
}

/** Internal persistence only. Authorization and publication enforcement belong to the calling service. */
export interface EditorialStore {
  list(after?: string): Promise<readonly {
    readonly id: string
    readonly name: string
    readonly version: number
    readonly activeVersion: number | null
    readonly archived: boolean
  }[]>
  read(id: string): Promise<EditorialRecord | null>
  version(id: string, version: number): Promise<EditorialChange | null>
  campaignDecision(releaseId: string, candidate: import('./review-state.js').EditorialReviewCandidate): Promise<import('./review-run.js').EditorialReviewRun | null>
  forModel(modelId: string, lock?: boolean): Promise<EditorialChange | null>
  write(command: EditorialWrite, actor: string): Promise<EditorialRecord | null>
  createRun(run: import('./review-run.js').EditorialReviewRun): Promise<boolean>
  latestDraftRun(model: string, documentId: string, locale: string | null): Promise<string | null>
  draftRunIds(model: string, documentId: string, locale: string | null): Promise<readonly string[]>
  readRun(id: string): Promise<import('./review-run.js').EditorialReviewRun | null>
  updateRun(expectedVersion: number, run: import('./review-run.js').EditorialReviewRun): Promise<boolean>
}
