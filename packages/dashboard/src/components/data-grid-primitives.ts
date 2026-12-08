/** Shared focus surface for editable cells across field and collection grids. */
export const gridCellSurfaceClassName = 'relative min-w-0 focus-within:z-10'

export function focusGridCoordinate(root: ParentNode | null, row: number, column: number): void {
  if (!root) return
  const cell = `[data-grid-row="${row}"][data-grid-column="${column}"]`
  const selector = ['input', 'textarea', 'select', 'button'].map(control => `${cell} ${control}`).join(', ')
  requestAnimationFrame(() => root.querySelector<HTMLElement>(
    selector,
  )?.focus())
}

export function focusAdjacentGridElement(
  root: ParentNode,
  current: Element,
  selector: string,
  direction: 1 | -1,
  activate: (element: HTMLElement) => void,
): boolean {
  const cells = [...root.querySelectorAll<HTMLElement>(selector)]
  const index = cells.indexOf(current as HTMLElement)
  const next = index === -1 ? undefined : cells[index + direction]
  if (!next) return false
  activate(next)
  return true
}
