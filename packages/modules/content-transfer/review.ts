import { createHash } from 'node:crypto'
import { OperationError } from 'aonida/errors'
import type { CompiledModel } from 'aonida/models/schema'
import type { ImportExportAPI, ImportExportFile, ImportReview } from './contracts.js'

type Source = Parameters<ImportExportAPI['validate']>[0]

/** Trusted server data only. The Management client receives a one-time reference. */
export function reviewBinding(input: Source, model: CompiledModel): string {
  const shape = [
    model.id, model.localization, model.publishing, model.fields,
    input.filename, input.worksheet, input.mapping?.map(({ column, field }) => [column, field]),
    input.idColumn, input.localeColumn, input.locale, input.mode, input.matchField, input.emptyCell,
  ]
  return createHash('sha256').update(JSON.stringify(shape)).update(input.bytes).digest('hex')
}

export function targetFingerprint(target: { id: string; version?: number } | null): string {
  if (target && !Number.isSafeInteger(target.version))
    throw new OperationError('INVALID_OPERATION', 'Reviewed updates require a versioned target.')
  return createHash('sha256').update(JSON.stringify(target ? [target.id, target.version] : null)).digest('hex')
}

export function assertReview(review: ImportReview, input: Source, model: CompiledModel, count: number) {
  if (review.binding !== reviewBinding(input, model) || review.targets.length !== count)
    throw new OperationError('CONCURRENCY_CONFLICT', 'The import changed. Validate the file and settings again.')
}

/** Selection is by logical document, after translated rows have been grouped. */
export function selectReviewItems(file: ImportExportFile, items?: readonly number[]): ImportExportFile {
  if (!items) return file
  if (!items.length || items.length > file.documents.length ||
      items.some((item, index) => !Number.isSafeInteger(item) || item <= (items[index - 1] ?? 0) || item > file.documents.length))
    throw new OperationError('INVALID_OPERATION', 'Choose distinct import items in source order.')
  return { ...file, documents: items.map(item => file.documents[item - 1]!) }
}
