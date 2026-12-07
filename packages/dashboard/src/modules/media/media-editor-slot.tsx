import { createContext, useContext } from 'react'
import type { ComponentType } from 'react'
import type { AssetUsage } from '@klnap/cms-backend/browser'
import type { DashboardDocument, DashboardMediaMetadata, DashboardModel } from '@klnap/cms-backend/dashboard-contract'
import type { DashboardClient } from '../../core/api/client.js'

export interface MediaEditorProps {
  model: Pick<DashboardModel, 'id'> & Partial<Pick<DashboardModel, 'fields'>>
  document: DashboardDocument
  metadata: DashboardMediaMetadata
  client: DashboardClient
  initialUsage?: AssetUsage
  onUsageSave?(usage: AssetUsage): void
  onClose(): void
  onSaved?(document: DashboardDocument): void
}

export const MediaEditorContext = createContext<ComponentType<MediaEditorProps> | null>(null)

export function MediaEditorSlot(props: MediaEditorProps) {
  const Editor = useContext(MediaEditorContext)
  if (!Editor) throw new Error('Media editing requires a mounted Dashboard.')
  return <Editor {...props} />
}
