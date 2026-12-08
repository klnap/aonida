import { LayoutInfo, ListLayout, Rect, Size } from 'react-aria-components/Virtualizer'

export class HierarchyListLayout extends ListLayout<unknown> {
  private rows: LayoutInfo[] = []
  private rowsByKey = new Map<LayoutInfo['key'], LayoutInfo>()

  constructor(private readonly height: number) {
    super({ rowSize: height })
  }

  override update() {
    const virtualizer = this.virtualizer
    if (!virtualizer) return
    const { collection, size } = virtualizer
    if (collection === this.lastCollection && size.width === this.contentSize.width) return

    // Expanded tree rows are flat and fixed-height, so scrolling can address them by index.
    const rows: LayoutInfo[] = []
    for (const node of collection) {
      if (node.type !== 'item') continue
      const layout = new LayoutInfo(node.type, node.key, new Rect(0, rows.length * this.height, size.width, this.height))
      layout.allowOverflow = true
      rows.push(layout)
    }
    this.rows = rows
    this.rowsByKey = new Map(rows.map(row => [row.key, row]))
    this.contentSize = new Size(size.width, rows.length * this.height)
    this.lastCollection = collection
  }

  override getLayoutInfo(key: LayoutInfo['key']) {
    return this.rowsByKey.get(key) ?? null
  }

  override getVisibleLayoutInfos(rect: Rect) {
    const first = Math.max(0, Math.floor(rect.y / this.height))
    const end = Math.max(first, Math.ceil(rect.maxY / this.height))
    const visible = new Set(this.rows.slice(first, end))
    for (const key of this.virtualizer?.persistedKeys ?? []) {
      const row = this.rowsByKey.get(key)
      if (row) visible.add(row)
    }
    return [...visible].sort((a, b) => a.rect.y - b.rect.y)
  }
}
