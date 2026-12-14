import { v7 } from 'uuid'

// Keep the existing unboxed TypeID brand and canonical 26-character suffix.
type TypeId<T extends string> = string & { __type: T }
const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'

function typeidUnboxed<T extends string>(prefix: T): TypeId<T> {
  const bytes = v7(undefined, new Uint8Array(16))
  let suffix = ''
  let bits = 2 // Two leading zero bits pad 128 bits to 26 base32 digits.
  let buffer = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      suffix += alphabet[(buffer >>> bits) & 31]
    }
  }
  return `${prefix}_${suffix}` as TypeId<T>
}

export type DocumentId = TypeId<string>
export type LocalizedDocumentId = TypeId<'loc'>
export type ArrayItemId = TypeId<'itm'>
export type BlockInstanceId = TypeId<'blk'>
export type TableRowId = TypeId<'row'>
export type TableColumnId = TypeId<'col'>
export type RevisionId = TypeId<'rev'>
export type OperationRecordId = TypeId<'act'>
export type OperationId = TypeId<'op'>

export function isDocumentId(value: unknown): value is DocumentId {
  return typeof value === 'string' && /^[a-z](?:[a-z_]{0,61}[a-z])?_[0-9a-hjkmnp-tv-z]{26}$/.test(value)
}

export function defaultDocumentIdPrefix(modelId: string): string {
  const prefix = modelId.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_')
  return validateDocumentIdPrefix(prefix)
}

export function validateDocumentIdPrefix(prefix: string): string {
  if (typeof prefix !== 'string' || !/^[a-z](?:[a-z_]{0,61}[a-z])?$/.test(prefix)) throw new TypeError(`Invalid document ID prefix "${prefix}". Use 1–63 lowercase letters or internal underscores.`)
  return prefix
}

export function createDocumentId(prefix = 'doc'): DocumentId {
  return typeidUnboxed(validateDocumentIdPrefix(prefix)) as DocumentId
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
