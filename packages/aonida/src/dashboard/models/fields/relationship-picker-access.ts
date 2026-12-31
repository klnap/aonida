export function canOpenRelatedPreview(input: {
  recordId: string
  openedScope: string
  currentScope: string
  available: boolean
  selectedIds: readonly string[]
  canPeek: () => boolean
}) {
  return input.available && input.openedScope === input.currentScope &&
    input.selectedIds.includes(input.recordId) && input.canPeek()
}
