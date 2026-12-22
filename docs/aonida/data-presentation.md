# Data presentation

Import DataTable, DataList and DataGrid from `aonida/dashboard`. Choose a model, pass an existing query, or omit both inside a list view. A matching model reuses the parent result, filters, pagination and refresh state. A table in that view also shares its selection. Pass only columns intended for display. Only primitive values are rendered in automatic cells.

## Example Usage

```tsx
import { DataGrid, DataList, DataTable } from 'aonida/dashboard'

export function Articles() {
  return <DataTable model="article" columns={['title', 'updatedAt']} />
}

export function ArticleCards() {
  return (
    <DataGrid model="article">
      {article => <article>{String(article.title ?? article.id)}</article>}
    </DataGrid>
  )
}

export function InheritedList() {
  return <DataList>{row => <span>{row.id}</span>}</DataList>
}
```

Standalone tables use server pages of 20 documents. Standalone lists and grids request 40 documents at a time using the server cursor. Previous and Next fetch on demand. TanStack Query retains up to five pages, with earlier pages reachable through the previous cursor. No client-side re-sorting or counting is required.

## Existing queries

Each row needs a stable string id. Pass a query result whose data contains `results`, or an infinite query with `pages` of such results. Supply `onPageChange` for controlled numbered pages. A generated query descriptor with a compatible result can also be passed with its typed input.

```tsx
import { DataTable } from 'aonida/dashboard'

export function Overdue({ query, setPage }: {
  query: { data: { results: { id: string; reference: string }[] } | undefined }
  setPage(page: number): void
}) {
  return <DataTable query={query} onPageChange={setPage} columns={['reference']} />
}
```

## Windowing

Cards use a virtual window above 60 loaded items. Set `virtual` explicitly to choose a mode. For independent rendering, import VirtualList or VirtualGrid from `aonida/ui` and pass `items`, a child renderer and optional `height`, `estimateSize` and `label`. VirtualGrid also takes a positive integer column count. Arrow keys move between focused item containers. Nested controls retain their own keyboard behavior. Virtualization controls mounted rows and issues no requests.

The lower-level DataTable instance API and DataGrid rows API remain available. Automatic model columns use Dashboard document metadata where a parent provides it. Custom cells, editable grids and advanced sorting remain available through the lower-level controls.
