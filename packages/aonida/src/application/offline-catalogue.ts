/** Small, offline examples for capabilities whose public APIs are shipped with Aonida. */
export const catalogue = [
  {
    id: 'media.upload',
    kind: 'operation',
    title: 'Upload a media file',
    owner: 'media',
    environment: 'server',
    importPath: 'aonida',
    summary: 'Upload a File through the configured Media Engine with the authenticated actor.',
    example: `import { media, type Actor } from 'aonida'

export function uploadCover(file: File, actor: Actor): ReturnType<typeof media.upload> {
  return media.upload({ model: 'asset', file }, { actor })
}`,
    keywords: ['upload', 'file', 'media', 'asset', 'image', 'video', 'write'],
    requires: ['upload model', 'storage provider', 'authorized actor'],
    guidance: 'dist/docs/models-modules-providers.md',
    modules: [],
  },
  {
    id: 'operations.protected-mutation',
    kind: 'operation',
    title: 'Define and call a protected approval operation',
    owner: 'application',
    environment: 'server',
    importPath: 'aonida',
    summary: 'Declare a mutation with an explicit permission and execute it with the authenticated actor.',
    example: `import { Operation, type Actor, type AppAPI } from 'aonida'
import { z } from 'zod'

const approve = Operation.mutation({
  name: 'requests.approve',
  access: { permission: 'requests:approve' },
  input: z.strictObject({ requestId: z.string() }),
  run: ({ input }) => ({ requestId: input.requestId, approved: true }),
})

export function approveRequest(api: AppAPI, actor: Actor, requestId: string) {
  return api.execute(approve, { requestId }, { actor })
}`,
    keywords: ['approval', 'approve', 'mutation', 'operation', 'permission', 'protected', 'authorization'],
    requires: ['registered operation', 'requests:approve'],
    guidance: 'dist/docs/agent-experience.md',
    modules: [],
  },
  {
    id: 'dashboard.data-table',
    kind: 'component',
    title: 'Render a sortable record list',
    owner: 'dashboard',
    environment: 'browser',
    importPath: 'aonida/ui',
    summary: 'Build a typed table from rows and columns in a Dashboard React component.',
    example: `import { useMemo } from 'react'
import { createDataTableColumnHelper, DataTable, useDataTable } from 'aonida/ui'

type RequestRow = { id: string; title: string }
const column = createDataTableColumnHelper<RequestRow>()

export function RequestList({ rows }: { rows: RequestRow[] }) {
  const columns = useMemo(() => [column.accessor('title', { header: 'Request' })], [])
  const table = useDataTable({ data: rows, columns, getRowId: row => row.id })
  return <DataTable.Surface><DataTable instance={table}><DataTable.Table /></DataTable></DataTable.Surface>
}`,
    keywords: ['list', 'table', 'records', 'collection', 'sort', 'dashboard', 'component'],
    requires: ['react', 'dashboard'],
    guidance: 'dist/docs/agent-experience.md',
    modules: [],
  },
  {
    id: 'dashboard.list-view',
    kind: 'component',
    title: 'Browse an authorized model collection',
    owner: 'dashboard',
    environment: 'browser',
    importPath: 'aonida/dashboard',
    summary: 'Use ListView for a paginated list with the registered Dashboard controls.',
    example: `import { ListView } from 'aonida/dashboard'

export function ArticleList() {
  return <ListView model="article" pageSize={20} />
}`,
    keywords: ['list', 'records', 'collection', 'pagination', 'browse'],
    requires: ['react', 'dashboard', 'registered article model', 'read access'],
    guidance: 'dist/docs/views.md',
    modules: [],
  },
  {
    id: 'dashboard.detail-view',
    kind: 'component',
    title: 'Open a single model record',
    owner: 'dashboard',
    environment: 'browser',
    importPath: 'aonida/dashboard',
    summary: 'Use DetailView to display the authorized document editor for a record ID.',
    example: `import { DetailView } from 'aonida/dashboard'

export function ArticleDetail({ id }: { id: string }) {
  return <DetailView model="article" id={id} />
}`,
    keywords: ['detail', 'form', 'edit', 'document', 'record'],
    requires: ['react', 'dashboard', 'registered article model', 'read access'],
    guidance: 'dist/docs/views.md',
    modules: [],
  },
  {
    id: 'review.notice',
    kind: 'capability',
    title: 'Register a reusable review notice block',
    owner: 'review',
    environment: 'server',
    importPath: 'aonida',
    summary: 'Register the review module in Config to make its notice block available.',
    example: `import { Module } from 'aonida'
import { text } from 'aonida/fields'

export const review = Module({
  name: 'review',
  blocks: [{ id: 'notice', fields: { message: text() } }],
})`,
    keywords: ['block', 'review', 'notice', 'module'],
    requires: ['review'],
    guidance: 'dist/docs/models-modules-providers.md',
    modules: ['review'],
  },
] as const
