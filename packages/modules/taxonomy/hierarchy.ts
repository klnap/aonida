import { isDocumentId } from 'aonida/models/identity'

/** Existing document IDs are valid ltree labels and remain the public document identity. */
export function hierarchySegment(documentId: string): string {
  if (!isDocumentId(documentId)) throw new TypeError('A hierarchy path segment must be a document ID.')
  return documentId
}
