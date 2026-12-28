import { createHash } from 'node:crypto'
import type { StorageObjectMetadata } from 'aonida/storage'

export function mediaSourceVersion(source: Pick<StorageObjectMetadata, 'key' | 'size' | 'createdAt'>): string {
  return createHash('sha256').update(`${source.key}\0${source.size}\0${source.createdAt}`).digest('hex')
}

export function sameMediaSource(left: Pick<StorageObjectMetadata, 'key' | 'size' | 'createdAt'>,
  right: Pick<StorageObjectMetadata, 'key' | 'size' | 'createdAt'> | null): boolean {
  return right !== null && left.key === right.key && left.size === right.size && left.createdAt === right.createdAt
}
