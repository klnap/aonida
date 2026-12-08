import { typeidUnboxed, type TypeId } from 'typeid-js'

export type DocumentId = TypeId<'doc'>
export type LocalizedDocumentId = TypeId<'loc'>
export type ArrayItemId = TypeId<'itm'>
export type BlockInstanceId = TypeId<'blk'>
export type TableRowId = TypeId<'row'>
export type TableColumnId = TypeId<'col'>
export type RevisionId = TypeId<'rev'>
export type OperationRecordId = TypeId<'act'>
export type OperationId = TypeId<'op'>

export function isDocumentId(value: unknown): value is DocumentId {
  return typeof value === 'string' && /^doc_[0-9a-hjkmnp-tv-z]{26}$/.test(value)
}

export function createDocumentId(): DocumentId {
  return typeidUnboxed('doc')
}

export function createLocalizedDocumentId(): LocalizedDocumentId {
  return typeidUnboxed('loc')
}

export function createArrayItemId(): ArrayItemId { return typeidUnboxed('itm') }

export function createBlockInstanceId(): BlockInstanceId { return typeidUnboxed('blk') }
export function createTableRowId(): TableRowId { return typeidUnboxed('row') }
export function createTableColumnId(): TableColumnId { return typeidUnboxed('col') }
export function createRevisionId(): RevisionId { return typeidUnboxed('rev') }
export function createOperationRecordId(): OperationRecordId { return typeidUnboxed('act') }
export function createOperationId(): OperationId { return typeidUnboxed('op') }
